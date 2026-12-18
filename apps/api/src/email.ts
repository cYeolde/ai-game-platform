import { randomBytes } from 'node:crypto';
import { resolveMx as defaultResolveMx } from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { normalizedEmailInput } from '../../../packages/contracts/src/create.js';
import { RequestError } from './request-errors.js';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string | null;
  pass: string | null;
  fromAddress: string;
  fromName: string;
  timeoutMs: number;
  allowInsecureLocal: boolean;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export type MxResolver = (domain: string) => Promise<Array<{ exchange: string; priority: number }>>;

const defaultTimeoutMs = 12_000;
const defaultMxTimeoutMs = 5_000;

function stripHeaderControlChars(value: string) {
  return value.replace(/[\r\n\0]/g, '').trim();
}

function isLocalHostname(host: string) {
  const normalized = host.toLowerCase();
  if (normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1') return true;
  if (!normalized.includes('.')) return true;
  if (normalized.endsWith('.local') || normalized.endsWith('.internal') || normalized.endsWith('.test')) return true;
  return false;
}

function parseFromHeader(rawFrom: string, fallbackUser: string | null): { address: string; name: string } {
  const trimmed = stripHeaderControlChars(rawFrom);
  if (!trimmed) {
    if (fallbackUser) {
      const parsed = normalizedEmailInput.safeParse(fallbackUser);
      if (parsed.success) return { address: parsed.data, name: 'Museplay' };
    }
    throw new Error('SMTP_FROM must be a valid email address when SMTP_HOST is set');
  }

  const angleMatch = trimmed.match(/^(.*)<([^<>]+)>$/);
  if (angleMatch) {
    const rawName = (angleMatch[1] ?? '').trim().replace(/^"(.*)"$/, '$1').trim();
    const parsed = normalizedEmailInput.safeParse(angleMatch[2] ?? '');
    if (!parsed.success) throw new Error('SMTP_FROM contains an invalid email address');
    return { address: parsed.data, name: rawName || 'Museplay' };
  }

  const parsed = normalizedEmailInput.safeParse(trimmed);
  if (!parsed.success) throw new Error('SMTP_FROM must be a valid email address');
  return { address: parsed.data, name: 'Museplay' };
}

export function readSmtpConfig(env: NodeJS.ProcessEnv = process.env): SmtpConfig | null {
  const host = env.SMTP_HOST?.trim() ?? '';
  if (!host) return null;
  if (/[\s\r\n\0<>]/.test(host) || host.toLowerCase().endsWith('.example')) {
    throw new Error('SMTP_HOST contains an invalid or placeholder hostname');
  }

  const rawPort = env.SMTP_PORT?.trim() ?? '';
  const rawSecure = env.SMTP_SECURE?.trim().toLowerCase() ?? '';
  let secure: boolean;
  if (rawSecure === 'true' || rawSecure === '1') {
    secure = true;
  } else if (rawSecure === 'false' || rawSecure === '0') {
    secure = false;
  } else if (!rawSecure) {
    secure = rawPort ? rawPort === '465' : true;
  } else {
    throw new Error('SMTP_SECURE must be true or false');
  }

  const port = rawPort ? Number(rawPort) : (secure ? 465 : 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SMTP_PORT must be an integer between 1 and 65535');
  }

  const user = env.SMTP_USER?.trim() || null;
  const pass = env.SMTP_PASS ?? '';
  if (Boolean(user) !== Boolean(pass)) {
    throw new Error('SMTP_USER and SMTP_PASS must both be provided when using SMTP authentication');
  }

  const { address: fromAddress, name: fromName } = parseFromHeader(env.SMTP_FROM ?? '', user);

  const rawTimeout = env.SMTP_TIMEOUT_MS?.trim() ?? '';
  const timeoutMs = rawTimeout ? Number(rawTimeout) : defaultTimeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60_000) {
    throw new Error('SMTP_TIMEOUT_MS must be an integer between 1000 and 60000');
  }

  const allowInsecureLocal = env.SMTP_ALLOW_INSECURE_LOCAL?.trim().toLowerCase() === 'true';

  return {
    host,
    port,
    secure,
    user,
    pass: user ? pass : null,
    fromAddress,
    fromName,
    timeoutMs,
    allowInsecureLocal,
  };
}

