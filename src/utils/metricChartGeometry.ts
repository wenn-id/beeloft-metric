/**
 * Geometry of the daily metric chart, kept free of the component so it can be tested.
 *
 * A bar's height is its value on the y-axis scale and nothing else: zero is a bar of height 0 that
 * sits on the baseline, and a small positive value is not stretched to a minimum height. Days stay
 * reachable through the chart's transparent hit columns, so a bar does not need a minimum size to
 * be hoverable.
 */

/** Axis top used when nothing in the range is above zero (all-zero or empty series). */
export const CHART_FALLBACK_AXIS_MAX = 100;

/**
 * Top of the y-axis, scaled from the values actually shown (12% headroom). Whole and even, so the
 * top and middle grid labels of a small count are whole numbers (max 1 gives 2 / 1 / 0).
 */
export function chartAxisMax(values: ReadonlyArray<number | null | undefined>): number {
  let highest = 0;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v) && v > highest) highest = v;
  }
  if (highest <= 0) return CHART_FALLBACK_AXIS_MAX;
  // Multiplied before dividing so a whole count stays exact (100 * 1.12 is 112.00000000000001).
  const padded = Math.ceil((highest * 112) / 100);
  return padded % 2 === 0 ? padded : padded + 1;
}

export interface BarGeometry {
  /** Top edge of the bar. Equals `plotBottom` for a bar of height 0. */
  y: number;
  height: number;
}

/**
 * Bar of `value` on a plot spanning `plotTop` (axis max) to `plotBottom` (zero). Zero, a negative
 * or a non-finite value has height 0; a value above the axis max is capped at the plot top.
 */
export function barGeometry(value: number, axisMax: number, plotTop: number, plotBottom: number): BarGeometry {
  const usable = plotBottom - plotTop;
  if (!Number.isFinite(value) || value <= 0 || !(axisMax > 0) || !(usable > 0)) {
    return { y: plotBottom, height: 0 };
  }
  const height = Math.round(Math.min(1, value / axisMax) * usable * 100) / 100;
  return { y: Math.round((plotBottom - height) * 100) / 100, height };
}
