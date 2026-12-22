function seededRng(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  let x = h || 1;
  return () => {
    x ^= x << 13; x ^= x >> 17; x ^= x << 5;
    x = x >>> 0;
    return x / 0xFFFFFFFF;
  };
}

// Muted festive palette — works in both light and dark themes
const PALETTE = ['#F4A6A6','#F7C873','#9FD8B5','#9DC3F0','#C3A6EE','#F2A9CF','#8FD9D2','#F5B98A'];

// Darken a hex color by ~18% (mix with black)
function darken(hex: string, pct = 0.18): string {
  const r = parseInt(hex.slice(1,3),16), g = parseInt(hex.slice(3,5),16), b = parseInt(hex.slice(5,7),16);
  const d = (v: number) => Math.round(v * (1 - pct)).toString(16).padStart(2,'0');
  return `#${d(r)}${d(g)}${d(b)}`;
}

// SVG path for a balloon shape (teardrop with pointed bottom) in viewBox units
function balloonPath(cx: number, cy: number, r: number): string {
  // Upper body is roughly a circle of radius r centred at (cx, cy - r*0.1)
  // Narrows to a sharp point at (cx, cy + r*1.1)
  const bc = cy - r * 0.1; // body centre y
  const pt = cy + r * 1.1; // tip point y
  return [
    `M ${cx.toFixed(1)},${(bc - r).toFixed(1)}`,
    `C ${(cx + r * 1.4).toFixed(1)},${(bc - r).toFixed(1)} ${(cx + r * 1.1).toFixed(1)},${(bc + r * 0.6).toFixed(1)} ${cx.toFixed(1)},${pt.toFixed(1)}`,
    `C ${(cx - r * 1.1).toFixed(1)},${(bc + r * 0.6).toFixed(1)} ${(cx - r * 1.4).toFixed(1)},${(bc - r).toFixed(1)} ${cx.toFixed(1)},${(bc - r).toFixed(1)}`,
    'Z',
  ].join(' ');
}

// Small triangular knot just below the tip
function knotPath(cx: number, tipY: number, r: number): string {
  const ky = tipY;
  return `M ${(cx - r * 0.12).toFixed(1)},${ky.toFixed(1)} L ${(cx + r * 0.12).toFixed(1)},${ky.toFixed(1)} L ${cx.toFixed(1)},${(ky + r * 0.28).toFixed(1)} Z`;
}

export function BirthdayBalloons({ seed, large, animate = true }: { seed: string; large?: boolean; animate?: boolean }) {
  const rng = seededRng(seed);
  const baseR = large ? 5.5 : 4;
  const count = 5 + Math.floor(rng() * 5); // 5–9
  const opacity = large ? 0.7 : 0.55;

  const defs: string[] = [];
  const els:  string[] = [];

  let prevColorIdx = -1;
  for (let i = 0; i < count; i++) {
    const rScale = 1.0 + rng() * 1.5;
    const r   = baseR * rScale;
    const rot = (rng() - 0.5) * 30;

    let colorIdx: number;
    do { colorIdx = Math.floor(rng() * PALETTE.length); } while (colorIdx === prevColorIdx);
    prevColorIdx = colorIdx;
    const color = PALETTE[colorIdx]!;
    const dark  = darken(color);

    // Position: bias toward right
    const rr = rng();
    const cx = rr < 0.6 ? 55 + rng() * 40 : rr < 0.8 ? rng() * 18 : 18 + rng() * 37;
    const cy = 8 + rng() * 76;

    const gradId   = `bg${seed.slice(0,4)}${i}`;
    const shadowId = `sf${seed.slice(0,4)}${i}`;

    // Radial gradient: white glare top-left → main color → dark edge
    defs.push(
      `<radialGradient id="${gradId}" cx="30%" cy="22%" r="70%" gradientUnits="objectBoundingBox">` +
      `<stop offset="0%" stop-color="white" stop-opacity="0.55"/>` +
      `<stop offset="38%" stop-color="${color}" stop-opacity="1"/>` +
      `<stop offset="100%" stop-color="${dark}" stop-opacity="1"/>` +
      `</radialGradient>`,
      `<filter id="${shadowId}" x="-25%" y="-5%" width="150%" height="140%">` +
      `<feDropShadow dx="0" dy="0.6" stdDeviation="0.4" flood-opacity="0.15"/>` +
      `</filter>`,
    );

    // Animation: swing ±3°, period 6–9s, random phase offset
    const dur   = (6 + rng() * 3).toFixed(1);
    const delay = (rng() * -9).toFixed(1); // negative = random phase
    const animStyle = (animate)
      ? `animation:bsw${i} ${dur}s ${delay}s ease-in-out infinite;transform-box:fill-box;transform-origin:50% 100%;`
      : '';
    const animCSS = animate
      ? `@keyframes bsw${i}{0%,100%{transform:rotate(-3deg)}50%{transform:rotate(3deg)}}`
      : '';

    const tipY = cy - r * 0.1 + r * 1.1;
    els.push(
      (animCSS ? `<style>${animCSS}@media(prefers-reduced-motion:reduce){.bl${i}{animation:none}}</style>` : '') +
      `<g class="bl${i}" style="${animStyle}" transform="rotate(${rot.toFixed(1)},${cx.toFixed(1)},${cy.toFixed(1)})">` +
      `<path d="${balloonPath(cx, cy, r)}" fill="url(#${gradId})" filter="url(#${shadowId})"/>` +
      `<path d="${knotPath(cx, tipY, r)}" fill="${color}"/>` +
      `</g>`,
    );
  }

  return (
    <svg style={{
      position: 'absolute', inset: 0, width: '100%', height: '100%',
      overflow: 'hidden', borderRadius: 'inherit',
      pointerEvents: 'none', zIndex: 0, opacity,
    }}
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 100 100"
      preserveAspectRatio="xMidYMid slice"
      dangerouslySetInnerHTML={{ __html: `<defs>${defs.join('')}</defs>${els.join('')}` }}
    />
  );
}
