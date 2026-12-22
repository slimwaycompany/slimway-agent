/** Generate a unique idempotency key for a single operation. */
export function newOpKey(): string {
  return crypto.randomUUID();
}

/** POST with an idempotency key; re-using the same key on retry returns the cached response. */
export async function postOnce(url: string, body: unknown, key?: string): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers['Idempotency-Key'] = key;
  const r = await fetch(url, { method: 'POST', credentials: 'include', headers, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({})) as Record<string, unknown>;
  return { ok: r.ok, data };
}
