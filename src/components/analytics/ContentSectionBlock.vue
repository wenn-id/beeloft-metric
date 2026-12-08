<template>
  <section :id="'evolution-' + kind" class="dd-section" :aria-labelledby="'evolution-' + kind + '-title'" tabindex="-1">
    <div class="dd-head">
      <h2 :id="'evolution-' + kind + '-title'">{{ group?.label || labels[kind] }}</h2>
      <p v-if="group" class="dd-muted">Publication dates{{ timeZone ? ' in ' + timeZone : '' }} · Lifetime metrics</p>
    </div>

    <div v-if="group && kind === 'stories'" class="dd-card dd-content__empty-charts" role="note">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" />
      </svg>
      <span>
        <template v-if="archivedSinceLabel">
          Stories archived since <strong>{{ archivedSinceLabel }}</strong>. Meta API only returns active stories (&lt;24h), so expired stories before that date cannot be backfilled.
        </template>
        <template v-else>
          Meta API only returns active stories (&lt;24h). New stories are archived automatically during each sync from now on.
        </template>
      </span>
    </div>

    <template v-if="group">
      <!-- 1. Compact KPI Summary Strip right at top -->
      <dl class="dd-content__kpis" :aria-label="labels[kind] + ' summary metrics'">
        <div v-for="tile in summaryTiles" :key="tile.label" class="dd-card dd-content__kpi">
          <dt>{{ tile.label }}</dt>
          <dd class="tabular-nums">{{ tile.value }}</dd>
        </div>
      </dl>

      <!-- 2. Publication Table IMMEDIATELY visible after KPIs -->
      <article class="dd-card dd-content__card">
        <div class="dd-head">
          <h3>Published {{ labels[kind].toLowerCase() }}</h3>
          <span class="dd-muted tabular-nums">{{ items.length }} {{ items.length === 1 ? 'item' : 'items' }}</span>
        </div>
        <AnalyticsDataTable
          :rows="items"
          :columns="columns"
          :primary-csv="primaryCsv"
          :initial-columns="initialColumns"
          :row-key="row => row.id"
          :searchable="row => [row.title, row.format, row.collaboratorHandle, published(row)].join(' ')"
          :label="'Published ' + labels[kind].toLowerCase()"
          search-label="Search published content"
          :empty-text="'No ' + labels[kind].toLowerCase() + ' are available for this period.'"
          :filename="'beeloftmetric-' + kind + '.csv'"
          default-sort="published"
        >
          <template #primary="{ row }">
            <div class="dd-content__item">
              <ContentThumbnail :src="row.thumbnailUrl" />
              <div class="dd-content__meta">
                <span class="dd-content__caption" :title="row.title || 'Untitled'">
                  {{ compactCaption(row.title) }}
                </span>
                <div class="dd-content__sub">
                  <span v-if="row.format" class="dd-content__format">{{ row.format }}</span>
                  <a
                    v-if="httpUrl(row.permalink)"
                    class="dd-content__ext"
                    :href="httpUrl(row.permalink)"
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Open original post"
                    title="Open original"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                      <polyline points="15 3 21 3 21 9" />
                      <line x1="10" y1="14" x2="21" y2="3" />
                    </svg>
                    <span>Open</span>
                  </a>
                </div>
              </div>
            </div>
          </template>

          <template #cell-published="{ row }">
            <div class="dd-content__date">
              <span>{{ publicationParts(published(row)).date }}</span>
              <small v-if="publicationParts(published(row)).time">{{ publicationParts(published(row)).time }}</small>
            </div>
          </template>
        </AnalyticsDataTable>
      </article>

      <!-- 3. Charts & Breakdown: concise note when empty, or expandable on demand -->
      <div v-if="!hasPerformanceData" class="dd-card dd-content__empty-charts" role="status">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" />
        </svg>
        <span>
          <template v-if="items.length > 0">
            {{ items.length }} {{ labels[kind].toLowerCase() }} recorded for this period, but performance metrics (reach, views, interactions) have not been returned yet.
          </template>
          <template v-else>
            No {{ labels[kind].toLowerCase() }} activity or performance measurements recorded for this period.
          </template>
        </span>
      </div>

      <details v-else class="dd-content__analytics">
        <summary class="dd-card dd-content__toggle">
          <div>
            <strong>Charts &amp; interaction breakdown</strong>
            <span class="dd-muted">Daily performance trend, likes/comments/saves/shares, cadence, and format mix</span>
          </div>
          <span class="dd-content__toggle-pill">Open charts</span>
        </summary>

        <div class="dd-content__charts-body">
          <article class="dd-card dd-content__card">
            <h3>Performance trend</h3>
            <InteractiveComboChart :label="labels[kind] + ' summary'" :metrics="summaryMetrics" :days="summaryDays" compact-height />
          </article>

          <div class="dd-split">
            <article class="dd-card dd-content__card">
              <h3>Interactions breakdown</h3>
              <InteractiveComboChart
                v-if="hasInteractionSeries"
                :label="labels[kind] + ' interactions'"
                :metrics="interactionMetrics"
                :days="interactionDays"
                compact-height
              />
              <p v-else class="dd-empty">No daily interaction breakdown recorded for this period.</p>
              <dl class="dd-strip" aria-label="Interaction cadence">
                <div v-for="item in cadence" :key="item.label"><dt>{{ item.label }}</dt><dd>{{ metric(item.value) }}</dd></div>
              </dl>
            </article>

            <article class="dd-card dd-content__card">
              <h3>Format types</h3>
              <BreakdownDonut v-if="types.length" :rows="types" show-count />
              <p v-else class="dd-empty">No content types recorded for this period.</p>
            </article>
          </div>
        </div>
      </details>
    </template>

    <div v-else class="dd-card dd-content__empty-charts" role="status">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" />
      </svg>
      <span>Metrics for {{ labels[kind].toLowerCase() }} are unavailable for this channel.</span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { EvolutionContentGroup, EvolutionPostRow } from '@/types/api';
