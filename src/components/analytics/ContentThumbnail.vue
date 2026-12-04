<template>
  <span class="dd-thumb" :class="{ 'dd-thumb--sm': size === 'sm' }" aria-hidden="true">
    <img v-if="image && failed !== image" :src="image" alt="" loading="lazy" referrerpolicy="no-referrer" @error="failed = image" />
    <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <circle cx="9" cy="9" r="1.5" />
      <path d="m3 18 5-5 3 3 4-5 6 6" />
    </svg>
  </span>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { httpUrl } from './analytics';

const props = defineProps<{ src?: string | null; size?: 'sm' | 'md' }>();
const image = computed(() => httpUrl(props.src));
const failed = ref<string>();
</script>

<style scoped>
.dd-thumb {
  width: 40px;
  height: 40px;
  flex: 0 0 40px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  border: 1px solid var(--bm-divider);
  overflow: hidden;
  background: var(--bm-surface);
  color: var(--bm-text-muted);
}
.dd-thumb--sm {
  width: 34px;
  height: 34px;
  flex-basis: 34px;
  border-radius: 7px;
}
.dd-thumb img { width: 100%; height: 100%; object-fit: cover; }
</style>
