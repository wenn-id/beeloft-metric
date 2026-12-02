<template>
  <div ref="waveEl" class="bm-icon-wave" aria-hidden="true">
    <div
      class="bm-icon-wave__track"
      :style="trackStyle"
    >
      <div
        v-for="(item, idx) in icons"
        :key="item.name"
        class="bm-icon-disc"
        :style="discStyle(idx)"
      >
        <svg
          width="21"
          height="21"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.55"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path v-for="(d, pIdx) in item.paths" :key="pIdx" :d="d" />
          <circle
            v-for="(c, cIdx) in item.circles || []"
            :key="`c-${cIdx}`"
            :cx="c[0]"
            :cy="c[1]"
            :r="c[2]"
          />
        </svg>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

interface WaveIcon {
  name: string;
  paths: string[];
  circles?: Array<[number, number, number]>;
}

const icons: WaveIcon[] = [
  { name: 'code-edge', paths: ['M8 9l-3 3 3 3', 'M16 9l3 3-3 3', 'M13 6l-2 12'] },
  { name: 'command', paths: ['M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z'] },
  { name: 'sparkle', paths: ['M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z'] },
  { name: 'check-circle', paths: ['M9 12l2 2 4-4'], circles: [[12, 12, 9]] },
  { name: 'chart', paths: ['M18 20V10', 'M12 20V4', 'M6 20v-6'] },
  { name: 'wand', paths: ['M15 4V2', 'M15 16v-2', 'M8 9h2', 'M20 9h2', 'M17.8 11.8L19 13', 'M15 9h.01', 'M17.8 6.2L19 5', 'M3 21l9-9'] },
  { name: 'sliders', paths: ['M4 12h5', 'M15 12h5'], circles: [[12, 12, 3]] },
  { name: 'repeat', paths: ['M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'] },
  { name: 'calendar', paths: ['M4 9h16', 'M8 3v4', 'M16 3v4', 'M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z'] },
  { name: 'network', paths: ['M12 6v6', 'M12 12l-5 4', 'M12 12l5 4'], circles: [[12, 5, 2], [6, 17, 2], [18, 17, 2]] },
  { name: 'reply', paths: ['M9 14l-5-5 5-5', 'M4 9h10a5 5 0 0 1 5 5v4'] },
  { name: 'publish', paths: ['M12 19V5', 'M6 11l6-6 6 6'] },
  { name: 'inbox', paths: ['M4 5h16v14H4z', 'M4 13h4l2 3h4l2-3h4'] },
  { name: 'cube', paths: ['M12 2l8 4.5v11L12 22l-8-4.5v-11L12 2z', 'M12 12l8-4.5', 'M12 12v10', 'M12 12L4 7.5'] },
  { name: 'search', paths: ['M21 21l-4.35-4.35'], circles: [[11, 11, 6.5]] },
  { name: 'link', paths: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'] },
  { name: 'grid', paths: ['M4 4h6v6H4z', 'M14 4h6v6h-6z', 'M4 14h6v6H4z', 'M17 14v6', 'M14 17h6'] },
  { name: 'send', paths: ['M5 12h11', 'M12 8l4 4-4 4', 'M19 6v12'] },
  { name: 'shield', paths: ['M12 3l7 3.5v5.5c0 4.6-3.2 8.2-7 9.5-3.8-1.3-7-4.9-7-9.5V6.5L12 3z'] }
];

const waveEl = ref<HTMLElement | null>(null);
const scrollRatio = ref(0.35);
const wavePhase = ref(0);
const reducedMotion =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let targetScroll = 0.35;
let smoothScroll = 0.35;
let startTs = 0;
let rafId = 0;
let inViewport = true;
let observer: IntersectionObserver | undefined;

function readScrollRatio(): void {
  if (!waveEl.value) return;
  const rect = waveEl.value.getBoundingClientRect();
  const vh = Math.max(1, window.innerHeight);
  targetScroll = Math.max(-0.2, Math.min(1.2, (vh - rect.top) / (vh + rect.height)));
}

function tick(ts: number): void {
  if (!startTs) startTs = ts;
  const elapsed = (ts - startTs) * 0.001;
  smoothScroll += (targetScroll - smoothScroll) * 0.11;
  scrollRatio.value = smoothScroll;
  wavePhase.value = smoothScroll * Math.PI * 3.3 + elapsed * 0.42;

  if (inViewport) {
    rafId = requestAnimationFrame(tick);
  } else {
    rafId = 0;
  }
}

function syncLoop(): void {
  if (reducedMotion) return;
  if (inViewport && !rafId) {
    rafId = requestAnimationFrame(tick);
  } else if (!inViewport && rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

const trackStyle = computed(() => {
  if (reducedMotion) return {};
  const shiftX = (0.5 - scrollRatio.value) * 48;
  return {
    transform: `translate3d(${shiftX.toFixed(1)}px, 0, 0)`
  };
});

function discStyle(idx: number): Record<string, string> {
  if (reducedMotion) {
    const staticY = Math.round(Math.sin(idx * 0.46) * 26);
    return { transform: `translate3d(0, ${staticY}px, 0)` };
  }
  const y = Math.sin(idx * 0.44 - wavePhase.value) * 40;
  return {
    transform: `translate3d(0, ${y.toFixed(1)}px, 0)`
  };
}

onMounted(() => {
  readScrollRatio();
  smoothScroll = targetScroll;
  scrollRatio.value = targetScroll;
  wavePhase.value = targetScroll * Math.PI * 3.3;

  if (reducedMotion) return;

  window.addEventListener('scroll', readScrollRatio, { passive: true });
  window.addEventListener('resize', readScrollRatio, { passive: true });

  if (waveEl.value && typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(
      ([entry]) => {
        inViewport = entry.isIntersecting;
        if (inViewport) readScrollRatio();
        syncLoop();
      },
      { rootMargin: '120px 0px' }
    );
    observer.observe(waveEl.value);
  }
  syncLoop();
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', readScrollRatio);
  window.removeEventListener('resize', readScrollRatio);
  if (rafId) cancelAnimationFrame(rafId);
  observer?.disconnect();
});
</script>

<style scoped>
.bm-icon-wave {
  width: 100%;
  overflow: hidden;
  padding-block: 68px;
}

.bm-icon-wave__track {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: clamp(14px, 1.45vw, 24px);
  width: calc(100% + 96px);
  margin-left: -48px;
  will-change: transform;
}

.bm-icon-disc {
  flex: 0 0 auto;
  width: clamp(58px, 5.1vw, 72px);
  height: clamp(58px, 5.1vw, 72px);
  border-radius: 50%;
  border: 1px solid color-mix(in srgb, var(--bm-divider) 52%, transparent);
  background: var(--bm-elevated);
  color: var(--bm-text);
  box-shadow: 0 10px 28px -12px rgba(17, 18, 21, 0.14), 0 2px 6px rgba(17, 18, 21, 0.04);
  display: grid;
  place-items: center;
  will-change: transform;
  transition: box-shadow 200ms ease, border-color 200ms ease;
}

.bm-icon-disc:hover {
  border-color: var(--bm-control-border);
  box-shadow: 0 14px 32px -10px rgba(17, 18, 21, 0.2);
}

@media (max-width: 1120px) {
  .bm-icon-disc:nth-child(n + 15) {
    display: none;
  }
}

@media (max-width: 820px) {
  .bm-icon-wave {
    padding-block: 52px;
  }

  .bm-icon-wave__track {
    width: calc(100% + 56px);
    margin-left: -28px;
  }

  .bm-icon-disc {
    width: 50px;
    height: 50px;
  }

  .bm-icon-disc:nth-child(n + 10) {
    display: none;
  }
}
</style>
