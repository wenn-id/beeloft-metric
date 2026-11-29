<template>
  <div ref="waveEl" class="bm-icon-wave" aria-hidden="true">
    <div class="bm-icon-wave__track">
      <div
        v-for="(item, idx) in icons"
        :key="item.name"
        class="bm-icon-disc"
        :style="discStyle(idx)"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
          <path v-for="(d, pIdx) in item.paths" :key="pIdx" :d="d" />
          <circle v-for="(c, cIdx) in item.circles || []" :key="`c-${cIdx}`" :cx="c[0]" :cy="c[1]" :r="c[2]" />
        </svg>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

interface WaveIcon {
  name: string;
  paths: string[];
  circles?: Array<[number, number, number]>;
}

const icons: WaveIcon[] = [
  { name: 'check', paths: ['M20 6L9 17l-5-5'] },
  { name: 'search', paths: ['M21 21l-4.35-4.35'], circles: [[11, 11, 7]] },
  { name: 'chart', paths: ['M18 20V10', 'M12 20V4', 'M6 20v-6'] },
  { name: 'calendar', paths: ['M4 8h16', 'M8 2v4', 'M16 2v4', 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z'] },
  { name: 'globe', paths: ['M2 12h20', 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z'], circles: [[12, 12, 10]] },
  { name: 'link', paths: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'] },
  { name: 'inbox', paths: ['M4 4h16v16H4z', 'M4 13h4l2 3h4l2-3h4'] },
  { name: 'pulse', paths: ['M3 12h4l3-8 4 16 3-8h4'] },
  { name: 'repeat', paths: ['M17 2l4 4-4 4', 'M3 11v-1a4 4 0 0 1 4-4h14', 'M7 22l-4-4 4-4', 'M21 13v1a4 4 0 0 1-4 4H3'] },
  { name: 'send', paths: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4 20-7z'] },
  { name: 'pdf', paths: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M8 13h8', 'M8 17h6'] },
  { name: 'shield', paths: ['M12 2l7 4v6c0 5-3.5 9-7 10-3.5-1-7-5-7-10V6l7-4z'] },
  { name: 'share', paths: ['M8.59 13.51l6.83 3.98', 'M15.41 6.51l-6.82 3.98'], circles: [[18, 5, 3], [6, 12, 3], [18, 19, 3]] }
];

const waveEl = ref<HTMLElement | null>(null);
const phase = ref(0);
const reducedMotion =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let raf = 0;

function updateWave(): void {
  raf = 0;
  if (!waveEl.value) return;
  const rect = waveEl.value.getBoundingClientRect();
  const vh = Math.max(1, window.innerHeight);
  const ratio = (vh - rect.top) / (vh + rect.height);
  phase.value = ratio * Math.PI * 1.4;
}

function onScroll(): void {
  if (reducedMotion || raf) return;
  raf = requestAnimationFrame(updateWave);
}

function discStyle(idx: number): Record<string, string> {
  if (reducedMotion) {
    const staticY = Math.round(Math.sin(idx * 0.58) * 16);
    return { transform: `translate3d(0, ${staticY}px, 0)` };
  }
  const y = Math.sin(idx * 0.54 - phase.value) * 24;
  return {
    transform: `translate3d(0, ${y.toFixed(1)}px, 0)`
  };
}

onMounted(() => {
  updateWave();
  window.addEventListener('scroll', onScroll, { passive: true });
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll);
  if (raf) cancelAnimationFrame(raf);
});
</script>

<style scoped>
.bm-icon-wave {
  width: 100%;
  overflow: hidden;
  padding-block: 44px;
}

.bm-icon-wave__track {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: clamp(14px, 2.2vw, 32px);
  max-width: 1360px;
  margin-inline: auto;
  padding-inline: clamp(16px, 3vw, 32px);
}

.bm-icon-disc {
  flex: 0 0 auto;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  border: 1px solid var(--bm-divider);
  background: var(--bm-elevated);
  color: var(--bm-text);
  box-shadow: 0 4px 16px -6px rgba(17, 18, 21, 0.1);
  display: grid;
  place-items: center;
  will-change: transform;
}

@media (max-width: 820px) {
  .bm-icon-disc {
    width: 46px;
    height: 46px;
  }

  .bm-icon-disc:nth-child(n + 9) {
    display: none;
  }
}
</style>
