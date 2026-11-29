// Dr. Priya's mark, drawn from the same numbers as drpriya-ptcheck-in/lib/core/ui/brand_mark.dart:
// twelve petals, peach on the right and teal on the left, round a dark ink centre.
const PEACH = '#efa283';
const TEAL = '#45a4b6';
const INK = '#14424c';

const INNER = 0.51;
const INNER_HALF = 8;
const OUTER_HALF = 9.6;
const CENTRE = 0.326;

const at = (radius: number, deg: number): [number, number] => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [50 + radius * Math.cos(a), 50 + radius * Math.sin(a)];
};

const petals = Array.from({ length: 12 }, (_, k) => {
  const mid = 15 + 30 * k;
  const [x1, y1] = at(INNER * 50, mid - INNER_HALF);
  const [x2, y2] = at(50, mid - OUTER_HALF);
  const [x3, y3] = at(50, mid + OUTER_HALF);
  const [x4, y4] = at(INNER * 50, mid + INNER_HALF);
  const f = (n: number) => n.toFixed(2);
  return {
    d: `M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}A50 50 0 0 1 ${f(x3)} ${f(y3)}L${f(x4)} ${f(y4)}A${f(INNER * 50)} ${f(INNER * 50)} 0 0 0 ${f(x1)} ${f(y1)}Z`,
    fill: mid < 180 ? PEACH : TEAL,
  };
});

export function BrandMark({ size = 32, title = 'Dr. Priya' }: { size?: number; title?: string | null }) {
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} role={title ? 'img' : undefined} aria-label={title ?? undefined} aria-hidden={title ? undefined : true}>
      {petals.map((p, i) => (
        <path key={i} d={p.d} fill={p.fill} />
      ))}
      <circle cx="50" cy="50" r={CENTRE * 50} fill={INK} />
    </svg>
  );
}
