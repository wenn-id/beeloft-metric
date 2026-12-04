<template>
  <nav v-if="sections.length" ref="bar" class="dd-jump" aria-label="Channel analytics sections">
    <div ref="links" class="dd-jump__links">
      <a
        v-for="key in sections"
        :key="key"
        :href="'#evolution-' + key"
        :aria-current="active === key ? 'location' : undefined"
        @click.prevent="jump(key)"
      >{{ labels[key] }}</a>
    </div>
  </nav>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { EvolutionDeepDiveSectionKey } from '@/types/api';

const props = defineProps<{ sections: EvolutionDeepDiveSectionKey[] }>();
const labels: Record<EvolutionDeepDiveSectionKey, string> = {
  community: 'Community', demographics: 'Demographics', account: 'Account',
  posts: 'Posts', reels: 'Reels', stories: 'Stories', collabs: 'Collabs',
  hashtags: 'Hashtags', competitors: 'Competitors'
};

const active = ref<EvolutionDeepDiveSectionKey>();
const bar = ref<HTMLElement | null>(null);
const links = ref<HTMLElement | null>(null);
let frame = 0;
let lockUntil = 0;
let topbar: HTMLElement | null;
let resize: ResizeObserver;

function target(key: EvolutionDeepDiveSectionKey) {
  return document.getElementById('evolution-' + key);
}

function updateActive() {
  frame = 0;
  if (!bar.value || Date.now() < lockUntil) return;
  const barBottom = bar.value.getBoundingClientRect().bottom;
  // Trigger active tab as soon as a section enters the upper third of the viewport below the sticky bar.
  const triggerLine = barBottom + Math.min(240, Math.max(90, window.innerHeight * 0.3));
  const atEnd = window.scrollY > 40 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4;
  if (atEnd) {
    active.value = props.sections.at(-1);
    return;
  }
  let current: EvolutionDeepDiveSectionKey | undefined = props.sections[0];
  for (const key of props.sections) {
    const el = target(key);
    if (!el) continue;
    if (el.getBoundingClientRect().top <= triggerLine) {
      current = key;
    }
  }
  active.value = current;
}

function scheduleActive() {
  if (!frame) frame = requestAnimationFrame(updateActive);
}

function jump(key: EvolutionDeepDiveSectionKey) {
  const el = target(key);
  if (!el || !bar.value) return;
  active.value = key;
  lockUntil = Date.now() + 450;
  const offset = (topbar?.offsetHeight ?? 0) + bar.value.offsetHeight + 14;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.focus({ preventScroll: true });
  window.scrollTo({ top: window.scrollY + el.getBoundingClientRect().top - offset, behavior: reduced ? 'instant' : 'smooth' });
}

watch(active, () => {
  const container = links.value;
  const current = container?.querySelector<HTMLElement>('[aria-current]');
  if (!container || !current) return;
  const parent = container.getBoundingClientRect();
  const child = current.getBoundingClientRect();
  if (child.left < parent.left) container.scrollLeft += child.left - parent.left - 4;
  if (child.right > parent.right) container.scrollLeft += child.right - parent.right + 4;
}, { flush: 'post' });

watch([bar, () => props.sections], () => {
  bar.value?.style.setProperty('--dd-jump-top', (topbar?.offsetHeight ?? 0) + 'px');
  scheduleActive();
}, { flush: 'post' });

onMounted(() => {
  topbar = bar.value?.closest('.bm-shell')?.querySelector<HTMLElement>('.bm-topbar') ?? null;
  if (topbar) {
    resize = new ResizeObserver(() => {
      bar.value?.style.setProperty('--dd-jump-top', topbar!.offsetHeight + 'px');
      scheduleActive();
    });
    resize.observe(topbar);
  }
  window.addEventListener('scroll', scheduleActive, { passive: true });
  window.addEventListener('resize', scheduleActive);
  scheduleActive();
});

onBeforeUnmount(() => {
  resize?.disconnect();
  cancelAnimationFrame(frame);
  window.removeEventListener('scroll', scheduleActive);
  window.removeEventListener('resize', scheduleActive);
});
</script>

<style scoped>
.dd-jump {
  position: sticky;
  top: var(--dd-jump-top, 68px);
  z-index: 12;
  min-width: 0;
  margin-inline: -4px;
  padding: 4px 6px;
  border-radius: 12px;
  border: 1px solid var(--bs-line, var(--bm-divider));
  background: var(--bs-glass, color-mix(in srgb, var(--bm-bg) 88%, transparent));
  backdrop-filter: blur(18px) saturate(145%);
  -webkit-backdrop-filter: blur(18px) saturate(145%);
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.05);
}
.dd-jump__links {
  display: flex;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: none;
}
.dd-jump__links::-webkit-scrollbar {
  display: none;
}
.dd-jump a {
  flex: none;
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  color: var(--bs-body, var(--bm-text-muted));
  font-weight: 600;
  font-size: 0.8125rem;
  text-decoration: none;
  transition: background-color 120ms ease, color 120ms ease;
}
.dd-jump a:hover {
  background: color-mix(in srgb, var(--bs-accent-soft, var(--bm-subtle)) 70%, transparent);
  color: var(--bs-ink, var(--bm-text));
}
.dd-jump a[aria-current] {
  color: var(--bs-accent-strong, var(--bm-accent-soft-text));
  background: var(--bs-accent-soft, var(--bm-accent-soft));
  font-weight: 700;
}
</style>
