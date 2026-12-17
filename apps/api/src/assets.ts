import { createHash, randomUUID } from 'node:crypto';
import { addAbortSignal, Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import multipart from '@fastify/multipart';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { imageMediaTypes, maxImageBytes, maxImageSide } from '../../../packages/contracts/src/create.js';
import { gameIdSchema } from '../../../packages/contracts/src/play.js';
import type { connectStorage } from '../../../packages/platform/src/config.js';
import { protectMutation, requireUser } from './auth.js';
import { RequestError } from './request-errors.js';
import { assetMissing } from './studio.js';

const formats = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp' } as const;

export async function registerAssets(
  api: FastifyInstance, database: Pool, storage: ReturnType<typeof connectStorage>, webOrigin: string,
) {
  await api.register(multipart, { limits: { files: 1, fields: 0, parts: 2, fileSize: maxImageBytes + 1 } });

  api.get<{ Params: { assetId: string } }>('/api/assets/:assetId', async (request, reply) => {
    reply.headers({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    const user = await requireUser(database, request);
    const assetId = gameIdSchema.safeParse(request.params.assetId);
    if (!assetId.success) throw assetMissing();
    const { rows: [asset] } = await database.query<{ object_key: string; media_type: string; byte_size: number }>(`
      SELECT object_key, media_type, byte_size FROM assets WHERE id = $1 AND user_id = $2
    `, [assetId.data, user.id]);
    if (!asset) throw assetMissing();

    const signal = AbortSignal.timeout(8_000);
    try {
      const { Body, ContentLength } = await storage.client.send(
        new GetObjectCommand({ Bucket: storage.bucket, Key: asset.object_key }), { abortSignal: signal },
      );
      if (!(Body instanceof Readable)) throw new Error('Asset response is missing a stream');
      if (ContentLength !== asset.byte_size || ContentLength > maxImageBytes) {
        Body.destroy();
        throw new Error('Asset size differs from the upload record');
      }
      return reply.type(asset.media_type).header('Content-Length', ContentLength).send(addAbortSignal(signal, Body));
    } catch {
      request.log.warn({ assetId: assetId.data }, 'Draft image could not be read');
      throw new RequestError(503, 'ASSET_READ_FAILED', '暂时无法读取图片。');
    }
  });

  api.post('/api/assets', async (request, reply) => {
    protectMutation(request, webOrigin);
    const user = await requireUser(database, request);
    if (!request.isMultipart()) throw new RequestError(400, 'IMAGE_REQUIRED', '请选择一张图片。');

    let upload: { mediaType: (typeof imageMediaTypes)[number]; bytes: Buffer } | undefined;
    for await (const part of request.parts()) {
      const bytes = part.type === 'file' ? await part.toBuffer() : null;
      if (bytes && bytes.length > maxImageBytes) {
        throw new RequestError(413, 'IMAGE_TOO_LARGE', '图片不能超过 5 MiB。');
      }
      if (upload || part.fieldname !== 'image' || !bytes) {
        throw new RequestError(400, 'IMAGE_REQUIRED', '请选择一张图片。');
      }
      const mediaType = imageMediaTypes.find((type) => type === part.mimetype);
      if (!mediaType) throw new RequestError(415, 'INVALID_IMAGE', '请选择 PNG、JPEG 或 WebP 图片。');
      upload = { mediaType, bytes };
    }
    if (!upload) throw new RequestError(400, 'IMAGE_REQUIRED', '请选择一张图片。');

    const { mediaType, bytes } = upload;
    const format = formats[mediaType];
    const object = await decodeImage(bytes, format);
    const assetId = randomUUID();
    const key = `uploads/${user.id}/${assetId}.${format}`;
    const sha256 = createHash('sha256').update(object.data).digest('hex');

    try {
      await storage.client.send(new PutObjectCommand({
        Bucket: storage.bucket, Key: key, ContentType: mediaType, Body: object.data,
      }), { abortSignal: AbortSignal.timeout(15_000) });
    } catch {
      request.log.warn({ assetId, objectKey: key }, 'Asset upload could not be confirmed');
      throw new RequestError(503, 'ASSET_UPLOAD_FAILED', '暂时无法保存图片，请稍后重试。');
    }
    const values = [assetId, user.id, key, mediaType, object.data.length, object.info.width, object.info.height, sha256];
    try {
      await database.query(`
        INSERT INTO assets (id, user_id, object_key, media_type, byte_size, width, height, sha256)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `, values);
    } catch (error) {
      // A lost database response may hide a committed row. Only remove a confirmed orphan.
      try {
        const check = await database.query('SELECT 1 FROM assets WHERE id = $1', [assetId]);
        if (!check.rowCount) {
          await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: key }),
            { abortSignal: AbortSignal.timeout(5_000) });
        }
      } catch {
        request.log.warn({ assetId, objectKey: key }, 'Asset upload needs reconciliation');
      }
      throw error;
    }
    return reply.code(201).send({ assetId });
  });
}

async function decodeImage(bytes: Buffer, format: (typeof formats)[keyof typeof formats]) {
  let object;
  try {
    const image = sharp(bytes, { limitInputPixels: maxImageSide ** 2, failOn: 'warning' });
    const { format: actual, width, height, pages = 1 } = await image.metadata();
    if (actual !== format || !width || !height || width > maxImageSide || height > maxImageSide || pages !== 1) {
      throw new Error('Unsupported image');
    }
    object = await image.autoOrient().toFormat(format).toBuffer({ resolveWithObject: true });
  } catch {
    throw new RequestError(415, 'INVALID_IMAGE', '图片无法解码，或格式、尺寸无效。图片边长上限为 4096 像素。');
  }
  if (object.data.length > maxImageBytes) throw new RequestError(413, 'IMAGE_TOO_LARGE', '处理后的图片不能超过 5 MiB。');
  return object;
}
