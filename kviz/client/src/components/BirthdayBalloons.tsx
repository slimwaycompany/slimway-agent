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

// Fixed pastel palette (independent of card color/status)
const PALETTE = ['#FF9B9B','#9BF0A0','#FFDF7E','#9BC8FF','#FFB27E','#C09BFF','#FF9ECA','#7EE8D4'];

// viewBox is 0 0 100 100, so coordinates are in that space
export function BirthdayBalloons({ seed, large }: { seed: string; bg?: string; large?: boolean }) {
  const rng = seededRng(seed);
  // Balloon radius in viewBox units (viewBox 0–100); large cards scale up 1.4×
  const baseR = large ? 5.5 : 4;
  const count = 5 + Math.floor(rng() * 5); // 5–9

  const svgEls: string[] = [];
  let prevColorIdx = -1;
  for (let i = 0; i < count; i++) {
    // radius varies 1.0–2.5× base so we get small and large balloons
    const rScale = 1.0 + rng() * 1.5;
    const rx = baseR * rScale;
    const ry = rx * 1.3;
    const rot = (rng() - 0.5) * 30;

    let colorIdx: number;
    do { colorIdx = Math.floor(rng() * PALETTE.length); } while (colorIdx === prevColorIdx && PALETTE.length > 1);
    prevColorIdx = colorIdx;
    const color = PALETTE[colorIdx]!;

    // Position: denser at right + edges, sparser center
    const rr = rng();
    const cx = rr < 0.6 ? 55 + rng() * 40 : rr < 0.8 ? rng() * 18 : 18 + rng() * 37;
    const cy = 8 + rng() * 84;

    // Highlight glare
    const hlCx = cx - rx * 0.28;
    const hlCy = cy - ry * 0.28;
    const hlRx = rx * 0.22;
    const hlRy = ry * 0.2;

    svgEls.push(
      `<g transform="rotate(${rot.toFixed(1)},${cx.toFixed(1)},${cy.toFixed(1)})">` +
      `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="${color}"/>` +
      `<ellipse cx="${hlCx.toFixed(1)}" cy="${hlCy.toFixed(1)}" rx="${hlRx.toFixed(1)}" ry="${hlRy.toFixed(1)}" fill="rgba(255,255,255,0.65)"/>` +
      `</g>`
    );
  }

  return (
    <svg style={{
      position: 'absolute', inset: 0, width: '100%', height: '100%',
      overflow: 'hidden', borderRadius: 'inherit',
      pointerEvents: 'none', zIndex: 0, opacity: 0.6,
    }} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice"
      dangerouslySetInnerHTML={{ __html: svgEls.join('') }} />
  );
}
