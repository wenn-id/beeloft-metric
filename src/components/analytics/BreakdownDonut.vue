<template>
  <div class="dd-donut">
    <svg v-if="slices.length" viewBox="0 0 120 120" aria-hidden="true">
      <circle cx="60" cy="60" r="46" fill="none" stroke="var(--bm-divider)" stroke-width="16" />
      <circle
        v-for="slice in slices"
        :key="slice.index"
        cx="60" cy="60" r="46" pathLength="100" fill="none"
        :stroke="color(slice.index)" stroke-width="16"
        :stroke-dasharray="slice.pct + ' ' + (100 - slice.pct)"
        :stroke-dashoffset="-slice.offset" transform="rotate(-90 60 60)"
      />
    </svg>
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
</script>

<style scoped>
.dd-donut { display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--spacing-16); }
.dd-donut svg { flex: none; width: min(124px, 100%); }
.dd-donut dl { min-width: 0; flex: 1 1 160px; }
.dd-donut dl > div { display: flex; justify-content: space-between; gap: 8px; border-bottom: 1px solid var(--bm-divider); padding-block: 4px; }
.dd-donut dt { display: flex; align-items: baseline; gap: 8px; overflow-wrap: anywhere; }
.dd-donut dt i { flex: 0 0 8px; height: 8px; border-radius: 50%; }
.dd-donut dd { font-weight: 600; white-space: nowrap; }
</style>
