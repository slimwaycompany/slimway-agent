/**
 * Pure business logic helpers for team-chat features.
 * Extracted for unit-testability — no DB or HTTP imports.
 */

// ── Polls ──────────────────────────────────────────────────────────────────

export interface VoteCount { option_no: number; count: number; voters: string[]; }

/** Hide voter names for anonymous polls. */
export function applyPollAnonymity(counts: VoteCount[], is_anonymous: boolean): VoteCount[] {
  if (!is_anonymous) return counts;
  return counts.map(c => ({ ...c, voters: [] }));
}

/** Total votes across all options (unique users, not clicks). */
export function totalUniqueVoters(counts: VoteCount[]): number {
  const seen = new Set<string>();
  for (const c of counts) for (const v of c.voters) seen.add(v);
  return seen.size;
}

// ── Topics ─────────────────────────────────────────────────────────────────

/** Returns true if the user can post in this topic. */
export function canSendInTopic(role: string, isClosed: boolean): boolean {
  if (!isClosed) return true;
  return role === 'owner' || role === 'admin';
}

// ── Scheduled messages ─────────────────────────────────────────────────────

/** Returns true if the rows returned by the conditional UPDATE are non-empty —
 *  meaning this process claimed them and should proceed to send. */
export function claimedRows<T>(rows: T[] | null): T[] {
  return rows ?? [];
}

// ── Comments ───────────────────────────────────────────────────────────────

/** Returns true only for messages that belong in the main feed (not comment threads). */
export function isMainFeedMessage(msg: { comment_of?: string | number | null }): boolean {
  return msg.comment_of == null;
}

// ── Write / pin permissions ────────────────────────────────────────────────

/** Returns true if this role can send messages in this chat given its settings. */
export function canWriteMsg(role: string, settings: Record<string, unknown>): boolean {
  const write = settings.write as string | undefined;
  if (write === 'admins') return role === 'owner' || role === 'admin';
  return true;
}

/** Returns true if this role can pin messages in this chat. */
export function canPinMsg(role: string, chatKind: string, settings: Record<string, unknown>): boolean {
  if (chatKind === 'dm') return true;
  if (role === 'owner' || role === 'admin') return true;
  return (settings.pin as string | undefined) === 'all';
}
