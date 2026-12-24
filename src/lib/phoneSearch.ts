/**
 * Safe client search helpers for PostgREST .or() / .ilike() queries.
 *
 * PostgREST's .or() parser treats ( ) , as structural chars.
 * Values must be wrapped in double-quotes: name.ilike."%val%"
 * Inside double-quotes: backslash and double-quote are escape chars.
 * LIKE wildcards % and _ must be double-backslashed so PostgREST
 * converts \\ → \ and LIKE converts \% → literal %.
 */

/** Escape a literal value for use inside a PostgREST double-quoted ilike pattern */
function quoteIlike(s: string): string {
  return s
    .replace(/\\/g, '\\\\')   // \ → \\
    .replace(/"/g, '\\"')     // " → \"
    .replace(/%/g, '\\\\%')  // % → \\% (PostgREST \\ → \, LIKE \% → literal %)
    .replace(/_/g, '\\\\_'); // _ → \\_ (same)
}

/** Returns digits only */
export function digitsOnly(s: string): string {
  return s.replace(/\D/g, '');
}

/**
 * Normalise phone starting with 8 to 7.
 * Works for any length (not just full 11-digit numbers).
 */
export function normalise8to7(digits: string): string {
  if (digits.startsWith('8')) return '7' + digits.slice(1);
  return digits;
}

/**
 * Build PostgREST .or() clause parts for free-text query.
 * - Multi-word query: all words must appear in name (any order) via and(...)
 * - Single word: simple ilike
 * - Phone digits (≥4): match phone column; also try 8→7 substitution
 *
 * Values are double-quoted so (, ), % and _ in user input are safe.
 */
export function buildOrParts(
  rawQuery: string,
  nameCol = 'name',
  phoneCol: string | null = 'phone_digits',
): string[] {
  const q = rawQuery.trim();
  if (!q) return [];

  const parts: string[] = [];

  // Name search
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length === 1) {
    parts.push(`${nameCol}.ilike."%${quoteIlike(words[0])}%"`);
  } else {
    // All words must appear, any order: and(col.ilike."%w1%",col.ilike."%w2%",...)
    const andParts = words.map(w => `${nameCol}.ilike."%${quoteIlike(w)}%"`);
    parts.push(`and(${andParts.join(',')})`);
  }

  // Phone digit search
  if (phoneCol) {
    const digits = digitsOnly(q);
    if (digits.length >= 4) {
      parts.push(`${phoneCol}.ilike."%${digits}%"`);
      // Also try 8→7 for partial numbers (e.g. 87011 → 77011)
      const norm = normalise8to7(digits);
      if (norm !== digits) parts.push(`${phoneCol}.ilike."%${norm}%"`);
    }
  }

  return parts;
}

/**
 * Client-side filter: returns true if name or phone matches query.
 * Supports word-order-independent name search and partial 8→7 phone match.
 */
export function matchClient(fullName: string, phone: string | null, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;

  // Name: all words must appear (any order)
  const words = q.split(/\s+/).filter(Boolean);
  const nameLower = fullName.toLowerCase();
  if (words.every(w => nameLower.includes(w))) return true;

  // Phone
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
