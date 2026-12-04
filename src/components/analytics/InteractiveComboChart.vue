<template>
  <div class="dd-combo">
    <div
      v-if="legendMode === 'inline'"
      class="dd-combo__inline-legend"
      :aria-label="label + ' series'"
    >
      <button
        v-for="(item, index) in metrics"
        :key="item.key"
        type="button"
        class="dd-combo__legend-chip"
        :aria-pressed="isPlottable(item.key) ? !hidden.includes(item.key) : undefined"
        :disabled="!isPlottable(item.key)"
        :style="{ '--series-color': seriesColor(item, index) }"
        @click="toggle(item.key)"
      >
        <i :class="{ 'dd-combo__line': item.kind !== 'bar' }" aria-hidden="true"></i>
        <span>{{ item.label }}</span>
        <strong v-if="hasNumber(item.value)" class="tabular-nums">{{ metric(item.value, item.unit) }}</strong>
      </button>
    </div>

    <div v-else class="dd-combo__metrics" :aria-label="label + ' metrics'">
      <button
        v-for="(item, index) in metrics"
        :key="item.key"
        type="button"
        class="dd-combo__pill"
        :aria-pressed="isPlottable(item.key) ? !hidden.includes(item.key) : undefined"
        :disabled="!isPlottable(item.key)"
        :style="{ '--series-color': seriesColor(item, index) }"
        @click="toggle(item.key)"
      >
        <span class="dd-combo__label">
          <i :class="{ 'dd-combo__line': item.kind !== 'bar' }" aria-hidden="true"></i>
          <span>{{ item.label }}</span>
        </span>
        <span class="dd-combo__val-row">
          <strong>{{ metric(item.value, item.unit) }}</strong>
          <span
            v-if="hasNumber(item.deltaPct)"
            class="dd-delta"
            :data-sign="item.deltaPct > 0 ? 'up' : item.deltaPct < 0 ? 'down' : undefined"
            :title="comparisonPeriod ? 'Compared with ' + comparisonPeriod : 'Compared with previous period'"
          >{{ signedPercent(item.deltaPct) }}</span>
        </span>
      </button>
    </div>

    <div v-if="days.length" ref="plot" class="dd-combo__plot" @pointerleave="hovered = null">
      <svg :viewBox="'0 0 ' + width + ' ' + height" aria-hidden="true" @pointermove="pointAt" @click="selectPoint">
        <defs>
          <linearGradient
            v-for="line in lines"
            :key="'grad-' + line.key"
            :id="gradId(line.key)"
            x1="0" y1="0" x2="0" y2="1"
          >
            <stop offset="0%" :stop-color="line.color" stop-opacity="0.18" />
            <stop offset="100%" :stop-color="line.color" stop-opacity="0" />
          </linearGradient>
        </defs>

        <g v-for="level in levels" :key="level">
          <line
            :x1="left"
            :x2="right"
            :y1="axisY(level)"
            :y2="axisY(level)"
            :class="level === 0 ? 'dd-combo__baseline' : 'dd-combo__grid'"
          />
          <text v-if="leftMetrics.length" :x="left - 7" :y="axisY(level)" text-anchor="end">
            {{ formatAxisValue(leftRange.min + (leftRange.max - leftRange.min) * level) }}
          </text>
          <text v-if="rightMetrics.length" :x="right + 7" :y="axisY(level)">
            {{ formatAxisValue(rightRange.min + (rightRange.max - rightRange.min) * level) }}{{ rightAxisUnit }}
          </text>
        </g>

        <rect
          v-if="activeDay && hovered !== null"
          :x="pointX(activeIndex) - Math.max(barWidth / 2 + 4, step * 0.42)"
          :y="top - 2"
          :width="Math.max(barWidth + 8, step * 0.84)"
          :height="bottom - top + 4"
          rx="6"
          class="dd-combo__hover-band"
        />

        <text v-for="index in dateLabels" :key="index" :x="pointX(index)" :y="height - 6" text-anchor="middle">
          {{ days[index].date.slice(5) }}
        </text>

        <path
          v-for="bar in bars"
          :key="bar.key"
          :d="bar.path"
          :fill="bar.color"
          :fill-opacity="hovered === null ? 0.86 : bar.index === activeIndex ? 1 : 0.45"
          class="dd-combo__bar"
        />

        <g v-for="(line, idx) in lines" :key="line.key" :style="{ color: line.color }">
          <path v-if="idx === 0 && line.area" :d="line.area" :fill="'url(#' + gradId(line.key) + ')'" />
          <path
            v-if="line.path"
            :d="line.path"
            fill="none"
            stroke="currentColor"
            stroke-width="2.25"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <circle v-for="dot in line.isolated" :key="dot.index" :cx="pointX(dot.index)" :cy="dot.y" r="3" fill="currentColor" />
        </g>

        <template v-if="activeDay">
          <line :x1="pointX(activeIndex)" :x2="pointX(activeIndex)" :y1="top" :y2="bottom" class="dd-combo__cursor" />
          <g v-for="dot in activeDots" :key="dot.key">
            <circle :cx="pointX(activeIndex)" :cy="dot.y" r="7" :fill="dot.color" fill-opacity="0.18" />
            <circle
              :cx="pointX(activeIndex)"
              :cy="dot.y"
              r="4"
              fill="var(--bs-surface, var(--bm-elevated))"
              :stroke="dot.color"
              stroke-width="2.25"
            />
          </g>
        </template>
      </svg>

      <div v-if="!visible.length" class="dd-combo__message">
        {{ available.size ? 'Select a metric to show it on the chart.' : 'No daily measurements available.' }}
      </div>

      <div
        v-if="hovered !== null && activeDay && visible.length"
        class="dd-combo__tooltip"
        :class="{ 'dd-combo__tooltip--left': hovered >= days.length / 2 }"
        aria-hidden="true"
      >
        <strong>{{ activeDay.date }}</strong>
        <dl>
          <div v-for="item in detailItems" :key="item.key">
            <dt><i :style="{ background: colorForKey(item.key) }" aria-hidden="true"></i>{{ item.label }}</dt>
            <dd>{{ metric(activeDay.values[item.key], item.unit) }}</dd>
          </div>
        </dl>
      </div>
    </div>
    <p v-else class="dd-empty">No daily measurements available.</p>

    <div v-if="activeDay && !hideReadout" class="dd-combo__readout">
      <select v-model.number="selected" class="bm-select dd-combo__day-select" :aria-label="label + ' chart day'">
        <option v-for="(day, index) in days" :key="day.date" :value="index">{{ day.date }}</option>
      </select>
      <dl aria-live="polite" aria-atomic="true">
        <div v-for="item in detailItems" :key="item.key">
          <dt><i :style="{ background: colorForKey(item.key) }" aria-hidden="true"></i>{{ item.label }}</dt>
          <dd>{{ metric(days[selected]?.values[item.key], item.unit) }}</dd>
        </div>
      </dl>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { chartAxisMax } from '@/utils/metricChartGeometry';
