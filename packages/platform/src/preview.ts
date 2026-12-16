import { createHmac, timingSafeEqual } from 'node:crypto';
import { previewPrefix } from '../../contracts/src/play.js';

const ttlSeconds = 600;
const tokenPattern = /^([1-9][0-9]{8,11})\.([A-Za-z0-9_-]{43})$/;

export function readPreviewKey(value = process.env.PREVIEW_SIGNING_KEY) {
  return value && /^[a-f0-9]{64}$/i.test(value) && !/^0{64}$/.test(value) ? Buffer.from(value, 'hex') : null;
}

function mac(key: Buffer, gameId: string, versionId: string, expiry: number) {
  return createHmac('sha256', key).update(['game-preview-v1', gameId, versionId, expiry].join('\n')).digest();
}

export function issuePreview(key: Buffer, origin: string, gameId: string, versionId: string, now = Date.now()) {
  const expiry = Math.floor(now / 1000) + ttlSeconds;
  const token = expiry + '.' + mac(key, gameId, versionId, expiry).toString('base64url');
  return {
    gameId, versionId, expiresAt: new Date(expiry * 1000).toISOString(),
    manifestUrl: new URL(previewPrefix(token, gameId, versionId) + 'manifest.json', origin).href,
  };
}

export function verifyPreview(key: Buffer, token: string, gameId: string, versionId: string, now = Date.now()) {
  const match = tokenPattern.exec(token);
  if (!match?.[2]) return false;
  const expiry = Number(match[1]);
  const nowSeconds = Math.floor(now / 1000);
  if (expiry <= nowSeconds || expiry > nowSeconds + ttlSeconds) return false;
  const signature = Buffer.from(match[2], 'base64url');
  return signature.length === 32 && signature.toString('base64url') === match[2] &&
    timingSafeEqual(signature, mac(key, gameId, versionId, expiry));
}
