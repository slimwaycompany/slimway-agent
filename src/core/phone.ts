/** Normalise KZ/RU phone → 7XXXXXXXXXX (11 digits starting with 7).
 *  Returns null when the input is too short or unrecognisable. */
export function normalizePhoneKz(raw: string): string | null {
  const d = raw.replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') return '7' + d.slice(1);
  if (d.length === 11 && d[0] === '7') return d;
  if (d.length === 10) return '7' + d;
  return null;
}