import { chartColors, hasNumber, metric, signedPercent, type ChartDay, type ChartMetric } from './analytics';

const props = defineProps<{
  label: string;
  metrics: ChartMetric[];
  days: ChartDay[];
  details?: ChartMetric[];
  comparisonPeriod?: string;
  compactHeight?: boolean;
  shortHeight?: boolean;
  legendMode?: 'pills' | 'inline';
  fixedAxisGutter?: boolean;
  tightLineScale?: boolean;
  hideReadout?: boolean;
  colorOffset?: number;
}>();

const instanceId = Math.random().toString(36).slice(2, 8);
const gradId = (key: string) => `dd-grad-${instanceId}-${key}`;
const plot = ref<HTMLDivElement | null>(null);
const width = ref(640);
const height = computed(() => {
  if (props.shortHeight) return width.value < 480 ? 136 : 152;
  if (props.compactHeight) return width.value < 480 ? 156 : 176;
  return width.value < 480 ? 168 : 196;
});
const top = 12;
const bottom = computed(() => height.value - 24);
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const exactFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const levels = [0, 0.5, 1];
const hidden = ref<string[]>([]);
const selected = ref(0);
const hovered = ref<number | null>(null);
const activeIndex = computed(() => hovered.value ?? selected.value);
const activeDay = computed(() => props.days[activeIndex.value]);
const detailItems = computed(() => props.details || props.metrics);
const available = computed(() => new Set(props.metrics.filter((item) =>
  props.days.some((day) => hasNumber(day.values[item.key]))
).map((item) => item.key)));

