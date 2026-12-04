// Returns a Date shifted by +5 h — use getUTC* methods for UTC+5 (Almaty) date components
export function almatyNow(): Date {
  return new Date(Date.now() + 5 * 3600 * 1000);
}
