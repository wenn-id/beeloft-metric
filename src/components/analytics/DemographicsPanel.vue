<template>
  <section id="evolution-demographics" class="dd-section" aria-labelledby="evolution-demographics-title" tabindex="-1">
    <div class="dd-head">
      <h2 id="evolution-demographics-title">Audience Demographics</h2>
      <p v-if="data?.available && data.observedAt" class="dd-muted">Observed {{ data.observedAt.slice(0, 10) }}</p>
    </div>

    <div v-if="!data?.available" class="dd-card dd-empty-note" role="status">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" />
      </svg>
      <span>{{ data?.reason || 'Follower demographics are unavailable for this channel.' }}</span>
    </div>

    <template v-else>
      <!-- Top Audience Highlights -->
      <div v-if="highlights.length" class="dd-demo-highlights" aria-label="Top audience segments">
        <div v-for="item in highlights" :key="item.label" class="dd-card dd-demo-hl">
          <span class="dd-demo-hl__kicker">{{ item.label }}</span>
          <strong class="dd-demo-hl__val">{{ item.title }}</strong>
          <span class="dd-demo-hl__pct tabular-nums">{{ item.pct }}</span>
        </div>
      </div>

      <div class="dd-grid">
        <article v-for="card in cards" :key="card.key" class="dd-card dd-demographic">
          <div class="dd-head">
            <h3>{{ card.label }}</h3>
            <BmButton
              v-if="card.rows.length"
              variant="secondary"
              size="sm"
              :aria-label="(isTable(card.key) ? 'View chart: ' : 'View table: ') + card.label"
              @click="toggle(card.key)"
            >
              {{ isTable(card.key) ? 'View chart' : 'View table' }}
            </BmButton>
          </div>

          <p v-if="!card.rows.length" class="dd-empty">No data available for this breakdown.</p>

          <!-- Table view -->
          <div v-else-if="isTable(card.key)" :class="{ 'dd-demographic__scroll': card.key !== 'age' && card.key !== 'gender' }">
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
                  <th scope="row">{{ row.displayLabel }}</th>
                  <td class="dd-demographic__num">{{ metric(row.value) }}</td>
                  <td class="dd-demographic__num">{{ metric(row.pct, '%') }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- Gender chart: known split + Unknown coverage context -->
          <template v-else-if="card.key === 'gender'">
            <BreakdownDonut v-if="knownGenderRows.length" :rows="knownGenderRows" />
            <p v-else class="dd-empty">No known gender breakdown reported.</p>
            <div v-if="unknownGenderRow" class="dd-demo-coverage" role="note">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" />
              </svg>
              <span>
                <strong>{{ metric(unknownGenderRow.pct, '%') }} Unknown</strong>
                ({{ metric(unknownGenderRow.value) }} followers without gender reported by the platform)
              </span>
            </div>
          </template>

          <!-- Countries donut -->
          <BreakdownDonut v-else-if="card.key === 'countries'" :rows="card.rows.slice(0, 6).map((r) => ({ label: r.displayLabel, pct: r.pct, count: r.value }))" />

          <!-- Age (NO scrollbar!) & Cities bar lists -->
          <div v-else :class="{ 'dd-demographic__scroll': card.key === 'cities' }">
            <dl class="dd-demographic__bars">
              <div
                v-for="row in card.rows"
                :key="row.label"
                :class="{ 'dd-demographic__bar-top': card.key === 'age' && topAgeRow?.label === row.label }"
              >
                <dt :title="row.displayLabel">{{ row.displayLabel }}</dt>
                <span aria-hidden="true" class="dd-demographic__track">
                  <i v-if="hasNumber(row.pct)" :style="{ width: Math.min(100, Math.max(0, row.pct)) + '%' }"></i>
                </span>
                <dd>{{ metric(row.pct, '%') }}</dd>
              </div>
            </dl>
          </div>
        </article>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import type { AudienceDemographicBucket, EvolutionDemographicsSection } from '@/types/api';
import BreakdownDonut from './BreakdownDonut.vue';
import { hasNumber, metric } from './analytics';

const props = defineProps<{ data?: EvolutionDemographicsSection }>();
type Bucket = { label: string; displayLabel: string; value: number | null; pct: number | null };
type CardKey = 'gender' | 'age' | 'countries' | 'cities';

let regionNames: Intl.DisplayNames | null = null;
try {
  regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
} catch {
  regionNames = null;
}

function formatCountry(codeOrName: string): string {
  const trimmed = (codeOrName || '').trim();
  if (/^[A-Za-z]{2}$/.test(trimmed) && regionNames) {
    try {
      return regionNames.of(trimmed.toUpperCase()) || trimmed.toUpperCase();
    } catch {
      return trimmed.toUpperCase();
    }
  }
  return trimmed || 'Unknown';
}

function ranked(rows: AudienceDemographicBucket[] = [], isCountry = false): Bucket[] {
  return [...rows]
    .sort((a, b) => (hasNumber(b.pct) ? b.pct : -1) - (hasNumber(a.pct) ? a.pct : -1))
    .map((row) => ({
      label: row.label,
      displayLabel: isCountry ? formatCountry(row.label) : row.label,
      value: row.value ?? null,
      pct: row.pct ?? null
    }));
}

const ages = ['13-17', '18-24', '25-34', '35-44', '45-54', '55-64', '65+'];

const genderRows = computed<Bucket[]>(() =>
  (props.data?.gender ?? []).map((row) => ({
    label: row.label,
    displayLabel: row.label,
    value: row.value ?? null,
    pct: row.pct ?? null
  }))
);

const unknownGenderRow = computed(() =>
  genderRows.value.find((row) => /unknown|^u$/i.test(row.label.trim())) ?? null
);

const knownGenderRows = computed(() =>
  genderRows.value
    .filter((row) => !/unknown|^u$/i.test(row.label.trim()))
    .map((row) => ({ label: row.displayLabel, pct: row.pct, count: row.value }))
);

const ageBuckets = computed<Bucket[]>(() => {
  const ageRows = props.data?.age ?? [];
  if (!ageRows.length) return [];
  const ageFor = (label: string) => ageRows.find((row) => row.label.trim().replace(/[–—]/g, '-') === label);
  return [
    ...ages.map((label) => {
      const row = ageFor(label);
      return { label, displayLabel: label, value: row?.value ?? null, pct: row?.pct ?? null };
    }),
    ...ageRows
      .filter((row) => !ages.some((label) => ageFor(label) === row))
      .map((row) => ({ label: row.label, displayLabel: row.label, value: row.value ?? null, pct: row.pct ?? null }))
  ];
});

const countryBuckets = computed(() => ranked(props.data?.countries, true));
const cityBuckets = computed(() => ranked(props.data?.cities, false));

const topAgeRow = computed(() =>
  ageBuckets.value
    .filter((row) => hasNumber(row.pct) && row.pct > 0)
    .sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0))[0] ?? null
);

