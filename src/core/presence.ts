const counts = new Map<string, number>();

export function track(userId: string, delta: 1 | -1): void {
  const next = (counts.get(userId) ?? 0) + delta;
  if (next <= 0) counts.delete(userId);
  else counts.set(userId, next);
}

export function online(userId: string): boolean {
  return (counts.get(userId) ?? 0) > 0;
}

export function onlineIds(): string[] {
  return [...counts.keys()];
}

export function canConnect(userId: string): boolean {
  return (counts.get(userId) ?? 0) < 5;
}

// ── Last-seen presence (team chat) ───────────────────────────────────────────
const ONLINE_MS = 5 * 60 * 1000;

export function isOnlineAt(lastSeenAt: string | null | undefined): boolean {
  if (!lastSeenAt) return false;
  return Date.now() - new Date(lastSeenAt).getTime() < ONLINE_MS;
}

export function presenceText(lastSeenAt: string | null | undefined): string {
  if (!lastSeenAt) return '';
  if (isOnlineAt(lastSeenAt)) return 'в сети';
  const d = new Date(lastSeenAt);
  return 'был в ' + d.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
}
