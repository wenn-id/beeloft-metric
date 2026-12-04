<template>
  <div class="dd-combo">
    <div class="dd-combo__metrics" :aria-label="label + ' metrics'">
      <button
        v-for="(item, index) in metrics"
        :key="item.key"
        type="button"
        class="dd-combo__pill"
        :aria-pressed="isPlottable(item.key) ? !hidden.includes(item.key) : undefined"
        :disabled="!isPlottable(item.key)"
        :style="{ '--series-color': color(index) }"
        @click="toggle(item.key)"
      >
        <span class="dd-combo__label">
          <i :class="{ 'dd-combo__line': item.kind !== 'bar' }" aria-hidden="true"></i>{{ item.label }}
        </span>
        <strong>{{ metric(item.value, item.unit) }}</strong>
        <span
          v-if="hasNumber(item.deltaPct)"
          class="dd-delta"
          :data-sign="item.deltaPct > 0 ? 'up' : item.deltaPct < 0 ? 'down' : undefined"
          :title="comparisonPeriod ? 'Compared with ' + comparisonPeriod : 'Compared with previous period'"
        >{{ signedPercent(item.deltaPct) }}</span>
      </button>
    </div>

    <div v-if="days.length" ref="plot" class="dd-combo__plot" @pointerleave="hovered = null">
      <svg :viewBox="'0 0 ' + width + ' ' + height" aria-hidden="true" @pointermove="pointAt" @click="selectPoint">
        <g v-for="level in levels" :key="level">
          <line :x1="left" :x2="right" :y1="axisY(level)" :y2="axisY(level)" class="dd-combo__grid" />
          <text v-if="leftMetrics.length" :x="left - 5" :y="axisY(level)" text-anchor="end">
            {{ compact.format(leftMax * level) }}
          </text>
          <text v-if="rightMetrics.length" :x="right + 5" :y="axisY(level)">
            {{ compact.format(rightMax * level) }}{{ rightAxisUnit }}
          </text>
        </g>

        <text v-for="index in dateLabels" :key="index" :x="pointX(index)" :y="height - 7" text-anchor="middle">
          {{ days[index].date.slice(5) }}
        </text>
        <rect
          v-for="bar in bars"
          :key="bar.key"
          :x="pointX(bar.index) - barWidth / 2"
          :width="barWidth"
          :y="bar.y"
          :height="bar.height"
          :fill="bar.color"
          fill-opacity="0.72"
        />
        <g v-for="line in lines" :key="line.key" :style="{ color: line.color }">
          <path :d="line.path" fill="none" stroke="currentColor" stroke-width="2" />
          <circle v-for="dot in line.isolated" :key="dot.index" :cx="pointX(dot.index)" :cy="dot.y" r="2.5" fill="currentColor" />
        </g>
        <template v-if="activeDay">
          <line :x1="pointX(activeIndex)" :x2="pointX(activeIndex)" :y1="top" :y2="bottom" class="dd-combo__cursor" />
          <circle
            v-for="dot in activeDots" :key="dot.key"
            :cx="pointX(activeIndex)" :cy="dot.y" r="4"
            fill="var(--bm-elevated)" :stroke="dot.color" stroke-width="2"
          />
        </template>
      </svg>
      <div v-if="!visible.length" class="dd-combo__message">
        {{ available.size ? 'Select a metric to show it on the chart.' : 'No daily measurements available.' }}
      </div>
      <div v-if="hovered !== null && activeDay && visible.length" class="dd-combo__tooltip" :class="{ 'dd-combo__tooltip--left': hovered >= days.length / 2 }" aria-hidden="true">
        <strong>{{ activeDay.date }}</strong>
        <dl>
          <div v-for="item in details || metrics" :key="item.key">
            <dt>{{ item.label }}</dt>
            <dd>{{ metric(activeDay.values[item.key], item.unit) }}</dd>
          </div>
        </dl>
      </div>
    </div>
    <p v-else class="dd-empty">No daily measurements available.</p>

    <div v-if="activeDay" class="dd-combo__readout">
      <select v-model.number="selected" class="bm-select" :aria-label="label + ' chart day'">
        <option v-for="(day, index) in days" :key="day.date" :value="index">{{ day.date }}</option>
      </select>
      <dl aria-live="polite" aria-atomic="true">
        <div v-for="item in details || metrics" :key="item.key">
          <dt>{{ item.label }}</dt>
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
}>();
const plot = ref<HTMLDivElement | null>(null);
const width = ref(640);
const height = computed(() => width.value < 480 ? 184 : 234);
const top = 14;
const bottom = computed(() => height.value - 25);
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const levels = [0, 0.5, 1];
const hidden = ref<string[]>([]);
const selected = ref(0);
const hovered = ref<number | null>(null);
const activeIndex = computed(() => hovered.value ?? selected.value);
const activeDay = computed(() => props.days[activeIndex.value]);
const available = computed(() => new Set(props.metrics.filter((item) =>
  props.days.some((day) => hasNumber(day.values[item.key]))
).map((item) => item.key)));