const seriesColor = (_item: ChartMetric, index: number) =>
  chartColors[(index + (props.colorOffset ?? 0)) % chartColors.length];

const colorMap = computed(() => {
  const map = new Map<string, string>();
  props.metrics.forEach((item, index) => map.set(item.key, seriesColor(item, index)));
  return map;
});
const colorForKey = (key: string) => colorMap.value.get(key) ?? chartColors[0];

const isPlottable = (key: string) => available.value.has(key);
const visible = computed(() => props.metrics.map((item, index) => ({ ...item, color: seriesColor(item, index) }))
  .filter((item) => isPlottable(item.key) && !hidden.value.includes(item.key)));
const leftMetrics = computed(() => visible.value.filter((item) => item.axis !== 'right'));
const rightMetrics = computed(() => visible.value.filter((item) => item.axis === 'right'));
const rightAxisUnit = computed(() => rightMetrics.value.every((item) => item.unit === '%') ? '%' : '');
const left = computed(() => (props.fixedAxisGutter || leftMetrics.value.length ? 50 : 12));
const right = computed(() => width.value - (props.fixedAxisGutter ? 18 : rightMetrics.value.length ? 44 : 12));
const step = computed(() => (right.value - left.value) / Math.max(1, props.days.length));
const barWidth = computed(() => Math.max(4, Math.min(18, step.value * 0.58)));
const dateLabels = computed(() => {
  const count = Math.min(props.days.length, width.value < 400 ? 3 : width.value < 580 ? 5 : 8);
  return Array.from({ length: count }, (_, index) =>
    Math.round(index * (props.days.length - 1) / Math.max(1, count - 1))
  );
});

function rangeForAxis(items: ChartMetric[]): { min: number; max: number } {
  if (!items.length) return { min: 0, max: 1 };
  const counts = items.filter((item) => item.kind === 'bar');
  const lineValues = items.filter((item) => item.kind !== 'bar').flatMap((item) => props.days.map((day) => day.values[item.key])).filter(hasNumber);
  if (props.tightLineScale && counts.length === 0 && lineValues.length > 0) {
    const rawMin = Math.min(...lineValues);
    const rawMax = Math.max(...lineValues);
    const span = rawMax - rawMin;
    if (rawMin > 100 && span < rawMax * 0.15) {
      const pad = Math.max(5, Math.ceil((span || rawMax * 0.002) * 0.35));
      return { min: Math.max(0, Math.floor(rawMin - pad)), max: Math.ceil(rawMax + pad) };
    }
  }
  const values = props.days.flatMap((day) => [
    counts.reduce((sum, item) => {
      const value = day.values[item.key];
      return hasNumber(value) ? sum + value : sum;
    }, 0),
    ...items.filter((item) => item.kind !== 'bar').map((item) => day.values[item.key])
  ]);
  if (items.every((item) => item.unit === '%')) {
    const max = Math.max(0, ...values.filter(hasNumber));
    return { min: 0, max: max > 0 ? max * 1.15 : 1 };
  }
  return { min: 0, max: chartAxisMax(values) };
}

const leftRange = computed(() => rangeForAxis(leftMetrics.value));
const rightRange = computed(() => rangeForAxis(rightMetrics.value));
const formatAxisValue = (val: number) => (props.tightLineScale && leftRange.value.min > 0 ? exactFmt.format(Math.round(val)) : compact.format(val));

