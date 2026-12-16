import { readFile } from 'node:fs/promises';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { manifestSchema, objectContentType, versionPrefix } from '../../../packages/contracts/src/play.js';
import type { GameDesign } from '../../../packages/contracts/src/generation.js';
import type { GameManifest } from '../../../packages/contracts/src/play.js';
import { GenerationError } from './responses.js';
import { deniedObject, missingObject, readBytes, RetryableStorageError, sha256 } from './storage.js';
import type { Asset, Storage } from './storage.js';

const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as const;
const css = 'html,body{height:100%;margin:0;overflow:hidden;background:#11152e}' +
  'canvas{display:block;width:100%;height:100%;object-fit:contain;touch-action:none;outline:0}';

type PackageFile = { name: string; mime: string; bytes: Buffer; sha256: string };
export type GamePackage = { files: PackageFile[]; manifest: GameManifest };

function escapeMarkup(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export async function buildPackage(
  gameId: string, versionId: string, design: GameDesign, source: string, asset: Asset | null,
): Promise<GamePackage> {
  try {
    const assetPath = asset ? 'assets/' + asset.id + '.' + extensions[asset.media_type] : null;
    const coverPath = asset ? 'cover.webp' : 'cover.svg';
    const manifest = manifestSchema.parse({
      protocolVersion: 1, gameId, versionId, entry: 'index.html', title: design.title, instructions: design.instructions,
      cover: coverPath, assets: asset && assetPath ? { [asset.id]: { path: assetPath, mediaType: asset.media_type } } : {},
      ...(asset ? { assetDrawConfirmation: true } : {}),
    });
    const title = escapeMarkup(manifest.title);
    const images = Object.entries(manifest.assets).map(([id, image]) =>
      '<img hidden data-asset-id="' + id + '" data-media-type="' + image.mediaType + '" src="' + image.path + '">');
    const html = [
      '<!doctype html>', '<html lang="zh-CN"><head>', '<!-- GAME_WEB_ORIGIN -->', '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">', '<title>' + title + '</title>',
      '<link rel="stylesheet" href="runtime.css">', '<script defer src="runtime-shell.js"></script>',
      '<script defer src="game.js"></script>', '</head><body>', ...images,
      '<canvas width="720" height="450" tabindex="0" aria-label="' + title + '"></canvas>', '</body></html>',
    ].join('\n');
    const cover = asset
      ? await sharp(asset.bytes).resize(960, 600, { fit: 'cover' }).webp({ quality: 82 }).toBuffer()
      : '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600" viewBox="0 0 960 600">' +
        '<rect width="960" height="600" fill="' + design.themeColor + '"/>' +
        '<rect x="36" y="36" width="888" height="528" rx="20" fill="#11152e"/>' +
        '<text x="480" y="320" fill="#fff" font-size="44" font-family="sans-serif" text-anchor="middle">' +
        escapeMarkup([...design.title].slice(0, 24).join('')) + '</text></svg>';
    const shell = await readFile(new URL('../../../packages/runtime-shell/src/runtime-shell.js', import.meta.url));
    const entries: [string, string | Buffer][] = [
      ['index.html', html], ['runtime-shell.js', shell], ['runtime.css', css], ['game.js', source], [coverPath, cover],
      ['manifest.json', JSON.stringify(manifest) + '\n'],
    ];
    if (asset && assetPath) entries.push([assetPath, asset.bytes]);
    const files = entries.map(([name, value]) => {
      const mime = objectContentType(name);
      if (!mime) throw new Error('Package file has no media type');
      const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
      return { name, mime, bytes, sha256: sha256(bytes) };
    });
    return { manifest, files };
  } catch {
    throw new GenerationError('PACKAGE_FAILED', '无法构建游戏运行包。');
  }
}

export async function uploadPackage(storage: Storage, gamePackage: GamePackage, signal: AbortSignal) {
  const { gameId, versionId } = gamePackage.manifest;
  for (const file of gamePackage.files) {
    const key = versionPrefix(gameId, versionId) + file.name;
    const operationSignal = () => AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    let writeUnconfirmed = false;
    try {
      await storage.client.send(new PutObjectCommand({
        Bucket: storage.bucket, Key: key, ContentType: file.mime, Body: file.bytes, IfNoneMatch: '*',
      }), { abortSignal: operationSignal() });
    } catch (error) {
      signal.throwIfAborted();
      if (deniedObject(error)) throw accessDenied();
      writeUnconfirmed = true;
    }

    try {
      const readback = await readBytes(storage, key, file.mime, file.bytes.length, operationSignal());
      if (!readback || sha256(readback) !== file.sha256) throw integrityError();
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof GenerationError) throw error;
      if (deniedObject(error)) throw accessDenied();
      if (missingObject(error) && !writeUnconfirmed) throw integrityError();
      throw new RetryableStorageError('PACKAGE_UPLOAD_INTERRUPTED', '运行包上传或回读因存储不可用而中断，将在下一次领取时重试。');
    }
  }
}

function accessDenied() {
  return new GenerationError('STORAGE_ACCESS_DENIED', 'Worker 无法写入或读取版本包。');
}

function integrityError() {
  return new GenerationError('PACKAGE_INTEGRITY_FAILED', '运行包未通过回读校验。');
}
