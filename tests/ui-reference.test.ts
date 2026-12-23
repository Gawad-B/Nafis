import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BOXES, StarSchema, connectors } from '../src/web/pages/analysis/StarSchema';

type Point = [number, number];
type Segment = [Point, Point];

const lines = connectors();
const segments = (points: Point[]): Segment[] => points.slice(1).map((p, i) => [points[i], p]);
const range = (a: number, b: number) => [Math.min(a, b), Math.max(a, b)];
/** For level and upright segments their bounds are the segments themselves: meeting bounds mean crossing, touching or sharing. */
const meet = ([a, b]: Segment, [c, d]: Segment) => [0, 1].every((axis) => {
  const [p, q] = range(a[axis], b[axis]);
  const [r, s] = range(c[axis], d[axis]);
  return p <= s && r <= q;
});

describe('star schema connectors', () => {
  it('has one for every use of a dimension', () => {
    expect(lines.map((l) => `${l.from} ${l.to}`)).toHaveLength(8);
    expect(new Set(lines.map((l) => `${l.from} ${l.to}`)).size).toBe(8);
  });

  it('runs only across and down', () => {
    for (const [a, b] of lines.flatMap((l) => segments(l.points))) {
      expect((a[0] === b[0]) !== (a[1] === b[1])).toBe(true);
    }
  });

  it('never meets another connector', () => {
    for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < lines.length; j++) {
        const hit = segments(lines[i].points).some((s) => segments(lines[j].points).some((t) => meet(s, t)));
        expect(hit, `${lines[i].from} ${lines[i].to} and ${lines[j].from} ${lines[j].to}`).toBe(false);
      }
    }
  });

  it('goes through no box', () => {
    for (const line of lines) {
      for (const [a, b] of segments(line.points)) {
        const [x1, x2] = range(a[0], b[0]);
        const [y1, y2] = range(a[1], b[1]);
        for (const box of BOXES) {
          expect(x2 > box.left && x1 < box.right && y2 > box.top && y1 < box.bottom, `${line.from} ${line.to} in ${box.name}`).toBe(false);
        }
      }
    }
  });

  it('starts on its fact and ends on its dimension', () => {
    const on = (name: string, [x, y]: Point) => {
      const box = BOXES.find((b) => b.name === name)!;
      return x > box.left && x < box.right && (y === box.top || y === box.bottom);
    };
    for (const line of lines) {
      expect(on(line.from, line.points[0])).toBe(true);
      expect(on(line.to, line.points.at(-1)!)).toBe(true);
    }
  });

  it('keeps the spoken description', () => {
    const out = renderToStaticMarkup(createElement(StarSchema));
    expect(out).toContain('fact_occupancy_hourly (beds in use each hour) uses dim_department.');
    expect(out.match(/<polyline/g)).toHaveLength(8);
  });
});
