// Minimal server-side InBody QR meta parser (height, age, gender)
// Mirrors the parsing logic from kviz/client/src/utils/inbody.ts
export interface IBQrMeta { height_cm: number; age: number; gender: 'male' | 'female'; inbody_score: number | null }

export function parseInBodyMeta(raw: string): IBQrMeta | null {
  try {
    const ibIdx = raw.indexOf('IBData=');
    const s = ibIdx >= 0 ? raw.slice(ibIdx + 7) : raw;
    const m = s.match(/^(270-[A-Z0-9]+?)([78]\d{10})(!+)/);
    if (!m) return null;
    let pos = s.indexOf('!') + m[2].length;
    while (s[pos] === '!') pos++;
    const data = s.slice(pos);
    const height_cm = parseInt(data.slice(0, 4), 10) / 10;
    const age = parseInt(data.slice(4, 7), 10);
    const gender: 'male' | 'female' = data[8] === 'M' ? 'male' : 'female';
    if (!height_cm || height_cm < 100 || height_cm > 250) return null;
    if (!age || age < 5 || age > 120) return null;
    const scoreRaw = parseInt(data.slice(112, 115), 10);
    const inbody_score = (scoreRaw >= 1 && scoreRaw <= 150) ? scoreRaw : null;
    return { height_cm, age, gender, inbody_score };
  } catch { return null; }
}
