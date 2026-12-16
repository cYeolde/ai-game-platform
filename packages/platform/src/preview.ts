import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { previewPrefix, previewTokenPattern } from '../../contracts/src/play.js';

const ttlSeconds = 600;

export function readPreviewKey(value = process.env.PREVIEW_SIGNING_KEY) {
  return value && /^[a-f0-9]{64}$/i.test(value) && !/^0{64}$/.test(value) ? Buffer.from(value, 'hex') : null;
}

function mac(key: Buffer, gameId: string, versionId: string, expiry: number, nonce: string) {
  return createHmac('sha256', key).update(['game-preview-v2', gameId, versionId, expiry, nonce].join('\n')).digest();
}

export function previewTokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function issuePreview(key: Buffer, origin: string, gameId: string, versionId: string, now = Date.now()) {
  const expiry = Math.floor(now / 1000) + ttlSeconds;
  const nonce = randomBytes(16).toString('hex');
  const token = [expiry, nonce, mac(key, gameId, versionId, expiry, nonce).toString('base64url')].join('.');
  return {
    gameId, versionId, token, expiresAt: new Date(expiry * 1000).toISOString(),
    manifestUrl: new URL(previewPrefix(token, gameId, versionId) + 'manifest.json', origin).href,
  };
}

export function verifyPreview(key: Buffer, token: string, gameId: string, versionId: string, now = Date.now()) {
  if (!previewTokenPattern.test(token)) return false;
  const [expiration, nonce, encoded] = token.split('.');
  if (!nonce || !encoded) return false;
  const expiry = Number(expiration);
  const nowSeconds = Math.floor(now / 1000);
  if (expiry <= nowSeconds || expiry > nowSeconds + ttlSeconds) return false;
  const signature = Buffer.from(encoded, 'base64url');
  return signature.length === 32 && signature.toString('base64url') === encoded &&
    timingSafeEqual(signature, mac(key, gameId, versionId, expiry, nonce));
}
