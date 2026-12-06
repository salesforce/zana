export class SharingError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export async function sharing<T>(path: string, body?: unknown): Promise<T> {
  const [route, params] = path.split('?');
  const response = await fetch(`/api/connect/artifacts/${route}/${params ? `?${params}` : ''}`, {
    cache: 'no-store',
    ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  });
  const result = await response.json();
  if (!response.ok) throw new SharingError(response.status, result.error ?? 'sharing_unavailable');
  return result as T;
}
