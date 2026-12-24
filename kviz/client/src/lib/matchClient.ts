/** Returns digits only from a string */
function digits(s: string): string {
  return s.replace(/\D/g, '');
}

/**
 * Returns true if `fullName` or `phone` matches the query.
 * Handles: +7, 8→7, spaces, brackets, partial phone.
 */
export function matchClient(fullName: string, phone: string | null, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;

  // Name: match all query words in any order
  const words = q.split(/\s+/).filter(Boolean);
  const nameLow = fullName.toLowerCase();
  if (words.every(w => nameLow.includes(w))) return true;

  // Phone: compare digits
  if (!phone) return false;
  const phoneD  = digits(phone);
  const queryD  = digits(q);
  if (queryD.length >= 4) {
    if (phoneD.includes(queryD)) return true;
    // 8→7 normalisation
    if (/^8/.test(queryD) && phoneD.includes('7' + queryD.slice(1))) return true;
  }
  return false;
}
