import http from 'node:http';
import { spawn } from 'node:child_process';
import { lstat, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { maxGameBytes } from '../../../packages/contracts/src/generation.js';
import { smokeSocket } from './smoke-client.js';

const entry = fileURLToPath(new URL('./smoke-execute.js', import.meta.url));
const schema = z.strictObject({
  source: z.string().max(maxGameBytes),
  asset: z.strictObject({ id: z.uuid(), width: z.int().positive(), height: z.int().positive(), mediaType: z.string().max(30) }).nullable(),
});

if (process.argv[2] === 'health') {
  const request = http.get({ socketPath: smokeSocket, path: '/health', signal: AbortSignal.timeout(1500) }, (response) => {
    response.resume();
    if (response.statusCode !== 204) process.exitCode = 1;
  });
  request.on('error', () => { process.exitCode = 1; });
} else {
  await start();
}

async function start() {
  const socket = await lstat(smokeSocket).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (socket) {
    if (!socket.isSocket()) throw Error('Smoke path is not a socket');
    await unlink(smokeSocket);
  }
  process.umask(0o077);
  let active = 0;
  const server = http.createServer(async (request, response) => {
    if (request.url === '/health' && request.method === 'GET') { response.writeHead(204).end(); return; }
    if (request.url !== '/smoke' || request.method !== 'POST') { response.writeHead(404).end(); return; }
    if (active >= 2) { response.writeHead(503).end(); return; }
    active++;
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > maxGameBytes * 6 + 512) { response.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const input = schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      if (Buffer.byteLength(input.source) > maxGameBytes) { response.writeHead(413).end(); return; }
      const result = await execute(JSON.stringify(input), response);
      if (!response.destroyed) response.writeHead(200, { 'Content-Type': 'application/json' }).end(result);
    } catch {
      if (!response.destroyed) response.writeHead(503).end();
    } finally {
      active--;
    }
  });
  server.requestTimeout = 5000;
  server.listen(smokeSocket);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
}

function execute(input: string, response: http.ServerResponse): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--max-old-space-size=48', entry], { env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
    let output = '';
    let timedOut = false;
    const stop = () => { child.kill('SIGKILL'); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, 2000);
    response.once('close', stop);
    child.stdin.on('error', () => undefined);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data: string) => { output += data; if (output.length > 8192) stop(); });
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      response.off('close', stop);
      if (timedOut) resolve(JSON.stringify([{ code: 'SMOKE_TIMEOUT', line: null, column: null, message: 'Reduce per-frame computation.' }]));
      else if (code === 0) resolve(output);
      else reject(new Error('Smoke child failed'));
    });
    child.stdin.end(input);
  });
}
