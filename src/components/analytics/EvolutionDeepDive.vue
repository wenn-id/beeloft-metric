<template>
  <div class="bm-deep-dive">
    <SectionJumpBar :sections="sections" />
    <template v-for="section in sections" :key="section">
      <section v-if="section === 'community'" id="evolution-community" class="dd-section" aria-labelledby="evolution-community-title" tabindex="-1">
        <div class="dd-head">
          <h2 id="evolution-community-title">Community</h2>
          <p v-if="data.interval" class="dd-muted">{{ data.interval.dateFrom }} to {{ data.interval.dateTo }}</p>
        </div>
        <article class="dd-card dd-overview__card">
          <h3>Audience growth and published content</h3>
          <InteractiveComboChart
            label="Community"
            :metrics="communityMetrics"
            :days="communityDays"
            :details="communityDetails"
            :comparison-period="comparisonPeriod"
          />
        </article>
        <div class="dd-split">
          <article class="dd-card dd-overview__card">
            <h3>Follower Balance</h3>
            <InteractiveComboChart label="Follower Balance" :metrics="balanceMetrics" :days="communityDays" compact-height />
          </article>
          <article class="dd-card dd-overview__card">
            <h3>Community Cadence</h3>
            <dl class="dd-overview__cadence" aria-label="Community cadence">
              <div v-for="item in communityCadence" :key="item.label">
                <dt>{{ item.label }}</dt>
                <dd>{{ metric(item.value) }}</dd>
              </div>
            </dl>
          </article>
        </div>
      </section>

      <DemographicsPanel v-else-if="section === 'demographics'" :data="data.demographics" />

      <section v-else-if="section === 'account'" id="evolution-account" class="dd-section" aria-labelledby="evolution-account-title" tabindex="-1">
        <h2 id="evolution-account-title">Account Activity</h2>
        <div class="dd-card dd-overview__card">
          <p v-if="!data.accountActivity?.available" class="dd-muted">{{ data.accountActivity?.reason || 'Account activity is unavailable for this channel.' }}</p>
          <InteractiveComboChart label="Account Activity" :metrics="accountMetrics" :days="accountDays" compact-height />
        </div>
      </section>

      <ContentSectionBlock v-else-if="isContent(section)" :kind="section" :group="data.contentGroups?.[section]" :time-zone="timeZone" />
      <AutoHashtagsTable v-else-if="section === 'hashtags'" :rows="data.autoHashtags ?? []" />

      <section v-else-if="section === 'competitors'" id="evolution-competitors" class="dd-section" aria-labelledby="evolution-competitors-title" tabindex="-1">
        <div class="dd-card dd-overview__competitors">
          <div>
            <h2 id="evolution-competitors-title">Competitors</h2>
            <p class="dd-muted">Compare follower growth, posting cadence, and engagement against benchmark accounts.</p>
          </div>
          <router-link class="dd-overview__link" :to="{ path: '/evolution/competitors', query: { blogId } }">
            Open Competitor Benchmark
          </router-link>
        </div>
      </section>

      <template v-if="section === insightsAfter">
        <article v-if="data.compare" class="dd-card dd-overview__card" aria-labelledby="evolution-comparison-title">
          <div class="dd-head">
            <h3 id="evolution-comparison-title">Compare Period</h3>
            <p class="dd-muted">{{ comparisonPeriod }}</p>
          </div>
          <dl class="dd-strip" aria-label="Change from the previous period">
            <div v-for="item in compareMetrics" :key="item.key" class="dd-overview__compare">
              <dt>{{ item.label }}</dt>
              <dd class="dd-overview__compare-val">
                <span>{{ metric(item.values?.current) }}</span>
                <span class="dd-delta" :data-sign="item.sign">{{ signedPercent(item.values?.deltaPct) }}</span>
              </dd>
              <dd class="dd-muted">Prev {{ metric(item.values?.previous) }}</dd>
            </div>
          </dl>
        </article>
        <ExploreInsightsPanel :data="data.exploreInsights" :time-zone="timeZone" />
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { EvolutionCompareSummary, EvolutionContentGroup, EvolutionDeepDiveData, EvolutionDeepDiveSectionKey } from '@/types/api';
import AutoHashtagsTable from './AutoHashtagsTable.vue';
import ContentSectionBlock from './ContentSectionBlock.vue';
import DemographicsPanel from './DemographicsPanel.vue';
import ExploreInsightsPanel from './ExploreInsightsPanel.vue';
import InteractiveComboChart from './InteractiveComboChart.vue';
import SectionJumpBar from './SectionJumpBar.vue';
import { hasNumber, metric, signedPercent, type ChartMetric } from './analytics';
import './deepDive.css';