const color = (index: number) => chartColors[index % chartColors.length];
const isPlottable = (key: string) => available.value.has(key);
const visible = computed(() => props.metrics.map((item, index) => ({ ...item, color: color(index) }))
  .filter((item) => isPlottable(item.key) && !hidden.value.includes(item.key)));
const leftMetrics = computed(() => visible.value.filter((item) => item.axis !== 'right'));
const rightMetrics = computed(() => visible.value.filter((item) => item.axis === 'right'));
const rightAxisUnit = computed(() => rightMetrics.value.every((item) => item.unit === '%') ? '%' : '');
const left = computed(() => leftMetrics.value.length ? 46 : 12);
const right = computed(() => width.value - (rightMetrics.value.length ? 46 : 12));
const step = computed(() => (right.value - left.value) / Math.max(1, props.days.length));
const barWidth = computed(() => Math.min(26, step.value * 0.7));
const dateLabels = computed(() => {
  const count = Math.min(props.days.length, width.value < 400 ? 3 : width.value < 580 ? 5 : 8);
  return Array.from({ length: count }, (_, index) =>
    Math.round(index * (props.days.length - 1) / Math.max(1, count - 1))
  );
});

function maxForAxis(items: ChartMetric[]) {
  if (!items.length) return 1;
  const counts = items.filter((item) => item.kind === 'bar');
  const values = props.days.flatMap((day) => [
    counts.reduce((sum, item) => {
      const value = day.values[item.key];
      return hasNumber(value) ? sum + value : sum;
    }, 0),
    ...items.filter((item) => item.kind !== 'bar').map((item) => day.values[item.key])
  ]);
  if (items.every((item) => item.unit === '%')) {
    const max = Math.max(0, ...values.filter(hasNumber));
    return max > 0 ? max * 1.15 : 1;
  }
  return chartAxisMax(values);
}

const leftMax = computed(() => maxForAxis(leftMetrics.value));
const rightMax = computed(() => maxForAxis(rightMetrics.value));
const pointX = (index: number) => left.value + (index + 0.5) * step.value;
const axisY = (level: number) => bottom.value - level * (bottom.value - top);
const y = (value: number, item: ChartMetric) => axisY(value / (item.axis === 'right' ? rightMax.value : leftMax.value));

const bars = computed(() => {
  const items = visible.value.filter((item) => item.kind === 'bar');
  return props.days.flatMap((day, index) => {
    let stack = 0;
    return items.flatMap((item) => {
      const value = day.values[item.key];
      if (!hasNumber(value) || value <= 0) return [];
      const base = y(stack, item);
      stack += value;
      const ceiling = y(stack, item);
      return [{ key: item.key + '-' + index, index, y: ceiling, height: base - ceiling, color: item.color }];
    });
  });
});

