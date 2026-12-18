import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { hashVerificationCode, verifyVerificationCodeHash } from '../apps/api/src/auth.js';
import {
  buildMimeMessage,
  buildRegistrationCodeEmail,
  readMxOverrideMap,
  readSmtpConfig,
  sendSmtpMail,
  verifyEmailDomainMx,
} from '../apps/api/src/email.js';
import { RequestError } from '../apps/api/src/request-errors.js';
import { emailCodeRequestInput, registerInput } from '../packages/contracts/src/create.js';

async function startTestSmtpServer(options: {
  authMethods?: string;
  rejectRecipient?: boolean;
  failAuth?: boolean;
} = {}) {
  const authMethods = options.authMethods ?? 'PLAIN LOGIN';
  const received: Array<{ from: string; to: string; body: string; authUsed: string }> = [];

  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let dataLines: string[] = [];
    let authLoginStep = 0;
    let loginUser = '';
    let authUsed = '';
    let from = '';
    let to = '';
    const reply = (msg: string) => socket.write(`${msg}\r\n`);
    reply('220 test-smtp.local ESMTP');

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
            received.push({ from, to, body: dataLines.join('\r\n'), authUsed });
            dataLines = [];
            reply('250 2.0.0 OK');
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
          const pass = Buffer.from(line.trim(), 'base64').toString('utf8');
          authLoginStep = 0;
          if (options.failAuth || loginUser !== 'sender@museplay.test' || pass !== 'secret-pass') {
            reply('535 5.7.8 Auth failed');
          } else {
            authUsed = 'LOGIN';
            reply('235 2.7.0 OK');
          }
          continue;
        }

        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO ')) {
          reply('250-test-smtp.local');
          reply(`250 AUTH ${authMethods}`);
        } else if (upper.startsWith('AUTH PLAIN ')) {
          const decoded = Buffer.from(line.slice(11).trim(), 'base64').toString('utf8');
          const [, user, pass] = decoded.split('\0');
          if (options.failAuth || user !== 'sender@museplay.test' || pass !== 'secret-pass') {
            reply('535 5.7.8 Auth failed');
          } else {
            authUsed = 'PLAIN';
            reply('235 2.7.0 OK');
          }
        } else if (upper === 'AUTH LOGIN') {
          authLoginStep = 1;
          reply('334 VXNlcm5hbWU6');
        } else if (upper.startsWith('MAIL FROM:')) {
          from = line.slice(10).trim();
          reply('250 OK');
        } else if (upper.startsWith('RCPT TO:')) {
          to = line.slice(8).trim();
          if (options.rejectRecipient) reply('550 5.1.1 User unknown');
          else reply('250 OK');
        } else if (upper === 'DATA') {
          inData = true;
          reply('354 Go ahead');
        } else if (upper === 'QUIT') {
          reply('221 Bye');
          socket.end();
        } else {
          reply('502 Not implemented');
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind test SMTP server');
  return {
    port: address.port,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('SMTP config, MX verification, and verification code helpers', () => {
  it('parses SMTP configuration and validates partial/invalid configs strictly', () => {
    expect(readSmtpConfig({})).toBeNull();
    expect(readSmtpConfig({ SMTP_PORT: '465', SMTP_SECURE: 'true' })).toBeNull();

    expect(readSmtpConfig({
      SMTP_HOST: 'smtp.qq.com',
      SMTP_USER: 'maker@qq.com',
      SMTP_PASS: 'auth-code',
    })).toEqual({
      host: 'smtp.qq.com',
      port: 465,
      secure: true,
      user: 'maker@qq.com',
      pass: 'auth-code',
      fromAddress: 'maker@qq.com',
      fromName: 'Museplay',
      timeoutMs: 12000,
      allowInsecureLocal: false,
    });

    expect(readSmtpConfig({
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '587',
      SMTP_USER: 'maker@gmail.com',
      SMTP_PASS: 'app-pass',
      SMTP_FROM: 'Museplay Team <noreply@museplay.app>',
    })).toMatchObject({
      host: 'smtp.gmail.com',
      port: 587,
      secure: false,
      fromAddress: 'noreply@museplay.app',
      fromName: 'Museplay Team',
    });

    expect(() => readSmtpConfig({ SMTP_HOST: 'smtp.example', SMTP_FROM: 'a@b.com' })).toThrow();
    expect(() => readSmtpConfig({ SMTP_HOST: 'smtp.qq.com', SMTP_USER: 'only-user@qq.com' })).toThrow();
    expect(() => readSmtpConfig({ SMTP_HOST: 'smtp.qq.com', SMTP_PORT: '99999', SMTP_FROM: 'a@b.com' })).toThrow();
  });

  it('restricts MX override maps to .test domains only', () => {
    const map = readMxOverrideMap({ EMAIL_MX_OVERRIDE_DOMAINS: '{"example.test":true,"bad.test":false}' });
    expect(map.get('example.test')).toBe(true);
    expect(map.get('bad.test')).toBe(false);
    expect(() => readMxOverrideMap({ EMAIL_MX_OVERRIDE_DOMAINS: '{"gmail.com":true}' })).toThrow();
    expect(() => readMxOverrideMap({ EMAIL_MX_OVERRIDE_DOMAINS: 'not-json' })).toThrow();
  });

  it('classifies DNS MX results including Null MX, NXDOMAIN, and timeouts', async () => {
    const ok = await verifyEmailDomainMx('alice@valid.example', {
      resolver: async () => [{ exchange: 'mx1.valid.example.', priority: 10 }],
    });
    expect(ok).toEqual({ domain: 'valid.example', exchanges: ['mx1.valid.example'] });

    // RFC 7505 Null MX must be rejected as EMAIL_DOMAIN_INVALID
    await expect(verifyEmailDomainMx('alice@nullmx.example', {
      resolver: async () => [{ exchange: '.', priority: 0 }],
    })).rejects.toMatchObject({ statusCode: 400, code: 'EMAIL_DOMAIN_INVALID' });

    await expect(verifyEmailDomainMx('alice@missing.example', {
      resolver: async () => {
        const err = new Error('NXDOMAIN') as NodeJS.ErrnoException;
        err.code = 'ENOTFOUND';
        throw err;
      },
    })).rejects.toMatchObject({ statusCode: 400, code: 'EMAIL_DOMAIN_INVALID' });

    await expect(verifyEmailDomainMx('alice@timeout.example', {
      resolver: async () => {
        const err = new Error('Timeout') as NodeJS.ErrnoException;
        err.code = 'ETIMEOUT';
        throw err;
      },
    })).rejects.toMatchObject({ statusCode: 503, code: 'EMAIL_DOMAIN_CHECK_FAILED' });
  });

  it('validates contracts and hashes 6-digit verification codes safely', () => {
    expect(emailCodeRequestInput.parse({ email: '  USER@Example.COM ' })).toEqual({ email: 'user@example.com' });
    expect(registerInput.safeParse({
      email: 'user@example.com',
      password: 'password123',
      displayName: '玩家',
      verificationCode: '123456',
    }).success).toBe(true);
    expect(registerInput.safeParse({
      email: 'user@example.com',
      password: 'password123',
      displayName: '玩家',
      verificationCode: '12345',
    }).success).toBe(false);

    const salt = '0123456789abcdef0123456789abcdef';
    const hash = hashVerificationCode(salt, '482910');
    expect(verifyVerificationCodeHash(salt, '482910', hash)).toBe(true);
    expect(verifyVerificationCodeHash(salt, '482911', hash)).toBe(false);
  });

  it('delivers UTF-8 MIME mail over SMTP (AUTH PLAIN & AUTH LOGIN) and maps 550/535 errors', async () => {
    const plainServer = await startTestSmtpServer({ authMethods: 'PLAIN' });
    try {
      const config = {
        host: '127.0.0.1',
        port: plainServer.port,
        secure: false,
        user: 'sender@museplay.test',
        pass: 'secret-pass',
        fromAddress: 'sender@museplay.test',
        fromName: 'Museplay',
        timeoutMs: 5000,
        allowInsecureLocal: true,
      };
      const mail = buildRegistrationCodeEmail('654321', 10);
      expect(buildMimeMessage(config, { to: 'user@example.test', ...mail })).toContain('Content-Transfer-Encoding: base64');
      await sendSmtpMail(config, { to: 'user@example.test', ...mail });
      expect(plainServer.received).toHaveLength(1);
      const firstPlain = plainServer.received[0];
      expect(firstPlain?.authUsed).toBe('PLAIN');
      const [, base64Body] = (firstPlain?.body ?? '').split('\r\n\r\n');
      expect(Buffer.from((base64Body ?? '').replace(/\r\n/g, ''), 'base64').toString('utf8')).toContain('654321');
    } finally {
      await plainServer.close();
    }

    const loginServer = await startTestSmtpServer({ authMethods: 'LOGIN' });
    try {
      await sendSmtpMail({
        host: '127.0.0.1',
        port: loginServer.port,
        secure: false,
        user: 'sender@museplay.test',
        pass: 'secret-pass',
        fromAddress: 'sender@museplay.test',
        fromName: 'Museplay',
        timeoutMs: 5000,
        allowInsecureLocal: true,
      }, { to: 'user@example.test', ...buildRegistrationCodeEmail('112233', 10) });
      expect(loginServer.received).toHaveLength(1);
      expect(loginServer.received[0]?.authUsed).toBe('LOGIN');
    } finally {
      await loginServer.close();
    }

    const rejectServer = await startTestSmtpServer({ rejectRecipient: true });
    try {
      await expect(sendSmtpMail({
        host: '127.0.0.1',
        port: rejectServer.port,
        secure: false,
        user: 'sender@museplay.test',
        pass: 'secret-pass',
        fromAddress: 'sender@museplay.test',
        fromName: 'Museplay',
        timeoutMs: 5000,
        allowInsecureLocal: true,
      }, { to: 'nobody@example.test', ...buildRegistrationCodeEmail('112233', 10) }))
        .rejects.toMatchObject({ statusCode: 400, code: 'EMAIL_RECIPIENT_REJECTED' } satisfies Partial<RequestError>);
    } finally {
      await rejectServer.close();
    }

    const badAuthServer = await startTestSmtpServer({ failAuth: true });
    try {
      await expect(sendSmtpMail({
        host: '127.0.0.1',
        port: badAuthServer.port,
        secure: false,
        user: 'sender@museplay.test',
        pass: 'secret-pass',
        fromAddress: 'sender@museplay.test',
        fromName: 'Museplay',
        timeoutMs: 5000,
        allowInsecureLocal: true,
      }, { to: 'user@example.test', ...buildRegistrationCodeEmail('112233', 10) }))
        .rejects.toMatchObject({ statusCode: 502, code: 'EMAIL_SMTP_AUTH_FAILED' } satisfies Partial<RequestError>);
    } finally {
      await badAuthServer.close();
    }
  });
});
