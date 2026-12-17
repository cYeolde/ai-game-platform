import { createHash } from 'node:crypto';
import { GetObjectCommand, S3ServiceException } from '@aws-sdk/client-s3';
import type { Pool } from 'pg';
import type { connectStorage } from '../../../packages/platform/src/config.js';
import type { Claim } from './queue.js';
import { GenerationError } from './responses.js';

export type Storage = ReturnType<typeof connectStorage>;
export type Asset = {
  id: string; object_key: string; media_type: 'image/png' | 'image/jpeg' | 'image/webp';
  byte_size: number; sha256: string; width: number; height: number; bytes: Buffer;
};

export class RetryableStorageError extends Error {
  constructor(readonly code: 'ASSET_READ_INTERRUPTED' | 'PACKAGE_UPLOAD_INTERRUPTED' | 'BASE_READ_INTERRUPTED' | 'SMOKE_UNAVAILABLE', readonly summary: string) {
    super(summary);
  }
}

export function sha256(bytes: string | Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function missingObject(error: unknown) {
  return error instanceof S3ServiceException && ['NoSuchKey', 'NotFound'].includes(error.name);
}

export function deniedObject(error: unknown) {
  return error instanceof S3ServiceException && [401, 403].includes(error.$metadata.httpStatusCode ?? 0);
}

export async function readBytes(storage: Storage, key: string, mime: string, size: number, signal: AbortSignal) {
  const object = await storage.client.send(new GetObjectCommand({ Bucket: storage.bucket, Key: key }), { abortSignal: signal });
  const stream = object.Body;
  if (!stream || !('destroy' in stream)) throw new Error('Object stream missing');
  const abort = () => stream.destroy(new Error('Object read cancelled'));
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    if (object.ContentType !== mime || object.ContentLength !== size) return null;
    const buffers: Buffer[] = [];
    let length = 0;
    for await (const chunk of stream) {
      length += chunk.length;
      if (length > size) return null;
      buffers.push(chunk);
    }
    return length === size ? Buffer.concat(buffers, length) : null;
  } finally {
    signal.removeEventListener('abort', abort);
    stream.destroy();
  }
}

export async function readAsset(database: Pool, storage: Storage, job: Claim, signal: AbortSignal): Promise<Asset | null> {
  if (!job.asset_id) return null;
  const { rows } = await database.query<Omit<Asset, 'bytes'>>(`
    SELECT id, object_key, media_type, byte_size, sha256, width, height
      FROM assets WHERE id = $1 AND user_id = $2
  `, [job.asset_id, job.user_id]);
  const asset = rows[0];
  if (!asset) throw unavailable();
  try {
    const body = await readBytes(storage, asset.object_key, asset.media_type, asset.byte_size,
      AbortSignal.any([signal, AbortSignal.timeout(20_000)]));
    if (!body || sha256(body) !== asset.sha256) throw unavailable();
    return { ...asset, bytes: body };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof GenerationError) throw error;
    if (missingObject(error)) throw unavailable();
    if (deniedObject(error)) throw new GenerationError('STORAGE_ACCESS_DENIED', 'Worker 无法读取素材存储。');
    throw new RetryableStorageError('ASSET_READ_INTERRUPTED', '素材存储连接中断或读取超时，将在下一次领取时重试。');
  }
}

function unavailable() {
  return new GenerationError('ASSET_UNAVAILABLE', '无法读取素材或素材校验失败。');
}

export async function readPackageObject(storage: Storage, key: string, mime: string, maxBytes: number, signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  try {
    const object = await storage.client.send(new GetObjectCommand({ Bucket: storage.bucket, Key: key }), { abortSignal: deadline });
    const body = object.Body;
    if (!body || !('destroy' in body)) throw new Error('Base package stream missing');
    const stop = () => body.destroy(new Error('Base object read cancelled'));
    deadline.addEventListener('abort', stop, { once: true });
    try {
      const length = object.ContentLength;
      if (object.ContentType !== mime || !length || length > maxBytes) throw invalidBase();
      const chunks: Buffer[] = [];
      let received = 0;
      for await (const chunk of body) {
        received += chunk.length;
        if (received > length) throw invalidBase();
        chunks.push(chunk);
      }
      if (received !== length) throw invalidBase();
      return Buffer.concat(chunks, length);
    } finally {
      deadline.removeEventListener('abort', stop);
      body.destroy();
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof GenerationError) throw error;
    if (missingObject(error)) throw invalidBase();
    if (deniedObject(error)) throw new GenerationError('STORAGE_ACCESS_DENIED', 'Worker 无法读取基版。');
    throw new RetryableStorageError('BASE_READ_INTERRUPTED', '基版读取中断，将在下次领取时重试。');
  }
}

function invalidBase() {
  return new GenerationError('BASE_VERSION_UNAVAILABLE', '基版文件已不可用或完整性检查失败。');
}
