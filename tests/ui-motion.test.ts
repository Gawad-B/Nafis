import { describe, expect, it } from 'vitest';
import { arcPath, donutArcs, sparkPaths } from '../src/web/charts/geometry';
import { changeDirection } from '../src/web/ui/motion';

describe('changeDirection', () => {
  it('reads the sign, not the words', () => {
    expect(changeDirection('+15% vs last week')).toBe('up');
    expect(changeDirection('-3 min')).toBe('down');
    expect(changeDirection('−3 min')).toBe('down');
    expect(changeDirection('No change')).toBe('flat');
  });
});

describe('sparkPaths', () => {
  it('runs from edge to edge between the padded extremes', () => {
    expect(sparkPaths([0, 10], 100, 40, 4)).toEqual({ line: 'M0 36L100 4', area: 'M0 36L100 4L100 40L0 40Z' });
  });

  it('leaves a gap for null and shows a lone value as a dot', () => {
    const { line, area } = sparkPaths([1, 2, null, 2], 90, 40);
    expect(line.match(/M/g)).toHaveLength(2);
    expect(line.endsWith('h0')).toBe(true);
    expect(area.match(/Z/g)).toHaveLength(1);
  });

  it('puts a flat series in the middle and draws nothing for no data', () => {
    expect(sparkPaths([5, 5], 100, 40).line).toBe('M0 20L100 20');
    expect(sparkPaths([null, null], 100, 40)).toEqual({ line: '', area: '' });
  });
});

describe('donutArcs', () => {
  it('covers the circle in proportion, with a gap between neighbours', () => {
    const [a, b, none] = donutArcs([3, 1, 0], 72, 2);
    expect(none).toBeNull();
    expect(a!.share).toBe(0.75);
    expect(b!.start).toBe(0.75);
    expect((b!.from - a!.to) * 72).toBeCloseTo(2);
  });

  it('keeps a lone part just short of a full turn, so the arc is still drawn', () => {
    const [only] = donutArcs([7], 72, 2);
    expect(only!.to - only!.from).toBeGreaterThan(2 * Math.PI - 0.01);
    expect(only!.to - only!.from).toBeLessThan(2 * Math.PI);
  });

  it('takes the long way round past half a circle', () => {
    expect(arcPath(0, 0, 10, 0, 4)).toContain('A10 10 0 1 1');
    expect(arcPath(0, 0, 10, 0, 1)).toContain('A10 10 0 0 1');
  });
});