const lines = computed(() => visible.value.filter((item) => item.kind !== 'bar').map((item) => {
  const points = props.days.map((day) => day.values[item.key]);
  const isolated: Array<{ index: number; y: number }> = [];
  const path = points.map((value, index) => {
    if (!hasNumber(value)) return '';
    const connects = hasNumber(points[index - 1]);
    const ordinate = y(value, item);
    if (!connects && !hasNumber(points[index + 1])) isolated.push({ index, y: ordinate });
    return (connects ? 'L' : 'M') + pointX(index) + ' ' + ordinate;
  }).join(' ');
  return { key: item.key, color: item.color, path, isolated };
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
.dd-combo { display: grid; gap: var(--spacing-12); }
.dd-combo__metrics { display: flex; flex-wrap: wrap; gap: var(--spacing-8); }
.dd-combo__pill {
  display: grid;
  gap: 2px;
  align-content: start;
  text-align: start;
  flex: 1 1 108px;
  min-width: 0;
  padding: var(--spacing-8) var(--spacing-12);
  color: var(--bm-text);
  border: 1px solid var(--bm-control-border);
  border-radius: var(--bm-radius-md);
  background: var(--bm-elevated);
}
.dd-combo__pill[aria-pressed="true"] { background: var(--bm-subtle); border-color: var(--series-color); }
.dd-combo__pill[aria-pressed="false"] i { background: transparent; }
.dd-combo__pill:disabled { cursor: default; opacity: 1; }
.dd-combo__pill:disabled i { visibility: hidden; }
.dd-combo__pill strong { font-size: 1.125rem; line-height: 1.3; overflow-wrap: anywhere; }
.dd-combo__label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--bm-text-muted);
  font-size: 0.8125rem;
}
.dd-combo__label i {
  border: 1px solid var(--series-color);
  background: var(--series-color);
  border-radius: 2px;
  width: 9px;
  height: 9px;
  flex-shrink: 0;
}
.dd-combo__label i.dd-combo__line { height: 4px; }
.dd-combo__plot { position: relative; min-width: 0; }
.dd-combo__plot svg { display: block; width: 100%; cursor: crosshair; }
.dd-combo__plot text { fill: var(--bm-text-muted); dominant-baseline: middle; font-size: 11px; }
.dd-combo__grid { stroke: var(--bm-divider); stroke-dasharray: 3 4; }
.dd-combo__cursor { stroke: var(--bm-text-muted); stroke-dasharray: 3 3; opacity: 0.65; }
.dd-combo__tooltip {
  position: absolute;
  z-index: 1;
  top: 4px;
  right: 4px;
  max-width: calc(100% - 8px);
  pointer-events: none;
  border: 1px solid var(--bm-divider);
  padding: var(--spacing-8) var(--spacing-12);
  border-radius: var(--bm-radius-md);
  background: var(--bm-elevated);
  box-shadow: var(--bm-shadow-lift);
  font-size: 0.8125rem;
}
.dd-combo__tooltip--left { inset-inline: 4px auto; }
.dd-combo__tooltip dl { margin-top: 4px; }
.dd-combo__tooltip dl > div { display: flex; justify-content: space-between; gap: var(--spacing-16); }
.dd-combo__readout { display: flex; align-items: flex-start; flex-wrap: wrap; gap: var(--spacing-8) var(--spacing-16); }
.dd-combo__readout select { width: auto; font-size: 0.8125rem; }
.dd-combo__readout dl { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 0.8125rem; }
.dd-combo__readout dl > div { display: flex; gap: 5px; }
.dd-combo__readout dd, .dd-combo__tooltip dd { font-weight: 650; }
.dd-combo__readout dt, .dd-combo__tooltip dt { color: var(--bm-text-muted); }
.dd-combo__message {
  position: absolute;
  top: 45%;
  inset-inline: 0;
  text-align: center;
  color: var(--bm-text-muted);
  pointer-events: none;
}
</style>
