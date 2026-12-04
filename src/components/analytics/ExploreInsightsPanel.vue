<template>
  <section class="dd-section" aria-labelledby="evolution-insights-title">
    <div class="dd-head">
      <h2 id="evolution-insights-title">Explore Insights</h2>
      <p v-if="data" class="dd-muted">Sample size {{ metric(data.sampleSize) }} · Median {{ data.scoreUnit || 'score' }} {{ metric(data.medianScore) }}</p>
    </div>
    <p v-if="!data" class="dd-card dd-empty">Insights are unavailable for this period.</p>
    <template v-else>
      <ul v-if="data.takeaways?.length" class="dd-card dd-insights__takeaways" aria-label="Key takeaways">
        <li v-for="(takeaway, index) in data.takeaways" :key="index">{{ takeaway }}</li>
      </ul>

      <article class="dd-card dd-insights__card">
        <div class="dd-head">
          <h3>Best Time to Post Heatmap</h3>
          <p v-if="timeZone" class="dd-muted">{{ timeZone }}</p>
        </div>
        <p v-if="data.bestSlot" class="dd-insights__best">
          <strong>{{ data.bestSlot.dayLabel }} {{ data.bestSlot.hourRange }}</strong>
          <span>Avg. {{ data.scoreUnit }} {{ metric(data.bestSlot.avgScore) }} · {{ metric(data.bestSlot.count) }} items</span>
        </p>
        <p v-else class="dd-muted">Best time unavailable for this period.</p>
        <table class="dd-insights__heatmap" aria-label="Average performance by day and four-hour block">
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th v-for="hour in hours" :key="hour" scope="col" :title="hourRange(hour)">{{ pad(hour) }}h</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="day in grid" :key="day.label">
              <th scope="row">{{ day.label }}</th>
              <td
                v-for="cell in day.cells"
                :key="cell.hour"
                :class="{ 'dd-insights__heatmap-best': cell.best }"
                :style="{ '--heat': cell.intensity + '%' }"
                :title="cell.description"
              >
                <span aria-hidden="true">{{ compactMetric(cell.score) }}</span>
                <span class="sr-only">{{ cell.description }}</span>
              </td>
            </tr>
          </tbody>
        </table>
        <p class="dd-muted">Average {{ data.scoreUnit || 'score' }} per item. Darker cells indicate higher averages.</p>
      </article>

      <div class="dd-grid">
        <article class="dd-card dd-insights__card">
          <h3>Format Winners</h3>
          <p class="dd-muted">Lift compared with the channel median {{ data.scoreUnit }}.</p>
          <ul v-if="data.formatWinners?.length" class="dd-insights__ranking">
            <li v-for="item in data.formatWinners" :key="item.format">
              <div>
                <strong>{{ item.format }}</strong>
                <p class="dd-muted">
                  {{ metric(item.count) }} items · Avg. {{ data.scoreUnit }} {{ metric(item.avgScore) }} · Avg. ER {{ metric(item.avgEngagementRate, '%') }}
                </p>
              </div>
              <span class="dd-delta" :data-sign="sign(item.liftPct)">{{ signedPercent(item.liftPct) }}</span>
            </li>
          </ul>
          <p v-else class="dd-empty">No format comparisons available.</p>
        </article>

        <article class="dd-card dd-insights__card">
          <h3>Duration Sweet Spot</h3>
          <p v-if="!data.durationSweetSpot?.length" class="dd-empty">No video duration measurements available.</p>
          <table v-else class="bm-table dd-insights__duration">
            <thead>
              <tr>
                <th scope="col">Duration</th>
                <th scope="col">Avg. views</th>
                <th v-if="data.scoreUnit !== 'views'" scope="col">Avg. {{ data.scoreUnit }}</th>
                <th scope="col">Retention</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in duration" :key="item.bucket">
                <th scope="row">
                  {{ item.bucket }}
                  <span class="dd-muted">{{ metric(item.count) }} items</span>
                </th>
                <td>
                  {{ metric(data.scoreUnit === 'views' ? item.avgScore : null) }}
                  <span v-if="data.scoreUnit === 'views' && hasNumber(item.avgScore)" class="dd-insights__duration-bar" aria-hidden="true" :style="{ width: durationScoreWidth(item.avgScore) }"></span>
                </td>
                <td v-if="data.scoreUnit !== 'views'">
                  {{ metric(item.avgScore) }}
                  <span v-if="hasNumber(item.avgScore)" class="dd-insights__duration-bar" aria-hidden="true" :style="{ width: durationScoreWidth(item.avgScore) }"></span>
                </td>
                <td>
                  {{ metric(item.avgRetentionPct, '%') }}
                  <span v-if="hasNumber(item.avgRetentionPct)" class="dd-insights__duration-bar dd-insights__retention-bar" aria-hidden="true" :style="{ width: Math.max(0, Math.min(100, item.avgRetentionPct)) + '%' }"></span>
                </td>
              </tr>
            </tbody>
          </table>
        </article>

        <article class="dd-card dd-insights__card">
          <h3>Top Hashtag Lift</h3>
          <p class="dd-muted">Lift compared with the channel median {{ data.scoreUnit }}.</p>
          <ul v-if="data.hashtagLift?.length" class="dd-insights__ranking">
            <li v-for="item in data.hashtagLift" :key="item.hashtag">
              <div>
                <strong>{{ item.hashtag }}</strong>
                <p class="dd-muted">{{ metric(item.postsCount) }} posts · Avg. {{ data.scoreUnit }} {{ metric(item.avgScore) }}</p>
              </div>
              <span class="dd-delta" :data-sign="sign(item.liftPct)">{{ signedPercent(item.liftPct) }}</span>
            </li>
          </ul>
          <p v-else class="dd-empty">No hashtag lift measurements available.</p>
        </article>

        <article class="dd-card dd-insights__card">
          <h3>Outliers</h3>
          <div v-for="group in outliers" :key="group.title">
            <h4>{{ group.title }}</h4>
            <p v-if="!group.items.length" class="dd-empty">No outliers in this group.</p>
            <ul v-else class="dd-insights__outliers">
              <li v-for="item in group.items" :key="item.id">
                <ContentThumbnail :src="item.thumbnailUrl" />
                <div>
                  <a v-if="httpUrl(item.permalink)" :href="httpUrl(item.permalink)" target="_blank" rel="noopener noreferrer">{{ item.title || 'Untitled' }}</a>
                  <strong v-else>{{ item.title || 'Untitled' }}</strong>
                  <p class="dd-muted">{{ publicationLabel(item.publishedAt, null, timeZone) }} · {{ item.format }}</p>
                  <p>{{ item.reason }}</p>
                  <p class="dd-muted">{{ item.metricLabel }} {{ metric(item.value) }} · Median {{ metric(item.medianBaseline) }} · {{ metric(item.multiplier, '×') }}</p>
                </div>
              </li>
            </ul>
          </div>
        </article>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { EvolutionExploreInsights } from '@/types/api';