const topCountryRow = computed(() => countryBuckets.value.find((row) => hasNumber(row.pct) && row.pct > 0) ?? null);
const topCityRow = computed(() => cityBuckets.value.find((row) => hasNumber(row.pct) && row.pct > 0) ?? null);

const highlights = computed(() => {
  const out: Array<{ label: string; title: string; pct: string }> = [];
  if (topAgeRow.value) {
    out.push({
      label: 'Top age group',
      title: `${topAgeRow.value.displayLabel} years`,
      pct: metric(topAgeRow.value.pct, '%')
    });
  }
  if (topCountryRow.value) {
    out.push({
      label: 'Top country',
      title: topCountryRow.value.displayLabel,
      pct: metric(topCountryRow.value.pct, '%')
    });
  }
  if (topCityRow.value) {
    out.push({
      label: 'Top city',
      title: topCityRow.value.displayLabel,
      pct: metric(topCityRow.value.pct, '%')
    });
  }
  return out;
});

const cards = computed<Array<{ key: CardKey; label: string; column: string; rows: Bucket[] }>>(() => [
  { key: 'age', label: 'Age', column: 'Age range', rows: ageBuckets.value },
  { key: 'gender', label: 'Gender', column: 'Gender', rows: genderRows.value },
  { key: 'countries', label: 'Followers by Country', column: 'Country', rows: countryBuckets.value },
  { key: 'cities', label: 'Followers by City', column: 'City', rows: cityBuckets.value }
]);