export function readMxOverrideMap(env: NodeJS.ProcessEnv = process.env): ReadonlyMap<string, boolean> {
  const raw = env.EMAIL_MX_OVERRIDE_DOMAINS?.trim() ?? '';
  const overrides = new Map<string, boolean>();
  if (!raw) return overrides;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('EMAIL_MX_OVERRIDE_DOMAINS must be valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('EMAIL_MX_OVERRIDE_DOMAINS must be a JSON object mapping .test domains to booleans');
  }
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const domain = key.trim().toLowerCase();
    if (!domain.endsWith('.test') || typeof value !== 'boolean') {
      throw new Error('EMAIL_MX_OVERRIDE_DOMAINS only supports .test domains with boolean values');
    }
    overrides.set(domain, value);
  }
  return overrides;
}

export function extractEmailDomain(email: string): string {
  const atIndex = email.lastIndexOf('@');
  if (atIndex < 1 || atIndex === email.length - 1) {
    throw new RequestError(400, 'INVALID_EMAIL', '请输入有效的邮箱地址。');
  }
  const rawDomain = email.slice(atIndex + 1).trim().toLowerCase();
  try {
    const asciiDomain = new URL(`http://${rawDomain}`).hostname.toLowerCase();
    if (!asciiDomain || !asciiDomain.includes('.')) {
      throw new RequestError(400, 'INVALID_EMAIL', '请输入有效的邮箱地址。');
    }
    return asciiDomain;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, 'INVALID_EMAIL', '请输入有效的邮箱地址。');
  }
}

