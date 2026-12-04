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
        <table v-else-if="isTable(card.key)" class="bm-table dd-demographic__table">
          <thead><tr><th scope="col">{{ card.column }}</th><th scope="col">Followers</th><th scope="col">%</th></tr></thead>
          <tbody>
            <tr v-for="row in card.rows" :key="row.label">
              <th scope="row">{{ row.label }}</th>
              <td>{{ metric(row.value) }}</td>
              <td>{{ metric(row.pct, '%') }}</td>
            </tr>
          </tbody>
        </table>
        <BreakdownDonut v-else-if="card.key === 'gender' || card.key === 'countries'" :rows="card.rows" />
        <dl v-else class="dd-demographic__bars">
          <div v-for="row in card.rows" :key="row.label">
            <dt>{{ row.label }}</dt>
            <span aria-hidden="true" class="dd-demographic__track">
              <i v-if="hasNumber(row.pct)" :style="{ width: Math.min(100, Math.max(0, row.pct)) + '%' }"></i>
            </span>
            <dd>{{ metric(row.pct, '%') }}</dd>
          </div>
        </dl>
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
.dd-demographic { display: grid; gap: var(--spacing-12); align-content: start; }
.dd-demographic__table { width: 100%; table-layout: fixed; }
.dd-demographic__table :is(th, td) { padding: 6px; overflow-wrap: anywhere; }
.dd-demographic__table :is(th, td):first-child { width: 48%; }
.dd-demographic__bars { display: grid; gap: var(--spacing-8); }
.dd-demographic__bars > div {
  display: grid;
  grid-template-columns: minmax(55px, 1fr) minmax(40px, 2fr) auto;
  align-items: center;
  gap: var(--spacing-8);
}
.dd-demographic__bars dt { overflow-wrap: anywhere; }
.dd-demographic__track { border-radius: var(--bm-radius-pill); height: 8px; background: var(--bm-surface); }
.dd-demographic__track i { display: block; height: 100%; border-radius: inherit; background: var(--bm-chart-bar); }
</style>
