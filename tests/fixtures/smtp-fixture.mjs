import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';

const expectedUser = 'fixture-mailer';
const expectedPass = 'fixture-pass';

/** @type {Array<{ from: string; to: string; raw: string; text: string; code: string | null; receivedAt: string }>} */
const messages = [];
let controlMode = {
  failAuth: false,
  rejectRecipients: /** @type {string[]} */ ([]),
};

/** @param {string} raw */
function decodeMimeBody(raw) {
  const splitIndex = raw.indexOf('\r\n\r\n');
  if (splitIndex === -1) return raw;
  const headerPart = raw.slice(0, splitIndex);
  const bodyPart = raw.slice(splitIndex + 4).replace(/\r\n/g, '').trim();
  if (/Content-Transfer-Encoding:\s*base64/i.test(headerPart)) {
    try {
      return Buffer.from(bodyPart, 'base64').toString('utf8');
    } catch {
      return bodyPart;
    }
  }
  return bodyPart;
}

/** @param {string} text */
function extractCode(text) {
  const match = text.match(/(?:验证码为|注册验证码)[：:]\s*([0-9]{6})/);
  return match?.[1] ?? null;
}

/** @param {string} line */
function parseAddress(line) {
  const match = line.match(/<([^<>]+)>/);
  return match?.[1] ? match[1].trim().toLowerCase() : '';
}

const smtpServer = createNetServer((socket) => {
  let buffer = '';
  let inData = false;
  let dataLines = /** @type {string[]} */ ([]);
  let authLoginStep = 0;
  let loginUser = '';
  let authenticated = false;
  let mailFrom = '';
  let rcptTo = '';

  const reply = (/** @type {string} */ msg) => socket.write(`${msg}\r\n`);
  reply('220 smtp-fixture.test ESMTP Museplay Test Mailer');

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      idx = buffer.indexOf('\n');

      if (inData) {
        if (line === '.') {
          inData = false;
          const raw = dataLines.join('\r\n');
          dataLines = [];
          const text = decodeMimeBody(raw);
          const code = extractCode(text);
          messages.unshift({
            from: mailFrom,
            to: rcptTo,
            raw,
            text,
            code,
            receivedAt: new Date().toISOString(),
          });
          if (messages.length > 500) messages.length = 500;
          reply('250 2.0.0 Message accepted for delivery');
        } else {
          dataLines.push(line.startsWith('..') ? line.slice(1) : line);
        }
        continue;
      }

      if (authLoginStep === 1) {
        loginUser = Buffer.from(line.trim(), 'base64').toString('utf8');
        authLoginStep = 2;
        reply('334 UGFzc3dvcmQ6');
        continue;
      }

      if (authLoginStep === 2) {
        const loginPass = Buffer.from(line.trim(), 'base64').toString('utf8');
        authLoginStep = 0;
        if (controlMode.failAuth || loginUser !== expectedUser || loginPass !== expectedPass) {
          reply('535 5.7.8 Authentication credentials invalid');
        } else {
          authenticated = true;
          reply('235 2.7.0 Authentication successful');
        }
        continue;
      }

      const upper = line.toUpperCase();
      if (upper.startsWith('EHLO ') || upper === 'EHLO') {
        reply('250-smtp-fixture.test');
        reply('250-SIZE 1048576');
        reply('250 AUTH PLAIN LOGIN');
      } else if (upper.startsWith('AUTH PLAIN ')) {
        const token = line.slice(11).trim();
        const decoded = Buffer.from(token, 'base64').toString('utf8');
        const parts = decoded.split('\0');
        const user = parts[1] ?? '';
        const pass = parts[2] ?? '';
        if (controlMode.failAuth || user !== expectedUser || pass !== expectedPass) {
          reply('535 5.7.8 Authentication credentials invalid');
        } else {
          authenticated = true;
          reply('235 2.7.0 Authentication successful');
        }
      } else if (upper === 'AUTH LOGIN') {
        authLoginStep = 1;
        reply('334 VXNlcm5hbWU6');
      } else if (upper.startsWith('MAIL FROM:')) {
        if (!authenticated) {
          reply('530 5.7.0 Authentication required');
          continue;
        }
        mailFrom = parseAddress(line);
        rcptTo = '';
        reply('250 2.1.0 Sender OK');
      } else if (upper.startsWith('RCPT TO:')) {
        if (!authenticated) {
          reply('530 5.7.0 Authentication required');
          continue;
        }
        const recipient = parseAddress(line);
        if (
          recipient.startsWith('bounce-')
          || recipient.startsWith('nonexistent-')
          || controlMode.rejectRecipients.includes(recipient)
        ) {
          reply('550 5.1.1 The email account that you tried to reach does not exist');
        } else {
          rcptTo = recipient;
          reply('250 2.1.5 Recipient OK');
        }
      } else if (upper === 'DATA') {
        if (!rcptTo) {
          reply('503 5.5.1 Need RCPT command');
          continue;
        }
        inData = true;
        dataLines = [];
        reply('354 End data with <CR><LF>.<CR><LF>');
      } else if (upper === 'RSET') {
        mailFrom = '';
        rcptTo = '';
        reply('250 2.0.0 Reset OK');
      } else if (upper === 'QUIT') {
        reply('221 2.0.0 Bye');
        socket.end();
      } else {
        reply('502 5.5.1 Command not implemented');
      }
    }
  });
});

/** @param {import('node:http').IncomingMessage} req */
function readBody(req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (/** @type {Buffer} */ c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} data
 */
function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

const httpServer = createHttpServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1:8089');
  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { status: 'ok' });
  }
  if (req.method === 'GET' && url.pathname === '/messages') {
    const to = url.searchParams.get('to')?.trim().toLowerCase() ?? '';
    const filtered = to ? messages.filter((m) => m.to === to) : messages;
    return sendJson(res, 200, { messages: filtered });
  }
  if (req.method === 'DELETE' && url.pathname === '/messages') {
    messages.length = 0;
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/__control/mode') {
    const body = JSON.parse((await readBody(req)) || '{}');
    controlMode = {
      failAuth: Boolean(body.failAuth),
      rejectRecipients: Array.isArray(body.rejectRecipients)
        ? body.rejectRecipients.map((/** @type {unknown} */ item) => String(item).trim().toLowerCase())
        : [],
    };
    return sendJson(res, 200, { ok: true, controlMode });
  }
  return sendJson(res, 404, { error: 'not_found' });
});

smtpServer.listen(2525, '0.0.0.0', () => {
  console.log('smtp-fixture SMTP listening on 2525');
});
httpServer.listen(8089, '0.0.0.0', () => {
  console.log('smtp-fixture HTTP listening on 8089');
});
