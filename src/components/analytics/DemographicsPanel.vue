<template>
  <section id="evolution-demographics" class="dd-section" aria-labelledby="evolution-demographics-title" tabindex="-1">
    <div class="dd-head">
      <h2 id="evolution-demographics-title">Demographics</h2>
      <p v-if="data?.available && data.observedAt" class="dd-muted">Observed {{ data.observedAt.slice(0, 10) }}</p>
    </div>
    <p v-if="!data?.available" class="dd-card dd-empty">{{ data?.reason || 'Follower demographics are unavailable for this channel.' }}</p>
    <div v-else class="dd-grid">
      <article v-for="card in cards" :key="card.key" class="dd-card dd-demographic">
        <div class="dd-head">
          <h3>{{ card.label }}</h3>
          <BmButton v-if="card.rows.length" variant="secondary" size="sm" :aria-label="(isTable(card.key) ? 'View chart: ' : 'View table: ') + card.label" @click="toggle(card.key)">
            {{ isTable(card.key) ? 'View chart' : 'View table' }}
          </BmButton>
        </div>
        <p v-if="!card.rows.length" class="dd-empty">No data available.</p>
        <div v-else-if="isTable(card.key)" class="dd-demographic__scroll">
          <table class="bm-table dd-demographic__table">
            <thead>
              <tr>
                <th scope="col">{{ card.column }}</th>
                <th scope="col" class="dd-demographic__num">Followers</th>
                <th scope="col" class="dd-demographic__num">%</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in card.rows" :key="row.label">
                <th scope="row">{{ row.label }}</th>
                <td class="dd-demographic__num">{{ metric(row.value) }}</td>
                <td class="dd-demographic__num">{{ metric(row.pct, '%') }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <BreakdownDonut v-else-if="card.key === 'gender' || card.key === 'countries'" :rows="card.rows.slice(0, 6)" />
        <div v-else class="dd-demographic__scroll">
          <dl class="dd-demographic__bars">
            <div v-for="row in card.rows" :key="row.label">
              <dt :title="row.label">{{ row.label }}</dt>
              <span aria-hidden="true" class="dd-demographic__track">
                <i v-if="hasNumber(row.pct)" :style="{ width: Math.min(100, Math.max(0, row.pct)) + '%' }"></i>
              </span>
              <dd>{{ metric(row.pct, '%') }}</dd>
            </div>
          </dl>
        </div>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import type { AudienceDemographicBucket, EvolutionDemographicsSection } from '@/types/api';
import BreakdownDonut from './BreakdownDonut.vue';
import { hasNumber, metric } from './analytics';

const props = defineProps<{ data?: EvolutionDemographicsSection }>();
type Bucket = { label: string; value: number | null; pct: number | null };
type CardKey = 'gender' | 'age' | 'countries' | 'cities';

const ages = ['13-17', '18-24', '25-34', '35-44', '45-54', '55-64', '65+'];
const cards = computed<Array<{ key: CardKey; label: string; column: string; rows: Bucket[] }>>(() => {
  const ageRows = props.data?.age ?? [];
  const ageFor = (label: string) => ageRows.find((row) => row.label.trim().replace(/[–—]/g, '-') === label);
  return [
    { key: 'gender', label: 'Gender', column: 'Gender', rows: props.data?.gender ?? [] },
    { key: 'age', label: 'Age', column: 'Age range', rows: ageRows.length ? [
      ...ages.map((label) => {
        const row = ageFor(label);
        return { label, value: row?.value ?? null, pct: row?.pct ?? null };
      }),
      ...ageRows.filter((row) => !ages.some((label) => ageFor(label) === row))
    ] : [] },
    { key: 'countries', label: 'Followers by Country', column: 'Country', rows: ranked(props.data?.countries) },
    { key: 'cities', label: 'Followers by City', column: 'City', rows: ranked(props.data?.cities) }
  ];
});

function ranked(rows: AudienceDemographicBucket[] = []) {
  return [...rows].sort((a, b) => (hasNumber(b.pct) ? b.pct : -1) - (hasNumber(a.pct) ? a.pct : -1));
}

const tables = ref<CardKey[]>(['cities']);
const isTable = (key: CardKey) => tables.value.includes(key);
function toggle(key: CardKey) {
  tables.value = isTable(key) ? tables.value.filter((item) => item !== key) : [...tables.value, key];
}
</script>

<style scoped>
.dd-demographic { display: grid; gap: 10px; align-content: start; }
.dd-demographic__scroll { max-height: 215px; overflow-y: auto; padding-inline-end: 2px; }
.dd-demographic__table { width: 100%; table-layout: fixed; }
.dd-demographic__table :is(th, td) { padding: 5px 6px; overflow-wrap: anywhere; }
.dd-demographic__table :is(th, td):first-child { width: 52%; font-weight: 500; }
.dd-demographic__num { text-align: end !important; }
.dd-demographic__bars { display: grid; gap: 7px; font-size: 0.8125rem; }
.dd-demographic__bars > div {
  display: grid;
  grid-template-columns: minmax(58px, 1fr) minmax(60px, 2.2fr) 44px;
  align-items: center;
  gap: 8px;
}
.dd-demographic__bars dt {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--bm-text);
}
.dd-demographic__bars dd { text-align: end; font-weight: 600; }
.dd-demographic__track {
  border-radius: 99px;
  height: 7px;
  background: var(--bm-subtle);
  overflow: hidden;
}
.dd-demographic__track i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--dd-series-1, #3b82f6), var(--dd-series-6, #06b6d4));
}
</style>