import ContentThumbnail from './ContentThumbnail.vue';
import { hasNumber, httpUrl, metric, publicationLabel, signedPercent } from './analytics';

const props = defineProps<{ data?: EvolutionExploreInsights; timeZone?: string }>();
const hours = [0, 4, 8, 12, 16, 20];
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (hour: number) => String(hour).padStart(2, '0');
const hourRange = (hour: number) => pad(hour) + ':00–' + pad(hour + 4) + ':00';
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const compactMetric = (value: number | null | undefined) => hasNumber(value) ? compact.format(value) : '-';
const sign = (value: number | null) => hasNumber(value) && value !== 0 ? value > 0 ? 'up' : 'down' : undefined;

const grid = computed(() => {
  const cells = props.data?.bestTimeHeatmap ?? [];
  const best = props.data?.bestSlot;
  const hourStarts = cells.some((cell) => cell.hourBlock > 5);
  const dayLabels = [...weekdays.slice(1), weekdays[0]];
  const cellBySlot = new Map(cells.map((cell) => [
    (cell.dayOfWeek % 7) + '|' + (hourStarts ? cell.hourBlock : cell.hourBlock * 4), cell
  ]));
  const peak = Math.max(1, ...cells.map((cell) => cell.avgScore).filter(hasNumber));
  const bestHour = best?.hourRange.match(/^\s*(\d{1,2})/);
  return dayLabels.map((label) => ({
    label,
    cells: hours.map((hour) => {
      const dayOfWeek = weekdays.indexOf(label);
      const cell = cellBySlot.get(dayOfWeek + '|' + hour);
      const score = cell?.avgScore;
      const isBest = best?.dayLabel.slice(0, 3).toLowerCase() === label.toLowerCase() && !!bestHour && Number(bestHour[1]) === hour;
      const description = label + ' ' + hourRange(hour) + ' · ' + (cell?.scoreUnit ?? props.data?.scoreUnit ?? 'Score')
        + ' ' + metric(score) + ' · ' + metric(cell?.count) + ' items' + (isBest ? ' · Best slot' : '');
      return { hour, score, best: isBest, intensity: hasNumber(score) ? 10 + 26 * Math.max(0, score) / peak : 0, description };
    })
  }));
});