import AnalyticsDataTable from './AnalyticsDataTable.vue';
import BreakdownDonut from './BreakdownDonut.vue';
import ContentThumbnail from './ContentThumbnail.vue';
import InteractiveComboChart from './InteractiveComboChart.vue';
import {
  compactCaption,
  hasNumber,
  httpUrl,
  metric,
  publicationLabel,
  publicationParts,
  type ChartMetric,
  type TableColumn,
  type TableValue
} from './analytics';

const props = defineProps<{ kind: EvolutionContentGroup['kind']; group?: EvolutionContentGroup | null; timeZone?: string }>();
const labels = { posts: 'Posts', reels: 'Reels', stories: 'Stories', collabs: 'Collabs' };

const archivedSinceLabel = computed(() => {
  const raw = props.group?.archivedSince;
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return '';
  const dt = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return raw;
  return dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  });
});

const summaryTiles = computed(() => {
  const s = props.group?.summary;
  return [
    { label: labels[props.kind], value: metric(s?.count) },
    { label: 'Views', value: metric(s?.views) },
    { label: 'Avg. reach/item', value: metric(s?.avgReachPerItem) },
    { label: 'Interactions', value: metric(s?.interactions) },
    { label: 'Engagement', value: metric(s?.engagementRate, '%') }
  ];
});

const summaryMetrics = computed<ChartMetric[]>(() => {
  const summary = props.group?.summary;
  return [
    { key: 'engagementRate', label: 'Engagement', value: summary?.engagementRate, unit: '%', axis: 'right' },
    { key: 'interactions', label: 'Interactions', value: summary?.interactions },
    { key: 'avgReach', label: 'Avg. reach/item', value: summary?.avgReachPerItem },
    { key: 'views', label: 'Views', value: summary?.views },
    { key: 'count', label: 'Count', value: summary?.count, kind: 'bar' }
  ];
});

const interactionLabels = {
  likes: 'Likes', comments: 'Comments', saved: 'Saved', shares: 'Shares',
  reposts: 'Reposts', clicks: 'Clicks', replies: 'Replies'
};
type Interaction = keyof typeof interactionLabels;
const interactionMetrics = computed<ChartMetric[]>(() =>
  (Object.keys(interactionLabels) as Interaction[]).map((key) => ({
    key, label: interactionLabels[key], value: props.group?.interactions?.[key],
    kind: key === 'likes' ? 'bar' : 'line'
  }))
);

const days = computed(() => props.group?.dailySeries ?? []);
const items = computed(() => props.group?.items ?? []);