const pointX = (index: number) => left.value + (index + 0.5) * step.value;
const axisY = (level: number) => bottom.value - level * (bottom.value - top);
const y = (value: number, item: ChartMetric) => {
  const range = item.axis === 'right' ? rightRange.value : leftRange.value;
  const denom = Math.max(1e-6, range.max - range.min);
  const ratio = Math.min(1, Math.max(0, (value - range.min) / denom));
  return axisY(ratio);
};

function barRectPath(x: number, topY: number, w: number, h: number, roundTop: boolean): string {
  const safeH = Math.max(1.5, h);
  const r = roundTop ? Math.min(4.5, w / 2, safeH) : Math.min(1.5, w / 2, safeH / 2);
  const bottomY = topY + safeH;
  if (!roundTop) {
    return `M${x.toFixed(1)} ${topY.toFixed(1)}h${w.toFixed(1)}v${safeH.toFixed(1)}h${(-w).toFixed(1)}Z`;
  }
  return `M${x.toFixed(1)} ${bottomY.toFixed(1)}V${(topY + r).toFixed(1)}Q${x.toFixed(1)} ${topY.toFixed(1)} ${(x + r).toFixed(1)} ${topY.toFixed(1)}H${(x + w - r).toFixed(1)}Q${(x + w).toFixed(1)} ${topY.toFixed(1)} ${(x + w).toFixed(1)} ${(topY + r).toFixed(1)}V${bottomY.toFixed(1)}Z`;
}

const bars = computed(() => {
  const items = visible.value.filter((item) => item.kind === 'bar');
  return props.days.flatMap((day, index) => {
    const positive = items.filter((item) => {
      const value = day.values[item.key];
      return hasNumber(value) && value > 0;
    });
    let stack = 0;
    const x = pointX(index) - barWidth.value / 2;
    return positive.map((item, segIdx) => {
      const value = day.values[item.key] as number;
      const base = y(stack, item);
      stack += value;
      const ceiling = y(stack, item);
      const gap = segIdx > 0 ? 1.2 : 0;
      const segHeight = Math.max(1.5, base - ceiling - gap);
      const isTop = segIdx === positive.length - 1;
      return {
        key: item.key + '-' + index,
        index,
        color: item.color,
        path: barRectPath(x, ceiling, barWidth.value, segHeight, isTop)
      };
    });
  });
});