const buckets = ['<15s', '15-30s', '30-60s', '60s+'] as const;
const duration = computed(() => buckets.map((bucket) =>
  props.data?.durationSweetSpot?.find((item) => item.bucket === bucket)
    ?? { bucket, count: null, avgScore: null, avgRetentionPct: null }
));
const durationPeak = computed(() => Math.max(1, ...duration.value.map((item) => item.avgScore).filter(hasNumber)));
const durationScoreWidth = (score: number) => Math.max(0, score) / durationPeak.value * 100 + '%';
const outliers = computed(() => [
  { title: 'Top Winners', items: props.data?.outliers?.top ?? [] },
  { title: 'Underperforming', items: props.data?.outliers?.underperforming ?? [] }
]);
</script>

<style scoped>
.dd-insights__card { display: grid; gap: var(--spacing-12); align-content: start; min-width: 0; }
.dd-insights__takeaways { display: grid; gap: 6px; list-style: none; }
.dd-insights__takeaways li { border-inline-start: 2px solid var(--bm-accent); padding-inline-start: 10px; overflow-wrap: anywhere; }
.dd-insights__best { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 0.875rem; }
.dd-insights__best span { color: var(--bm-text-muted); }
.dd-insights__heatmap { width: 100%; table-layout: fixed; border-spacing: 3px; font-size: clamp(0.6875rem, 1.2vw, 0.875rem); }
.dd-insights__heatmap th { color: var(--bm-text-muted); font-weight: 500; text-align: center; }
.dd-insights__heatmap td {
  height: 35px;
  padding: 0 2px;
  border-radius: 5px;
  text-align: center;
  background: color-mix(in srgb, var(--bm-accent) var(--heat), var(--bm-subtle));
  color: var(--bm-text);
  font-weight: 650;
}
.dd-insights__heatmap td.dd-insights__heatmap-best {
  outline: 2px solid var(--bm-text);
  outline-offset: -2px;
  text-decoration: underline;
}
.dd-insights__ranking li { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--spacing-8); }
.dd-insights__ranking li .dd-delta { white-space: nowrap; }
.dd-insights__ranking, .dd-insights__outliers { list-style: none; }
.dd-insights__ranking li, .dd-insights__outliers li { padding-block: var(--spacing-8); border-bottom: 1px solid var(--bm-divider); overflow-wrap: anywhere; }
.dd-insights__outliers li { display: flex; gap: var(--spacing-8); font-size: 0.875rem; }
.dd-insights__outliers li > div { min-width: 0; }
.dd-insights__outliers a { color: var(--bm-accent); }
.dd-insights__duration { table-layout: fixed; }
.dd-insights__duration :is(td,th) { padding: 6px 4px; overflow-wrap: anywhere; }
.dd-insights__duration span { display: block; font-size: 0.75rem; }
.dd-insights__duration .dd-insights__duration-bar { height: 4px; border-radius: var(--bm-radius-pill); background: var(--bm-chart-bar); }
.dd-insights__duration .dd-insights__retention-bar { background: var(--bm-chart-line); }
</style>
