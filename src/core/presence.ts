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
