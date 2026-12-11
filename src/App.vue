<template>
  <RouterView v-slot="{ Component }">
    <Transition name="bm-page" mode="out-in">
      <component :is="Component" />
    </Transition>
  </RouterView>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { initAttributionSession } from '@/services/attribution';
import { useAppStore } from '@/stores/appStore';

declare global {
  interface Window {
    __voutionSplashStart?: number;
  }
}

const store = useAppStore();
const router = useRouter();
let dismissTimer: ReturnType<typeof setTimeout> | null = null;
let removeTimer: ReturnType<typeof setTimeout> | null = null;

function dismissBootSplash(): void {
  const root = document.documentElement;
  if (root.getAttribute('data-voution-splash') !== 'active') {
    store.markSplashComplete();
    document.getElementById('voution-boot-splash')?.remove();
    return;
  }

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Let the one-shot Voution motion logo complete its 1750ms droplet kiss + settle cleanly
  const minDisplayMs = reduced ? 220 : 2150;
  const startedAt = typeof window.__voutionSplashStart === 'number' ? window.__voutionSplashStart : performance.now();
  const remainingMs = Math.max(0, minDisplayMs - (performance.now() - startedAt));

  dismissTimer = setTimeout(() => {
    root.setAttribute('data-voution-splash', 'done');
    store.markSplashComplete();
    removeTimer = setTimeout(() => {
      document.getElementById('voution-boot-splash')?.remove();
    }, reduced ? 240 : 560);
  }, remainingMs);
}

onMounted(() => {
  store.applyTheme(store.theme);
  initAttributionSession(window.location.pathname).catch(() => undefined);
  void router.isReady().then(dismissBootSplash, dismissBootSplash);
});

onBeforeUnmount(() => {
  if (dismissTimer) clearTimeout(dismissTimer);
  if (removeTimer) clearTimeout(removeTimer);
});
</script>
