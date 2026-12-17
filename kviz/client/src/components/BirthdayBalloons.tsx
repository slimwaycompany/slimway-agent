import { type ReactNode } from 'react';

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

function clamp(v: number) { return Math.max(0, Math.min(255, Math.round(v))); }

function parseHex(hex: string): [number, number, number] | null {
  const m = hex.replace('#', '').match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

function mix(rgb: [number, number, number], t: number): string {
  return `rgb(${clamp(rgb[0] + t * (255 - rgb[0]))},${clamp(rgb[1] + t * (255 - rgb[1]))},${clamp(rgb[2] + t * (255 - rgb[2]))})`;
}

export function BirthdayBalloons({ seed, bg }: { seed: string; bg: string }) {
  const rng = seededRng(seed);
  const count = 6 + Math.floor(rng() * 4); // 6–9

  const baseRgb = parseHex(bg.startsWith('#') ? bg : '#02BDB6') ?? [2, 189, 182];
  const pastelRgb: [number, number, number] = [
    clamp(baseRgb[0] + 0.42 * (255 - baseRgb[0])),
    clamp(baseRgb[1] + 0.42 * (255 - baseRgb[1])),
    clamp(baseRgb[2] + 0.42 * (255 - baseRgb[2])),
  ];
  const palette = [
    mix(pastelRgb, 0.12),  // 12% lighter
    mix(pastelRgb, 0),     // pastel base
    `rgb(${clamp(pastelRgb[0] * 0.88)},${clamp(pastelRgb[1] * 0.88)},${clamp(pastelRgb[2] * 0.88)})`,  // 12% darker
  ];

  const balloons: ReactNode[] = [];
  for (let i = 0; i < count; i++) {
    const size = 14 + Math.floor(rng() * 15);         // 14–28 px
    const rot  = (rng() - 0.5) * 30;                  // ±15°
    // bias x toward right 55–100%, sparse center, some at left edge 0–20%
    const r1 = rng();
    const x = r1 < 0.65 ? 55 + rng() * 45 : r1 < 0.85 ? rng() * 22 : 22 + rng() * 33;
    const y  = 5 + rng() * 90;
    const color = palette[Math.floor(rng() * 3)];
    const bodyH = Math.round(size * 1.3);
    const stringH = Math.round(size * 0.9);

    balloons.push(
      <div key={i} style={{
        position: 'absolute',
        left: `${x.toFixed(1)}%`,
        top: `${y.toFixed(1)}%`,
        transform: `translate(-50%, -50%) rotate(${rot.toFixed(1)}deg)`,
        width: size,
        lineHeight: 0,
      }}>
        {/* Balloon body */}
        <div style={{
          width: size, height: bodyH,
          borderRadius: '50% 50% 50% 50% / 55% 55% 45% 45%',
          background: color,
          position: 'relative',
        }}>
          {/* Highlight */}
          <div style={{
            position: 'absolute', top: '14%', left: '18%',
            width: '22%', height: '20%',
            borderRadius: '50%',
            background: 'rgba(255,255,255,0.6)',
          }} />
        </div>
        {/* Knot */}
        <div style={{
          width: 0, height: 0, margin: '0 auto',
          borderLeft: '2px solid transparent',
          borderRight: '2px solid transparent',
          borderTop: `4px solid ${color}`,
        }} />
        {/* String */}
        <div style={{
          width: 1, height: stringH, margin: '0 auto',
          background: 'rgba(100,100,100,0.4)',
        }} />
      </div>
    );
  }

  return (
    <div style={{
      position: 'absolute', inset: 0,
      overflow: 'hidden', borderRadius: 'inherit',
      pointerEvents: 'none', zIndex: 0, opacity: 0.55,
    }}>
      {balloons}
    </div>
  );
}