const hasPerformanceData = computed(() => {
  const s = props.group?.summary;
  if (hasNumber(s?.views) || hasNumber(s?.avgReachPerItem) || hasNumber(s?.interactions) || hasNumber(s?.engagementRate)) {
    return true;
  }
  return days.value.some((d) =>
    hasNumber(d.views) || hasNumber(d.avgReach) || hasNumber(d.interactions) || hasNumber(d.engagementRate)
  );
});

const publicationById = computed(() => new Map(items.value.map((row) => [
  row.id, publicationLabel(row.publishedAt, row.publishedTime, props.timeZone)
])));
const summaryDays = computed(() => days.value.map(({ date, ...values }) => ({ date, values })));
const itemsByDay = computed(() => {
  const grouped = new Map<string, EvolutionPostRow[]>();
  for (const item of items.value) {
    const day = published(item).slice(0, 10);
    const dayItems = grouped.get(day) ?? [];
    dayItems.push(item);
    grouped.set(day, dayItems);
  }
  return grouped;
});

function dailyItemTotal(date: string, count: number, key: 'reposts' | 'replies'): number | null {
  const values = itemsByDay.value.get(date)?.map((item) => item[key]);
  if (!values?.length || values.length !== count || !values.every(hasNumber)) return null;
  return values.reduce((sum, value) => sum + value, 0);
}

const interactionDays = computed(() => days.value.map(({ date, ...values }) => ({
  date, values: { ...values, reposts: dailyItemTotal(date, values.count, 'reposts'), replies: dailyItemTotal(date, values.count, 'replies') }
})));

const hasInteractionSeries = computed(() =>
  interactionDays.value.some((day) =>
    (Object.keys(interactionLabels) as Interaction[]).some((key) => hasNumber(day.values[key]))
  )
);

const cadence = computed(() => {
  const data = props.group?.cadence;
  return [
    { label: 'Daily likes', value: data?.dailyLikes },
    { label: props.kind === 'posts' ? 'Likes/post' : 'Likes/item', value: data?.likesPerItem },
    { label: 'Daily comments', value: data?.dailyComments },
    { label: props.kind === 'posts' ? 'Comments/post' : 'Comments/item', value: data?.commentsPerItem },
    { label: 'Daily items', value: data?.dailyItems }
  ];
});

const types = computed(() => {
  const actual = props.group?.typeBreakdown ?? [];
  if (!actual.length) return [];
  const expected = ['Carousel', 'Image', 'Video', 'Album'];
  return [
    ...expected.map((label) => {
      const row = actual.find((type) => type.label.toLowerCase() === label.toLowerCase());
      return { label, count: row?.count ?? null, pct: row?.pct ?? null };
    }),
    ...actual.filter((row) => !expected.some((label) => row.label.toLowerCase() === label.toLowerCase()))
  ];
});

function published(row: EvolutionPostRow) {
  return publicationById.value.get(row.id) ?? '-';
}

const withUnit = (unit: string) => (value: TableValue) => metric(hasNumber(value) ? value : null, unit);
const columns: TableColumn<EvolutionPostRow>[] = [
  { key: 'title', label: 'Content', value: row => row.title || 'Untitled', align: 'left' },
  { key: 'published', label: 'Date', value: published, align: 'left' },
  { key: 'reach', label: 'Reach', value: row => row.reach, align: 'right' },
  { key: 'views', label: 'Views', value: row => row.impressionsUnit === 'views' ? row.impressions : null, align: 'right' },
  { key: 'impressions', label: 'Impressions', value: row => row.impressionsUnit === 'impressions' ? row.impressions : null, align: 'right' },
  { key: 'interactions', label: 'Interactions', value: row => row.interactions, align: 'right' },
  { key: 'likes', label: 'Likes', value: row => row.likes, align: 'right' },
  { key: 'comments', label: 'Comments', value: row => row.comments, align: 'right' },
  { key: 'saved', label: 'Saved', value: row => row.saved, align: 'right' },
  { key: 'shares', label: 'Shares', value: row => row.shares, align: 'right' },
  { key: 'engagementRate', label: 'Engagement', value: row => row.engagementRate, display: withUnit('%'), align: 'right' },
  { key: 'duration', label: 'Duration', value: row => row.durationSec, display: withUnit(' s'), align: 'right' },
  { key: 'avgWatchTime', label: 'Avg Watch', value: row => row.avgWatchTimeSec, display: withUnit(' s'), align: 'right' },
  { key: 'totalWatchTime', label: 'Total Watch', value: row => row.totalWatchTimeSec, display: withUnit(' s'), align: 'right' },
  { key: 'retention', label: 'Retention', value: row => row.retentionPct, display: withUnit('%'), align: 'right' },
  { key: 'tapsBack', label: 'Taps Back', value: row => row.tapsBack, align: 'right' },
  { key: 'tapsForward', label: 'Taps Forward', value: row => row.tapsForward, align: 'right' },
  { key: 'exits', label: 'Exits', value: row => row.exits, align: 'right' },
  { key: 'collaborator', label: 'Collaborator', value: row => row.collaboratorHandle || null, align: 'left' }
];
const primaryCsv: TableColumn<EvolutionPostRow>[] = [
  columns[0],
  { key: 'permalink', label: 'Permalink', value: row => httpUrl(row.permalink) }
];

