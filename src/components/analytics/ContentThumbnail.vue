<template>
  <span class="dd-thumb" aria-hidden="true">
    <img v-if="image && failed !== image" :src="image" alt="" loading="lazy" referrerpolicy="no-referrer" @error="failed = image" />
    <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <circle cx="9" cy="9" r="1.5" />
      <path d="m3 18 5-5 3 3 4-5 6 6" />
    </svg>
  </span>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { httpUrl } from './analytics';

const props = defineProps<{ src?: string | null }>();
const image = computed(() => httpUrl(props.src));
const failed = ref<string>();
</script>

<style scoped>
.dd-thumb {
  width: 48px;
  height: 48px;
  flex: 0 0 48px;
  display: grid;
  place-items: center;
  border-radius: var(--bm-radius-sm);
  overflow: hidden;
  background: var(--bm-surface);
  color: var(--bm-text-muted);
}
.dd-thumb img { width: 100%; height: 100%; object-fit: cover; }
</style>