export async function verifyEmailDomainMx(
  email: string,
  options: {
    resolver?: MxResolver;
    overrides?: ReadonlyMap<string, boolean>;
    timeoutMs?: number;
  } = {},
): Promise<{ domain: string; exchanges: string[] }> {
  const domain = extractEmailDomain(email);
  const override = options.overrides?.get(domain);
  if (override !== undefined) {
    if (!override) {
      throw new RequestError(400, 'EMAIL_DOMAIN_INVALID', '该邮箱域名不存在或无法接收邮件，请检查邮箱拼写。');
    }
    return { domain, exchanges: [domain] };
  }

  const resolver = options.resolver ?? defaultResolveMx;
  const timeoutMs = options.timeoutMs ?? defaultMxTimeoutMs;
  let timer: NodeJS.Timeout | undefined;
  let records: Array<{ exchange: string; priority: number }>;
  try {
    records = await Promise.race([
      resolver(domain),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const timeoutError = new Error('DNS MX lookup timed out') as NodeJS.ErrnoException;
          timeoutError.code = 'ETIMEOUT';
          reject(timeoutError);
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
    if (code === 'ENOTFOUND' || code === 'ENODATA' || code === 'ENOENT') {
      throw new RequestError(400, 'EMAIL_DOMAIN_INVALID', '该邮箱域名不存在或无法接收邮件，请检查邮箱拼写。');
    }
    throw new RequestError(503, 'EMAIL_DOMAIN_CHECK_FAILED', '暂时无法校验该邮箱域名，请稍后重试。');
  } finally {
    if (timer) clearTimeout(timer);
  }

  // Filter out RFC 7505 Null MX records (exchange === "" or ".")
  const exchanges = records
    .map((record) => record.exchange.trim().replace(/\.$/, ''))
    .filter((exchange) => exchange.length > 0);
  if (exchanges.length === 0) {
    throw new RequestError(400, 'EMAIL_DOMAIN_INVALID', '该邮箱域名不存在或无法接收邮件，请检查邮箱拼写。');
  }
  return { domain, exchanges };
}

function encodeRfc2047Utf8(text: string): string {
  const cleaned = stripHeaderControlChars(text);
  if (/^[\x20-\x7e]*$/.test(cleaned) && !/[=?"]/.test(cleaned)) return cleaned;
  return `=?UTF-8?B?${Buffer.from(cleaned, 'utf8').toString('base64')}?=`;
}

function wrapBase64(text: string): string {
  const encoded = Buffer.from(text, 'utf8').toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < encoded.length; i += 76) {
    lines.push(encoded.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

export function buildMimeMessage(config: SmtpConfig, message: EmailMessage): string {
  const recipient = normalizedEmailInput.safeParse(message.to);
  if (!recipient.success || /[\r\n\0<>]/.test(recipient.data)) {
    throw new RequestError(400, 'INVALID_EMAIL', '请输入有效的邮箱地址。');
  }
  const fromDomain = extractEmailDomain(config.fromAddress);
  const messageId = `<${randomBytes(12).toString('hex')}@${fromDomain}>`;
  const formattedFrom = config.fromName
    ? `${encodeRfc2047Utf8(config.fromName)} <${config.fromAddress}>`
    : `<${config.fromAddress}>`;

  const headers = [
    `From: ${formattedFrom}`,
    `To: <${recipient.data}>`,
    `Subject: ${encodeRfc2047Utf8(message.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    'Auto-Submitted: auto-generated',
  ];

  const body = wrapBase64(message.text).replace(/^\./gm, '..');
  return `${headers.join('\r\n')}\r\n\r\n${body}`;
}

interface SmtpResponse {
  code: number;
  lines: string[];
}

class SmtpSession {
  private socket: net.Socket | tls.TLSSocket;
  private buffer = '';
  private currentLines: string[] = [];
  private readyQueue: SmtpResponse[] = [];
  private waiter: { resolve: (res: SmtpResponse) => void; reject: (err: Error) => void } | null = null;
  private closedError: Error | null = null;
  private readonly onData = (chunk: Buffer) => this.handleData(chunk);
  private readonly onError = (err: Error) => this.fail(err);
  private readonly onClose = () => this.fail(new Error('SMTP connection closed unexpectedly'));
  private readonly onTimeout = () => this.fail(new Error('SMTP connection timed out'));

  constructor(socket: net.Socket | tls.TLSSocket, private readonly timeoutMs: number) {
    this.socket = socket;
    this.attach(socket);
  }

  private attach(socket: net.Socket | tls.TLSSocket) {
    socket.setTimeout(this.timeoutMs);
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
    socket.on('timeout', this.onTimeout);
  }

  private detach(socket: net.Socket | tls.TLSSocket) {
    socket.off('data', this.onData);
    socket.off('error', this.onError);
    socket.off('close', this.onClose);
    socket.off('timeout', this.onTimeout);
  }

  private fail(error: Error) {
    if (!this.closedError) this.closedError = error;
    if (this.waiter) {
      const pending = this.waiter;
      this.waiter = null;
      pending.reject(error);
    }
  }

  private handleData(chunk: Buffer) {
    this.buffer += chunk.toString('utf8');
    let newlineIndex = this.buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const rawLine = this.buffer.slice(0, newlineIndex).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newlineIndex + 1);
      newlineIndex = this.buffer.indexOf('\n');
      if (!rawLine) continue;

      const match = rawLine.match(/^([0-9]{3})([ -])(.*)$/);
      if (!match) {
        this.currentLines.push(rawLine);
        continue;
      }
      const code = Number(match[1]);
      const separator = match[2];
      this.currentLines.push(match[3] ?? '');
      if (separator === ' ') {
        const response: SmtpResponse = { code, lines: this.currentLines };
        this.currentLines = [];
        if (this.waiter) {
          const pending = this.waiter;
          this.waiter = null;
          pending.resolve(response);
        } else {
          this.readyQueue.push(response);
        }
      }
    }
  }

  readResponse(): Promise<SmtpResponse> {
    const queued = this.readyQueue.shift();
    if (queued) return Promise.resolve(queued);
    if (this.closedError) return Promise.reject(this.closedError);
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }

  async command(line: string): Promise<SmtpResponse> {
    if (this.closedError) throw this.closedError;
    await new Promise<void>((resolve, reject) => {
      this.socket.write(`${line}\r\n`, (err) => (err ? reject(err) : resolve()));
    });
    return this.readResponse();
  }

  async sendData(payload: string): Promise<SmtpResponse> {
    if (this.closedError) throw this.closedError;
    await new Promise<void>((resolve, reject) => {
      this.socket.write(`${payload}\r\n.\r\n`, (err) => (err ? reject(err) : resolve()));
    });
    return this.readResponse();
  }

  async upgradeToTls(servername: string): Promise<void> {
    const plainSocket = this.socket;
    this.detach(plainSocket);
    this.buffer = '';
    this.currentLines = [];
    this.readyQueue = [];

    const tlsSocket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const upgraded = tls.connect({
        socket: plainSocket,
        servername,
        rejectUnauthorized: true,
      });
      const cleanup = () => {
        upgraded.off('secureConnect', onConnect);
        upgraded.off('error', onErr);
        upgraded.off('timeout', onTo);
      };
      const onConnect = () => { cleanup(); resolve(upgraded); };
      const onErr = (err: Error) => { cleanup(); reject(err); };
      const onTo = () => { cleanup(); upgraded.destroy(); reject(new Error('SMTP STARTTLS timed out')); };
      upgraded.setTimeout(this.timeoutMs);
      upgraded.once('secureConnect', onConnect);
      upgraded.once('error', onErr);
      upgraded.once('timeout', onTo);
    });

    this.socket = tlsSocket;
    this.attach(tlsSocket);
  }

  close() {
    this.detach(this.socket);
    this.socket.destroy();
  }
}

function parseEhloCapabilities(lines: string[]): { starttls: boolean; authMethods: string[] } {
  let starttls = false;
  const authMethods = new Set<string>();
  for (const rawLine of lines) {
    const line = rawLine.trim().toUpperCase();
    if (line === 'STARTTLS') starttls = true;
    const authMatch = line.match(/^AUTH(?:[ =])(.+)$/);
    if (authMatch?.[1]) {
      for (const token of authMatch[1].split(/\s+/)) {
        if (token) authMethods.add(token);
      }
    }
  }
  return { starttls, authMethods: [...authMethods] };
}

function connectRawSocket(config: SmtpConfig): Promise<net.Socket | tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const socket = config.secure
      ? tls.connect({
        host: config.host,
        port: config.port,
        servername: config.host,
        rejectUnauthorized: true,
      })
      : net.connect({ host: config.host, port: config.port });

    const eventName = config.secure ? 'secureConnect' : 'connect';
    const cleanup = () => {
      socket.off(eventName, onConnect);
      socket.off('error', onError);
      socket.off('timeout', onTimeout);
    };
    const onConnect = () => { cleanup(); resolve(socket); };
    const onError = (err: Error) => { cleanup(); socket.destroy(); reject(err); };
    const onTimeout = () => { cleanup(); socket.destroy(); reject(new Error('SMTP connect timed out')); };

    socket.setTimeout(config.timeoutMs);
    socket.once(eventName, onConnect);
    socket.once('error', onError);
    socket.once('timeout', onTimeout);
  });
}

function isRecipientRejectionCode(code: number) {
  return code === 501 || code === 550 || code === 551 || code === 552 || code === 553 || code === 554;
}

export async function sendSmtpMail(config: SmtpConfig, message: EmailMessage): Promise<void> {
  const recipient = normalizedEmailInput.safeParse(message.to);
  if (!recipient.success || /[\r\n\0<>]/.test(recipient.data)) {
    throw new RequestError(400, 'INVALID_EMAIL', '请输入有效的邮箱地址。');
  }

  let session: SmtpSession | null = null;
  const deadlineTimer = setTimeout(() => {
    session?.close();
  }, config.timeoutMs * 2);

  try {
    const socket = await connectRawSocket(config);
    session = new SmtpSession(socket, config.timeoutMs);

    const greeting = await session.readResponse();
    if (greeting.code !== 220) {
      throw new RequestError(502, 'EMAIL_DELIVERY_FAILED', '发信服务器响应异常，请稍后重试。');
    }

    const ehloDomain = extractEmailDomain(config.fromAddress);
    let ehlo = await session.command(`EHLO ${ehloDomain}`);
    if (ehlo.code !== 250) {
      throw new RequestError(502, 'EMAIL_DELIVERY_FAILED', '发信服务器握手失败，请稍后重试。');
    }

    let capabilities = parseEhloCapabilities(ehlo.lines);
    let encrypted = config.secure;

    if (!encrypted && capabilities.starttls) {
      const starttlsRes = await session.command('STARTTLS');
      if (starttlsRes.code !== 220) {
        throw new RequestError(502, 'EMAIL_DELIVERY_FAILED', '发信服务器加密通道建立失败，请稍后重试。');
      }
      await session.upgradeToTls(config.host);
      encrypted = true;
      ehlo = await session.command(`EHLO ${ehloDomain}`);
      if (ehlo.code !== 250) {
        throw new RequestError(502, 'EMAIL_DELIVERY_FAILED', '发信服务器加密握手失败，请稍后重试。');
      }
      capabilities = parseEhloCapabilities(ehlo.lines);
    }

    if (config.user && config.pass) {
      if (!encrypted && !(config.allowInsecureLocal && isLocalHostname(config.host))) {
        throw new RequestError(502, 'EMAIL_DELIVERY_FAILED', '发信服务器不支持 TLS 加密，已拒绝发送凭证。');
      }

      let authRes: SmtpResponse;
      if (capabilities.authMethods.includes('PLAIN')) {
        const token = Buffer.from(`\0${config.user}\0${config.pass}`, 'utf8').toString('base64');
        authRes = await session.command(`AUTH PLAIN ${token}`);
      } else {
        const loginStart = await session.command('AUTH LOGIN');
        if (loginStart.code !== 334) {
          authRes = loginStart;
        } else {
          const userStep = await session.command(Buffer.from(config.user, 'utf8').toString('base64'));
          if (userStep.code !== 334) {
            authRes = userStep;
          } else {
            authRes = await session.command(Buffer.from(config.pass, 'utf8').toString('base64'));
          }
        }
      }

      if (authRes.code !== 235) {
        if (authRes.code === 530 || authRes.code === 534 || authRes.code === 535) {
          throw new RequestError(502, 'EMAIL_SMTP_AUTH_FAILED', '发信服务认证失败，请检查 SMTP 账号与授权码配置。');
        }
        throw new RequestError(502, 'EMAIL_DELIVERY_FAILED', '发信服务身份验证失败，请稍后重试。');
      }
    }

    const mailFrom = await session.command(`MAIL FROM:<${config.fromAddress}>`);
    if (mailFrom.code !== 250) {
      throw new RequestError(502, 'EMAIL_DELIVERY_FAILED', '发信人配置被服务器拒绝，请检查 SMTP_FROM 配置。');
    }

    const rcptTo = await session.command(`RCPT TO:<${recipient.data}>`);
    if (rcptTo.code !== 250 && rcptTo.code !== 251) {
      if (isRecipientRejectionCode(rcptTo.code)) {
        throw new RequestError(400, 'EMAIL_RECIPIENT_REJECTED', '该邮箱无法接收邮件（邮箱可能不存在或被拒收），请检查后重试。');
      }
      throw new RequestError(502, 'EMAIL_DELIVERY_FAILED', '验证码发送失败，请稍后重试。');
    }

    const dataStart = await session.command('DATA');
    if (dataStart.code !== 354) {
      throw new RequestError(502, 'EMAIL_DELIVERY_FAILED', '验证码发送失败，请稍后重试。');
    }

    const dataEnd = await session.sendData(buildMimeMessage(config, message));
    if (dataEnd.code !== 250) {
      if (isRecipientRejectionCode(dataEnd.code)) {
        throw new RequestError(400, 'EMAIL_RECIPIENT_REJECTED', '该邮箱无法接收邮件（邮箱可能不存在或被拒收），请检查后重试。');
      }
      throw new RequestError(502, 'EMAIL_DELIVERY_FAILED', '验证码发送失败，请稍后重试。');
    }

    await session.command('QUIT').catch(() => {});
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(502, 'EMAIL_DELIVERY_FAILED', '验证码发送失败，请检查网络或发信服务配置后重试。');
  } finally {
    clearTimeout(deadlineTimer);
    session?.close();
  }
}

export function buildRegistrationCodeEmail(code: string, expiresMinutes: number): Pick<EmailMessage, 'subject' | 'text'> {
  return {
    subject: `【Museplay】注册验证码：${code}`,
    text: [
      '你好，',
      '',
      `你正在注册 Museplay 账号，邮箱验证码为：${code}`,
      `验证码在 ${expiresMinutes} 分钟内有效，请勿向他人泄露。`,
      '',
      '如果这不是你的本人操作，请忽略此邮件。',
    ].join('\n'),
  };
}
