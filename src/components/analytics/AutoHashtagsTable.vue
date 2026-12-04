<template>
  <section id="evolution-hashtags" class="dd-section" aria-labelledby="evolution-hashtags-title" tabindex="-1">
    <h2 id="evolution-hashtags-title">List of Hashtags</h2>
    <AnalyticsDataTable
      class="dd-card"
      :rows="rows"
      :columns="columns"
      :row-key="row => row.hashtag"
      :searchable="row => row.hashtag"
      label="List of Hashtags"
      search-label="Search hashtags"
      empty-text="No hashtags found in published content for this period."
      filename="beeloftmetric-hashtags.csv"
      default-sort="postsCount"
    />
  </section>
</template>

<script setup lang="ts">
import type { EvolutionAutoHashtagRow } from '@/types/api';
import AnalyticsDataTable from './AnalyticsDataTable.vue';
import { hasNumber, metric, type TableColumn } from './analytics';

defineProps<{ rows: EvolutionAutoHashtagRow[] }>();

const columns: TableColumn<EvolutionAutoHashtagRow>[] = [
  { key: 'hashtag', label: 'Hashtag', value: row => row.hashtag },
  { key: 'postsCount', label: 'Posts', value: row => row.postsCount },
  { key: 'views', label: 'Views', value: row => row.views },
  { key: 'impressions', label: 'Impressions', value: row => row.impressions },
  { key: 'likes', label: 'Likes', value: row => row.likes },
  { key: 'comments', label: 'Comments', value: row => row.comments },
  { key: 'shares', label: 'Shares', value: row => row.shares },
  { key: 'avgEngagementRate', label: 'Avg ER %', value: row => row.avgEngagementRate, display: value => metric(hasNumber(value) ? value : null, '%') }
];
</script>
