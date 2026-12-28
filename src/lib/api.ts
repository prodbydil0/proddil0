export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code = '',
    public data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** JSON request with readable errors. Every failure carries a message that can be shown as is. */
export async function api<T>(url: string, options: { method?: string; body?: unknown; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<T> {
  const isForm = options.body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(url, {
      method: options.method || (options.body === undefined ? 'GET' : 'POST'),
      headers: { ...(options.body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
      body: options.body === undefined ? undefined : isForm ? (options.body as FormData) : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError('No connection to the store. Check your internet and try again.', 0, 'network');
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(String(data.error || 'Something went wrong. Please try again.'), res.status, String(data.code || ''), data);
  return data as T;
}