const tables = ref<CardKey[]>(['cities']);
const isTable = (key: CardKey) => tables.value.includes(key);
function toggle(key: CardKey) {
  tables.value = isTable(key) ? tables.value.filter((item) => item !== key) : [...tables.value, key];
}
</script>

<style scoped>
.dd-empty-note {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--bs-muted, var(--bm-text-muted));
  font-size: 0.875rem;
}

.dd-demo-highlights {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
}

.dd-demo-hl {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 10px;
  padding: 12px 15px !important;
  background: linear-gradient(138deg, var(--bs-accent-soft, var(--bm-accent-soft)), var(--bs-surface, var(--bm-elevated)) 92%) !important;
  border-color: color-mix(in srgb, var(--bs-line, var(--bm-divider)), var(--bs-accent, var(--bm-accent)) 18%) !important;
}

.dd-demo-hl__kicker {
  flex: 1 0 100%;
  font-size: 0.72rem;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--bs-muted, var(--bm-text-muted));
}

.dd-demo-hl__val {
  font-size: 1rem;
  font-weight: 720;
  color: var(--bs-ink, var(--bm-text));
}

.dd-demo-hl__pct {
  font-size: 0.9375rem;
  font-weight: 750;
  color: var(--bs-accent-strong, var(--bm-accent));
}

.dd-demographic { display: grid; gap: 12px; align-content: start; }
.dd-demographic__scroll { max-height: 224px; overflow-y: auto; padding-inline-end: 2px; }
.dd-demographic__table { width: 100%; table-layout: fixed; }
.dd-demographic__table :is(th, td) { padding: 6px; overflow-wrap: anywhere; }
.dd-demographic__table :is(th, td):first-child { width: 54%; font-weight: 500; }
.dd-demographic__num { text-align: end !important; }

.dd-demographic__bars { display: grid; gap: 8px; font-size: 0.8125rem; }
.dd-demographic__bars > div {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr) 52px;
  align-items: center;
  gap: 10px;
}
.dd-demographic__bars dt {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--bs-body, var(--bm-text));
  font-weight: 550;
}
.dd-demographic__bars dd { text-align: end; font-weight: 650; color: var(--bs-ink, var(--bm-text)); }
.dd-demographic__track {
  border-radius: 99px;
  height: 8px;
  background: var(--bs-bg, var(--bm-subtle));
  overflow: hidden;
}
.dd-demographic__track i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: color-mix(in srgb, var(--dd-series-1, #3759e8) 72%, var(--dd-series-6, #06b6d4));
}
.dd-demographic__bar-top dt,
.dd-demographic__bar-top dd {
  color: var(--bs-accent-strong, var(--bm-accent));
  font-weight: 750;
}
.dd-demographic__bar-top .dd-demographic__track i {
  background: linear-gradient(90deg, var(--dd-series-1, #3759e8), var(--dd-series-5, #8b5cf6));
}

.dd-demo-coverage {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 11px;
  border-radius: 9px;
  border: 1px solid var(--bs-warn-line, var(--bm-divider));
  background: var(--bs-warn-bg, var(--bm-subtle));
  color: var(--bs-warn, var(--bm-text-muted));
  font-size: 0.75rem;
  line-height: 1.4;
}
.dd-demo-coverage svg {
  flex: none;
  margin-top: 1px;
}
</style>
