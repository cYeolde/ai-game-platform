import http from 'node:http';
import { z } from 'zod';
import type { SmokeInput } from './smoke-runner.js';
import type { Diagnostic } from '../../../packages/contracts/src/generation.js';

export const smokeSocket = '/app/smoke-ipc/smoke.sock';
const responseShape = z.array(z.strictObject({
  code: z.string(), line: z.number().nullable(), column: z.number().nullable(), message: z.string(),
  phase: z.literal('smoke').optional(), frame: z.number().optional(), scenario: z.string().optional(),
})).max(12);

export function requestSmoke(input: SmokeInput, signal: AbortSignal): Promise<Diagnostic[]> {
  return new Promise((resolve, reject) => {
    const request = http.request({
      socketPath: smokeSocket, path: '/smoke', method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      headers: { 'Content-Type': 'application/json' },
    }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error('Smoke runner unavailable'));
        return;
      }
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        body += chunk;
        if (body.length > 8192) response.destroy(new Error('Smoke response too large'));
      });
      response.on('error', reject);
      response.on('end', () => {
        try { resolve(responseShape.parse(JSON.parse(body))); }
        catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
    request.end(JSON.stringify(input));
  });
}