const initialColumns = computed(() => ({
  posts: ['published', 'reach', 'views', 'interactions', 'engagementRate'],
  reels: ['published', 'reach', 'views', 'interactions', 'avgWatchTime', 'retention'],
  stories: ['published', 'reach', 'views', 'tapsBack', 'tapsForward', 'exits'],
  collabs: ['published', 'reach', 'views', 'interactions', 'collaborator']
}[props.kind]));
</script>

<style scoped>
.dd-content__kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
  gap: 10px;
}

.dd-content__kpi {
  display: grid;
  gap: 3px;
  padding: 11px 14px !important;
}

.dd-content__kpi dt {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--bs-muted, var(--bm-text-muted));
}

.dd-content__kpi dd {
  font-size: 1.25rem;
  font-weight: 730;
  letter-spacing: -0.03em;
  color: var(--bs-ink, var(--bm-text));
}

.dd-content__card { display: grid; gap: 10px; }

.dd-content__empty-charts {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 0.8125rem;
  color: var(--bs-muted, var(--bm-text-muted));
}
.dd-content__empty-charts svg { flex: none; }

.dd-content__analytics { display: grid; gap: 12px; }
.dd-content__toggle {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px 14px;
  cursor: pointer;
  list-style: none;
}
.dd-content__toggle::-webkit-details-marker { display: none; }
.dd-content__toggle > div { display: grid; gap: 2px; }
.dd-content__toggle strong { font-size: 0.9rem; color: var(--bs-ink, var(--bm-text)); }
.dd-content__toggle-pill {
  padding: 5px 11px;
  border-radius: 8px;
  background: var(--bs-accent-soft, var(--bm-accent-soft));
  color: var(--bs-accent-strong, var(--bm-accent));
  font-size: 0.75rem;
  font-weight: 680;
}
.dd-content__analytics[open] .dd-content__toggle-pill {
  opacity: 0.75;
}
.dd-content__charts-body {
  display: grid;
  gap: 12px;
}

.dd-content__item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 210px;
  max-width: 320px;
}
.dd-content__meta { min-width: 0; flex: 1; display: grid; gap: 3px; }
.dd-content__caption {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 0.8125rem;
  font-weight: 560;
  line-height: 1.3;
  color: var(--bs-ink, var(--bm-text));
  word-break: break-word;
}
.dd-content__sub {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 0.7rem;
}
.dd-content__format {
  padding: 1px 6px;
  border-radius: 99px;
  background: var(--bs-bg, var(--bm-subtle));
  border: 1px solid var(--bs-line, var(--bm-divider));
  color: var(--bs-muted, var(--bm-text-muted));
  font-weight: 600;
  text-transform: capitalize;
}
.dd-content__ext {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--bs-accent, var(--bm-accent));
  text-decoration: none;
  font-weight: 600;
}
.dd-content__ext:hover { text-decoration: underline; }

.dd-content__date {
  display: grid;
  line-height: 1.25;
}
.dd-content__date span { font-size: 0.8125rem; font-weight: 560; color: var(--bs-ink, var(--bm-text)); }
.dd-content__date small { font-size: 0.72rem; color: var(--bs-muted, var(--bm-text-muted)); }
</style>
