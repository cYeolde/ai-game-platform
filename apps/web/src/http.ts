export async function readJson(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw new ApiError(response.status, 'Request failed');
  return response.json();
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly requestId?: string, readonly code?: string) {
    super(message);
  }
}

export async function requestApi(url: string, options: RequestInit = {}): Promise<unknown> {
  const timeout = AbortSignal.timeout(25_000);
  const response = await fetch(url, {
    ...options,
    credentials: 'same-origin',
    signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(response.status, typeof body?.message === 'string' ? body.message : '请求失败，请重试。',
      typeof body?.requestId === 'string' ? body.requestId : undefined,
      typeof body?.code === 'string' ? body.code : undefined);
  }
  return response.status === 204 ? null : response.json();
}

export function jsonPost(input: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) };
}

export function displayError(error: unknown) {
  return error instanceof ApiError ? error.message : '连接失败，请重试。';
}