const props = defineProps<{ data: EvolutionDeepDiveData; blogId: number; timeZone?: string }>();
const sections = computed(() => props.data.sections);
const overviewSections = ['community', 'demographics', 'account'];
const insightsAfter = computed(() => sections.value.filter((key) => overviewSections.includes(key)).at(-1) ?? sections.value[0]);

function isContent(section: EvolutionDeepDiveSectionKey): section is EvolutionContentGroup['kind'] {
  return section === 'posts' || section === 'reels' || section === 'stories' || section === 'collabs';
}

const communityMetrics = computed<ChartMetric[]>(() => {
  const data = props.data.community;
  const comparison = props.data.compare?.metrics;
  return [
    { key: 'followers', label: 'Followers', value: data?.followers, deltaPct: comparison?.followers?.deltaPct },
    { key: 'following', label: 'Following', value: data?.following },
    { key: 'followersDelta', label: 'Follower change', value: data?.followersDelta },
    { key: 'totalContent', label: 'Total content', value: data?.totalContent, axis: 'right', deltaPct: comparison?.contentCount?.deltaPct },
    { key: 'postsCount', label: 'Posts', value: data?.postsCount, axis: 'right', kind: 'bar' },
    { key: 'reelsCount', label: 'Reels', value: data?.reelsCount, axis: 'right', kind: 'bar' },
    { key: 'storiesCount', label: 'Stories', value: data?.storiesCount, axis: 'right', kind: 'bar' }
  ];
});

const communityDays = computed(() => (props.data.community?.dailySeries ?? []).map(({ date, followersObserved, ...values }) => ({
  date,
  values: { ...values, followers: followersObserved ? values.followers : null }
})));

const balanceMetrics = computed<ChartMetric[]>(() => [
  { key: 'acquired', label: 'Acquired', value: props.data.community?.acquired, kind: 'bar' },
  { key: 'lost', label: 'Lost', value: props.data.community?.lost }
]);
const communityDetails = computed(() => [
  ...communityMetrics.value.filter(({ key }) => key !== 'following' && key !== 'followersDelta'),
  ...balanceMetrics.value
]);

const communityCadence = computed(() => {
  const data = props.data.community?.cadence;
  return [
    { label: 'Daily followers', value: data?.dailyFollowers },
    { label: 'Followers/post', value: data?.followersPerPost },
    { label: 'Daily posts', value: data?.dailyPosts },
    { label: 'Posts/week', value: data?.postsPerWeek }
  ];
});

const accountMetrics = computed<ChartMetric[]>(() => {
  const data = props.data.accountActivity;
  return [
    { key: 'profileViews', label: 'Profile views', value: data?.profileViews, kind: 'bar' },
    { key: 'websiteClicks', label: 'Website clicks', value: data?.websiteClicks },
    { key: 'pageVisits', label: 'Page visits', value: data?.pageVisits }
  ];
});

const accountDays = computed(() => (props.data.accountActivity?.dailySeries ?? []).map(({ date, ...values }) => ({ date, values })));

const compareLabels: Record<keyof EvolutionCompareSummary['metrics'], string> = {
  impressions: 'Impressions', reach: 'Reach', interactions: 'Interactions', followers: 'Followers', contentCount: 'Content count'
};
const compareMetrics = computed(() => (Object.keys(compareLabels) as Array<keyof typeof compareLabels>).map((key) => {
  const values = props.data.compare?.metrics?.[key];
  const delta = values?.deltaPct;
  return { key, label: compareLabels[key], values, sign: hasNumber(delta) && delta !== 0 ? delta > 0 ? 'up' : 'down' : undefined };
}));

const comparisonPeriod = computed(() => {
  const comparison = props.data.compare;
  return comparison ? comparison.dateFrom + ' to ' + comparison.dateTo : undefined;
});
</script>

<style scoped>
.dd-overview__card { display: grid; gap: 10px; }
.dd-overview__cadence {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.dd-overview__cadence > div {
  padding: 10px 12px;
  border: 1px solid var(--bm-divider);
  border-radius: 10px;
  background: var(--bm-subtle);
}
.dd-overview__cadence dt { color: var(--bm-text-muted); font-size: 0.75rem; }
.dd-overview__cadence dd { font-size: 1.05rem; font-weight: 700; margin-top: 2px; }

.dd-overview__compare { display: grid; gap: 2px; align-content: start; }
.dd-overview__compare-val {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.dd-overview__compare dd.dd-muted { font-size: 0.75rem; font-weight: 450; }

.dd-overview__competitors {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px 16px;
}
.dd-overview__link {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding: 0 14px;
  border-radius: var(--bm-radius-pill);
  border: 1px solid var(--bm-control-border);
  background: var(--bm-subtle);
  color: var(--bm-accent);
  font-size: 0.8125rem;
  font-weight: 600;
  text-decoration: none;
}
.dd-overview__link:hover { background: var(--bm-accent-soft); }
</style>
