<template>
  <div class="dd-donut">
    <div v-if="slices.length" class="dd-donut__ring">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r="46" fill="none" stroke="var(--bm-subtle)" stroke-width="12" />
        <circle
          v-for="slice in slices"
          :key="slice.index"
          cx="60" cy="60" r="46" pathLength="100" fill="none"
          :stroke="color(slice.index)" stroke-width="12"
          :stroke-dasharray="Math.max(0.5, slice.pct - gap) + ' ' + (100 - Math.max(0.5, slice.pct - gap))"
          :stroke-dashoffset="-slice.offset"
          stroke-linecap="round"
          transform="rotate(-90 60 60)"
        />
      </svg>
      <div v-if="leader" class="dd-donut__center" aria-hidden="true">
        <strong>{{ metric(leader.pct, '%') }}</strong>
        <span>{{ leader.label }}</span>
      </div>
    </div>
    <dl>
      <div v-for="(row, index) in rows" :key="row.label">
        <dt><i :style="{ background: color(index) }" aria-hidden="true"></i>{{ row.label }}</dt>
        <dd>{{ metric(row.pct, '%') }}<span v-if="showCount" class="dd-muted"> ({{ metric(row.count) }})</span></dd>
      </div>
    </dl>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { chartColors, hasNumber, metric } from './analytics';

const props = defineProps<{
  rows: Array<{ label: string; pct: number | null; count?: number | null }>;
  showCount?: boolean;
}>();

const color = (index: number) => chartColors[index % chartColors.length];
const slices = computed(() => {
  let offset = 0;
  return props.rows.flatMap((row, index) => {
    if (!hasNumber(row.pct) || row.pct <= 0 || offset >= 100) return [];
    const pct = Math.min(row.pct, 100 - offset);
    const slice = { index, pct, offset };
    offset += pct;
    return [slice];
  });
});
const gap = computed(() => slices.value.length > 1 ? 1.4 : 0);
const leader = computed(() => {
  const valid = props.rows.filter((row) => hasNumber(row.pct) && row.pct > 0);
  return valid.sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0))[0] ?? null;
});
</script>

<style scoped>
.dd-donut { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; }
.dd-donut__ring { position: relative; flex: none; width: 108px; height: 108px; }
.dd-donut__ring svg { display: block; width: 100%; height: 100%; }
.dd-donut__center {
  position: absolute;
  inset: 16px;
  display: grid;
  align-content: center;
  justify-items: center;
  text-align: center;
  pointer-events: none;
}
.dd-donut__center strong { font-size: 0.9375rem; font-weight: 700; line-height: 1.1; }
.dd-donut__center span {
  max-width: 72px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.6875rem;
  color: var(--bm-text-muted);
}
.dd-donut dl { min-width: 0; flex: 1 1 140px; font-size: 0.8125rem; }
.dd-donut dl > div {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  border-bottom: 1px solid var(--bm-divider);
  padding-block: 5px;
}
.dd-donut dl > div:last-child { border-bottom: 0; }
.dd-donut dt { display: flex; align-items: center; gap: 7px; overflow-wrap: anywhere; }
.dd-donut dt i { flex: 0 0 8px; height: 8px; border-radius: 50%; }
.dd-donut dd { font-weight: 650; white-space: nowrap; }
</style>
