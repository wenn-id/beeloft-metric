import { describe, expect, it } from 'vitest';
import { barGeometry, chartAxisMax, CHART_FALLBACK_AXIS_MAX } from '../../src/utils/metricChartGeometry.js';

// The 250px chart: plot area from y=18 (axis max) down to the baseline at y=225.
const PLOT_TOP = 18;
const PLOT_BOTTOM = 225;

/** What the chart drew before: a 2px minimum for every bar on an axis of at least 100. */
function previousBar(value: number, series: number[]) {
  const axisMax = Math.ceil(Math.max(100, ...series) * 1.12);
  const y = PLOT_BOTTOM - Math.round((value / axisMax) * (PLOT_BOTTOM - PLOT_TOP));
  return { y, height: Math.max(2, PLOT_BOTTOM - y) };
}

describe('Analytics audit #39 (#152): a bar is as tall as its value, and zero has no bar', () => {
  it('daily impressions [0, 1]: the zero bar has height 0 on the baseline, the 1 bar is taller', () => {
    const series = [0, 1];
    // Before: both 2px, and the zero bar started on the baseline and hung 2px below it.
    expect(previousBar(0, series)).toEqual({ y: 225, height: 2 });
    expect(previousBar(1, series).height).toBe(2);

    const axisMax = chartAxisMax(series);
    expect(axisMax).toBe(2);
    const zero = barGeometry(0, axisMax, PLOT_TOP, PLOT_BOTTOM);
    const one = barGeometry(1, axisMax, PLOT_TOP, PLOT_BOTTOM);
    expect(zero).toEqual({ y: PLOT_BOTTOM, height: 0 });
    expect(zero.y + zero.height).toBe(PLOT_BOTTOM);
    expect(one).toEqual({ y: 121.5, height: 103.5 });
    expect(one.y + one.height).toBe(PLOT_BOTTOM);
    expect(one.height).toBeGreaterThan(zero.height);
  });

  it('the axis is scaled from the data: whole, even, with headroom; 100 only for an all-zero range', () => {
    expect(chartAxisMax([0, 1])).toBe(2);
    expect(chartAxisMax([3])).toBe(4);
    expect(chartAxisMax([5, 2])).toBe(6);
    expect(chartAxisMax([100])).toBe(112);
    expect(chartAxisMax([1000, 250])).toBe(1120);
    // Impressions and reach share the axis; unmeasured days are skipped.
    expect(chartAxisMax([40, null, undefined, 90])).toBe(102);
    expect(chartAxisMax([0, 0, 0])).toBe(CHART_FALLBACK_AXIS_MAX);
    expect(chartAxisMax([null, null])).toBe(CHART_FALLBACK_AXIS_MAX);
    expect(chartAxisMax([])).toBe(CHART_FALLBACK_AXIS_MAX);
  });

  it('an all-zero range draws no bars at all', () => {
    const axisMax = chartAxisMax([0, 0, 0]);
    for (const v of [0, 0, 0]) expect(barGeometry(v, axisMax, PLOT_TOP, PLOT_BOTTOM).height).toBe(0);
  });

  it('a small positive value keeps its scaled height instead of a 2px minimum', () => {
    const series = [1, 10000];
    const axisMax = chartAxisMax(series);
    const small = barGeometry(1, axisMax, PLOT_TOP, PLOT_BOTTOM);
    // Before: 2px, about 100 times its share of the axis.
    expect(previousBar(1, series).height).toBe(2);
    expect(small.height).toBeGreaterThan(0);
    expect(small.height).toBeLessThan(0.1);
    expect(small.y + small.height).toBeCloseTo(PLOT_BOTTOM, 6);
  });

  it('heights are proportional and never leave the plot area', () => {
    const axisMax = chartAxisMax([50, 100]);
    const half = barGeometry(50, axisMax, PLOT_TOP, PLOT_BOTTOM);
    const full = barGeometry(100, axisMax, PLOT_TOP, PLOT_BOTTOM);
    expect(full.height / half.height).toBeCloseTo(2, 2);
    expect(full.y).toBeGreaterThanOrEqual(PLOT_TOP);
    // A value above the axis (should not happen) is capped at the plot top, not drawn outside.
    expect(barGeometry(500, 100, PLOT_TOP, PLOT_BOTTOM)).toEqual({ y: PLOT_TOP, height: PLOT_BOTTOM - PLOT_TOP });
    // Garbage in, no bar out.
    expect(barGeometry(Number.NaN, 100, PLOT_TOP, PLOT_BOTTOM).height).toBe(0);
    expect(barGeometry(-5, 100, PLOT_TOP, PLOT_BOTTOM).height).toBe(0);
    expect(barGeometry(5, 0, PLOT_TOP, PLOT_BOTTOM).height).toBe(0);
  });
});
