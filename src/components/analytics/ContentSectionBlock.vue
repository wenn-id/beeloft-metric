<template>
  <section :id="'evolution-' + kind" class="dd-section" :aria-labelledby="'evolution-' + kind + '-title'" tabindex="-1">
    <h2 :id="'evolution-' + kind + '-title'">{{ group?.label || labels[kind] }}</h2>
    <template v-if="group">
      <article class="dd-card dd-content__card">
        <h3>Summary</h3>
        <InteractiveComboChart :label="labels[kind] + ' summary'" :metrics="summaryMetrics" :days="summaryDays" />
      </article>
      <article class="dd-card dd-content__card">
        <h3>Interactions breakdown</h3>
        <InteractiveComboChart :label="labels[kind] + ' interactions'" :metrics="interactionMetrics" :days="interactionDays" />
        <dl class="dd-strip" aria-label="Interaction cadence">
          <div v-for="item in cadence" :key="item.label"><dt>{{ item.label }}</dt><dd>{{ metric(item.value) }}</dd></div>
        </dl>
      </article>
      <article class="dd-card dd-content__card">
        <h3>Types</h3>
        <BreakdownDonut v-if="types.length" :rows="types" show-count />
        <p v-else class="dd-empty">No content types recorded for this period.</p>
      </article>
      <article class="dd-card dd-content__card">
        <div class="dd-head">
          <h3>Published {{ labels[kind].toLowerCase() }}</h3>
          <p class="dd-muted">Publication dates{{ timeZone ? ' in ' + timeZone : '' }} · Lifetime metrics</p>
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
              <div>
                <strong>{{ row.title || 'Untitled' }}</strong>
                <a v-if="httpUrl(row.permalink)" :href="httpUrl(row.permalink)" target="_blank" rel="noopener noreferrer">Open original</a>
              </div>
            </div>
          </template>
        </AnalyticsDataTable>
      </article>
    </template>
    <p v-else class="dd-card dd-empty">Metrics for this content type are unavailable.</p>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { EvolutionContentGroup, EvolutionPostRow } from '@/types/api';
import AnalyticsDataTable from './AnalyticsDataTable.vue';
import BreakdownDonut from './BreakdownDonut.vue';
import ContentThumbnail from './ContentThumbnail.vue';
import InteractiveComboChart from './InteractiveComboChart.vue';
import { hasNumber, httpUrl, metric, publicationLabel, type ChartMetric, type TableColumn, type TableValue } from './analytics';

const props = defineProps<{ kind: EvolutionContentGroup['kind']; group?: EvolutionContentGroup | null; timeZone?: string }>();
const labels = { posts: 'Posts', reels: 'Reels', stories: 'Stories', collabs: 'Collabs' };
const summaryMetrics = computed<ChartMetric[]>(() => {
  const summary = props.group?.summary;
  return [
    { key: 'engagementRate', label: 'Engagement', value: summary?.engagementRate, unit: '%', axis: 'right' },
    { key: 'interactions', label: 'Interactions', value: summary?.interactions },
    { key: 'avgReach', label: 'Avg. reach per item', value: summary?.avgReachPerItem },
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
  { key: 'title', label: 'Content', value: row => row.title || 'Untitled' },
  { key: 'published', label: 'Published', value: published },
  { key: 'reach', label: 'Reach', value: row => row.reach },
  { key: 'views', label: 'Views', value: row => row.impressionsUnit === 'views' ? row.impressions : null },
  { key: 'impressions', label: 'Impressions', value: row => row.impressionsUnit === 'impressions' ? row.impressions : null },
  { key: 'interactions', label: 'Interactions', value: row => row.interactions },
  { key: 'likes', label: 'Likes', value: row => row.likes },
  { key: 'comments', label: 'Comments', value: row => row.comments },
  { key: 'saved', label: 'Saved', value: row => row.saved },
  { key: 'shares', label: 'Shares', value: row => row.shares },
  { key: 'engagementRate', label: 'Engagement %', value: row => row.engagementRate, display: withUnit('%') },
  { key: 'duration', label: 'Duration (s)', value: row => row.durationSec, display: withUnit(' s') },
  { key: 'avgWatchTime', label: 'Avg Watch Time (s)', value: row => row.avgWatchTimeSec, display: withUnit(' s') },
  { key: 'totalWatchTime', label: 'Total Watch Time (s)', value: row => row.totalWatchTimeSec, display: withUnit(' s') },
  { key: 'retention', label: 'Retention %', value: row => row.retentionPct, display: withUnit('%') },
  { key: 'tapsBack', label: 'Taps Back', value: row => row.tapsBack },
  { key: 'tapsForward', label: 'Taps Forward', value: row => row.tapsForward },
  { key: 'exits', label: 'Exits', value: row => row.exits },
  { key: 'collaborator', label: 'Collaborator', value: row => row.collaboratorHandle || null }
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
.dd-content__card { display: grid; gap: var(--spacing-12); }
.dd-content__item { display: flex; align-items: flex-start; gap: var(--spacing-8); min-width: 145px; max-width: 300px; }
.dd-content__item > div { min-width: 0; }
.dd-content__item strong { display: block; overflow-wrap: anywhere; white-space: pre-line; }
.dd-content__item a { color: var(--bm-accent); font-size: 0.8125rem; }
</style>
