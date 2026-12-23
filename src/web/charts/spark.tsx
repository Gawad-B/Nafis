import { useId } from 'react';
import { useDrawing } from '../ui/motion';
import { sparkPaths } from './geometry';

const W = 100;

/** A trend without axes, for under a key figure. Decorative: the figure beside it carries the value. */
export function Sparkline({ values, colour = 'var(--accent)', height = 44 }: {
  values: (number | null)[];
  colour?: string;
  height?: number;
}) {
  const id = useId();
  const any = values.some((v) => v !== null);
  const drawing = useDrawing(any);
  if (!any) return null;
  const { line, area } = sparkPaths(values, W, height);
  return (
    <svg className={drawing ? 'spark drawing' : 'spark'} height={height} viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}fill`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={colour} stopOpacity="0.18" />
          <stop offset="1" stopColor={colour} stopOpacity="0" />
        </linearGradient>
        <clipPath id={`${id}clip`}>
          <rect className="wipe" x="0" y="0" width={W} height={height} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${id}clip)`}>
        <path d={area} fill={`url(#${id}fill)`} />
        <path d={line} fill="none" stroke={colour} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
}
