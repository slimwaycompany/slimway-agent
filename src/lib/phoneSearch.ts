/**
 * Safe client search helpers for PostgREST .or() / .ilike() queries.
 * PostgREST .or() parses the string — unescaped (, ), % and _ break it.
 */

/** Escape special PostgREST / LIKE metacharacters in a literal string */
export function escapeIlike(s: string): string {
  // Escape LIKE wildcards % and _ so they match literally
  // Escape PostgREST .or() structural chars ( ) , so the clause isn't misparse
  return s.replace(/[%_(),]/g, c => `\\${c}`);
}

/**
 * Normalise a phone string to digits only.
 * Returns the string without any non-digit chars.
 */
export function digitsOnly(s: string): string {
  return s.replace(/\D/g, '');
}

/**
 * Convert a Kazakhstan-style phone starting with 8 → 7.
 * Only converts when the string starts with exactly "8" followed by 10 digits.
 */
export function normalise8to7(digits: string): string {
  if (/^8\d{10}$/.test(digits)) return '7' + digits.slice(1);
  return digits;
}

/**
 * Build PostgREST .or() clause parts for a free-text query against a name column
 * and an optional phone_digits column.
 *
 * @param rawQuery   - what the user typed
 * @param nameCol    - column name to search by name  (default "name")
 * @param phoneCol   - column name to search by phone (default "phone_digits"; pass null to skip)
 * @returns array of clause strings, join with comma for .or()
 *
 * Example: buildOrParts('иванов', 'full_name', 'phone')
 *   → ["full_name.ilike.%иванов%"]
 *
 * Example: buildOrParts('8701', 'name', 'phone_digits')
 *   → ["name.ilike.%8701%", "phone_digits.ilike.%8701%", "phone_digits.ilike.%7701%"]
 */
export function buildOrParts(
  rawQuery: string,
  nameCol = 'name',
  phoneCol: string | null = 'phone_digits',
): string[] {
  const q = rawQuery.trim();
  if (!q) return [];

  const escaped = escapeIlike(q);
  const parts: string[] = [`${nameCol}.ilike.%${escaped}%`];

  if (!phoneCol) return parts;

  const digits = digitsOnly(q);
  if (digits.length >= 4) {
    parts.push(`${phoneCol}.ilike.%${digits}%`);
    // Also try 8→7 normalisation for incomplete phone starting with 8
    const norm = normalise8to7(digits);
    if (norm !== digits) parts.push(`${phoneCol}.ilike.%${norm}%`);
  }

  return parts;
}

/**
 * Returns true if `fullName` or `phone` matches the query.
 * Used for client-side filtering (reports, etc.).
 */
export function matchClient(fullName: string, phone: string | null, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (fullName.toLowerCase().includes(q)) return true;
  if (!phone) return false;
  const phoneDigits = digitsOnly(phone);
  const queryDigits = digitsOnly(q);
  if (queryDigits.length >= 4) {
    if (phoneDigits.includes(queryDigits)) return true;
    const norm = normalise8to7(queryDigits);
    if (norm !== queryDigits && phoneDigits.includes(norm)) return true;
  }
  return false;
}
