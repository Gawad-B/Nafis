import { fmtNum } from '../format';
import { useDrawing } from '../ui/motion';
import { arcPath } from './geometry';

const QUARTER = Math.PI / 2;

/** How much of a limit is used: a half circle, with the value in words beside it. */
export function Gauge({ value, max, label, colour = 'var(--accent)', inline }: {
  value: number;
  max: number;
  label: string;
  colour?: string;
  /** Spans in place of divs, for a gauge inside a button. */
  inline?: boolean;
}) {
  const Box = inline ? 'span' : 'div';
  const drawing = useDrawing();
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const arc = (to: number) => arcPath(60, 60, 52, -QUARTER, -QUARTER + to * Math.PI);
  return (
    <Box className={drawing ? 'gauge drawing' : 'gauge'}>
      <Box className="gauge-words">
        <strong>{fmtNum(value)} of {fmtNum(max)}</strong>
        <span>{label}</span>
      </Box>
      <svg width="112" viewBox="0 0 120 68" aria-hidden="true">
        <path d={arc(1)} stroke="var(--pill-neutral)" />
        {ratio > 0 && <path className="draw" d={arc(ratio)} pathLength={1} stroke={colour} />}
      </svg>
    </Box>
  );
}