function smoothRun(pts: Array<{ x: number; y: number }>): string {
  if (!pts.length) return '';
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i === 0 ? i : i - 1];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2 < pts.length ? i + 2 : i + 1];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = Math.min(bottom.value, Math.max(top, p1.y + (p2.y - p0.y) / 6));
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = Math.min(bottom.value, Math.max(top, p2.y - (p3.y - p1.y) / 6));
    d += ` C${cp1x.toFixed(1)} ${cp1y.toFixed(1)},${cp2x.toFixed(1)} ${cp2y.toFixed(1)},${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

const lines = computed(() => visible.value.filter((item) => item.kind !== 'bar').map((item) => {
  const runs: Array<Array<{ x: number; y: number }>> = [];
  const isolated: Array<{ index: number; y: number }> = [];
  let current: Array<{ x: number; y: number }> = [];

  props.days.forEach((day, index) => {
    const value = day.values[item.key];
    if (!hasNumber(value)) {
      if (current.length === 1) isolated.push({ index: index - 1, y: current[0].y });
      if (current.length) runs.push(current);
      current = [];
      return;
    }
    current.push({ x: pointX(index), y: y(value, item) });
  });
  if (current.length === 1) isolated.push({ index: props.days.length - 1, y: current[0].y });
  if (current.length) runs.push(current);

  const path = runs.filter((run) => run.length >= 2).map(smoothRun).join(' ');
  const area = runs
    .filter((run) => run.length >= 2)
    .map((run) => `${smoothRun(run)} L${run[run.length - 1].x.toFixed(1)} ${bottom.value.toFixed(1)} L${run[0].x.toFixed(1)} ${bottom.value.toFixed(1)} Z`)
    .join(' ');
  return { key: item.key, color: item.color, path, area, isolated };
}));

const activeDots = computed(() => visible.value.flatMap((item) => {
  const value = activeDay.value?.values[item.key];
  if (item.kind === 'bar' || !hasNumber(value)) return [];
  return [{ key: item.key, color: item.color, y: y(value, item) }];
}));

function toggle(key: string) {
  hidden.value = hidden.value.includes(key) ? hidden.value.filter((item) => item !== key) : [...hidden.value, key];
}

function indexAt(event: MouseEvent) {
  const bounds = (event.currentTarget as SVGSVGElement).getBoundingClientRect();
  const x = (event.clientX - bounds.left) * width.value / bounds.width;
  if (x < left.value || x > right.value) return null;
  return Math.min(props.days.length - 1, Math.floor((x - left.value) / step.value));
}

function pointAt(event: PointerEvent) {
  if (event.pointerType !== 'touch') hovered.value = indexAt(event);
}

function selectPoint(event: MouseEvent) {
  const index = indexAt(event);
  if (index !== null) selected.value = index;
}

watch(() => props.days, (days) => {
  selected.value = Math.max(0, days.length - 1);
  hovered.value = null;
}, { immediate: true });

let resize: ResizeObserver;
onMounted(() => {
  resize = new ResizeObserver(([entry]) => {
    width.value = Math.max(180, Math.floor(entry.contentRect.width));
  });
  watch(plot, (el, previous) => {
    if (previous) resize.unobserve(previous);
    if (el) resize.observe(el);
  }, { immediate: true });
});
onBeforeUnmount(() => resize?.disconnect());
</script>

<style scoped>
.dd-combo { display: grid; gap: 10px; }

.dd-combo__inline-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.dd-combo__legend-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border: 1px solid var(--bs-line, var(--bm-divider));
  border-radius: 8px;
  background: var(--bs-bg, var(--bm-subtle));
  color: var(--bs-body, var(--bm-text));
  font-size: 0.75rem;
  font-weight: 580;
  cursor: pointer;
  transition: opacity 130ms ease, border-color 130ms ease, background-color 130ms ease;
}

.dd-combo__legend-chip[aria-pressed="true"] {
  background: color-mix(in srgb, var(--series-color) 9%, var(--bs-surface, var(--bm-elevated)));
  border-color: color-mix(in srgb, var(--series-color) 42%, var(--bs-line, var(--bm-divider)));
}

.dd-combo__legend-chip[aria-pressed="false"] {
  opacity: 0.48;
}

.dd-combo__legend-chip:disabled {
  cursor: default;
  opacity: 0.72;
}

.dd-combo__legend-chip strong {
  color: var(--bs-ink, var(--bm-text));
  font-weight: 700;
}

.dd-combo__legend-chip i {
  border: 1.5px solid var(--series-color);
  background: var(--series-color);
  border-radius: 3px;
  width: 8px;
  height: 8px;
  flex-shrink: 0;
}

.dd-combo__legend-chip i.dd-combo__line {
  height: 3px;
  width: 11px;
  border-radius: 99px;
}

.dd-combo__metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(108px, 1fr));
  gap: 6px;
}

.dd-combo__pill {
  display: grid;
  gap: 3px;
  align-content: start;
  text-align: start;
  min-width: 0;
  padding: 7px 10px;
  color: var(--bs-ink, var(--bm-text));
  border: 1px solid var(--bs-line, var(--bm-divider));
  border-radius: 10px;
  background: var(--bs-surface, var(--bm-elevated));
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, opacity 140ms ease;
}

.dd-combo__pill:hover:not(:disabled) {
  background: var(--bs-bg, var(--bm-subtle));
}

.dd-combo__pill[aria-pressed="true"] {
  background: color-mix(in srgb, var(--series-color) 7%, var(--bs-surface, var(--bm-elevated)));
  border-color: color-mix(in srgb, var(--series-color) 52%, var(--bs-line, var(--bm-divider)));
}

.dd-combo__pill[aria-pressed="false"] {
  opacity: 0.54;
}

.dd-combo__pill[aria-pressed="false"] i { background: transparent; }
.dd-combo__pill:disabled { cursor: default; opacity: 0.82; }
.dd-combo__pill:disabled i { visibility: hidden; }

.dd-combo__val-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
}

.dd-combo__pill strong {
  font-size: 1rem;
  font-weight: 700;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.dd-combo__label {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--bs-muted, var(--bm-text-muted));
  font-size: 0.75rem;
  line-height: 1.2;
}

.dd-combo__label span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dd-combo__label i {
  border: 1.5px solid var(--series-color);
  background: var(--series-color);
  border-radius: 3px;
  width: 8px;
  height: 8px;
  flex-shrink: 0;
}

.dd-combo__label i.dd-combo__line {
  height: 3px;
  border-radius: 99px;
}

.dd-combo__plot { position: relative; min-width: 0; }
.dd-combo__plot svg { display: block; width: 100%; cursor: crosshair; }
.dd-combo__plot text { fill: var(--bs-muted, var(--bm-text-muted)); dominant-baseline: middle; font-size: 10.5px; }
.dd-combo__grid { stroke: var(--bs-line, var(--bm-divider)); stroke-dasharray: 3 4; opacity: 0.85; }
.dd-combo__baseline { stroke: var(--bs-line, var(--bm-divider)); stroke-width: 1; }
.dd-combo__hover-band { fill: var(--bs-accent, var(--bm-accent)); fill-opacity: 0.08; pointer-events: none; }
.dd-combo__bar { transition: fill-opacity 130ms ease; }
.dd-combo__cursor { stroke: var(--bs-accent, var(--bm-accent)); stroke-dasharray: 3 3; opacity: 0.55; }

.dd-combo__tooltip {
  position: absolute;
  z-index: 2;
  top: 6px;
  right: 6px;
  min-width: 156px;
  max-width: calc(100% - 12px);
  pointer-events: none;
  border: 1px solid var(--bs-line, var(--bm-divider));
  padding: 8px 10px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--bs-surface, var(--bm-elevated)) 95%, transparent);
  backdrop-filter: blur(8px);
  box-shadow: var(--bm-shadow-lift);
  font-size: 0.75rem;
}

.dd-combo__tooltip--left { inset-inline: 6px auto; }
.dd-combo__tooltip strong { display: block; font-size: 0.75rem; margin-bottom: 4px; color: var(--bs-ink, var(--bm-text)); }
.dd-combo__tooltip dl { display: grid; gap: 2px; }
.dd-combo__tooltip dl > div { display: flex; justify-content: space-between; align-items: center; gap: 14px; }
.dd-combo__tooltip dt, .dd-combo__readout dt {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--bs-muted, var(--bm-text-muted));
}
.dd-combo__tooltip dt i, .dd-combo__readout dt i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.dd-combo__readout {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding: 5px 10px;
  border: 1px solid var(--bs-line, var(--bm-divider));
  border-radius: 9px;
  background: var(--bs-bg, var(--bm-subtle));
}

.dd-combo__day-select {
  width: auto;
  min-height: 30px;
  padding: 2px 8px;
  font-size: 0.75rem;
  font-weight: 600;
}

.dd-combo__readout dl {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: 0.75rem;
}

.dd-combo__readout dl > div { display: flex; align-items: center; gap: 4px; }
.dd-combo__readout dd, .dd-combo__tooltip dd { font-weight: 650; color: var(--bs-ink, var(--bm-text)); }

.dd-combo__message {
  position: absolute;
  top: 44%;
  inset-inline: 0;
  text-align: center;
  color: var(--bs-muted, var(--bm-text-muted));
  font-size: 0.8125rem;
  pointer-events: none;
}
</style>
