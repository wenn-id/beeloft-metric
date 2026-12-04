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
let topbar: HTMLElement | null;
let resize: ResizeObserver;

function target(key: EvolutionDeepDiveSectionKey) {
  return document.getElementById('evolution-' + key);
}

function updateActive() {
  frame = 0;
  if (!bar.value) return;
  const limit = bar.value.getBoundingClientRect().bottom + 20;
  const reached = props.sections.map((key) => ({ key, el: target(key) }))
    .filter(({ el }) => el && el.getBoundingClientRect().top <= limit)
    .sort((a, b) => b.el!.getBoundingClientRect().top - a.el!.getBoundingClientRect().top);
  const atEnd = window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
  active.value = atEnd ? props.sections.at(-1) : reached[0]?.key ?? props.sections[0];
}

function scheduleActive() {
  if (!frame) frame = requestAnimationFrame(updateActive);
}

function jump(key: EvolutionDeepDiveSectionKey) {
  const el = target(key);
  if (!el || !bar.value) return;
  const offset = (topbar?.offsetHeight ?? 0) + bar.value.offsetHeight + 12;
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
  z-index: 10;
  min-width: 0;
  background: color-mix(in srgb, var(--bm-bg) 90%, transparent);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--bm-divider);
}
.dd-jump__links {
  display: flex;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: thin;
  padding: 5px 0;
}
.dd-jump a {
  flex: none;
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 0 12px;
  border-radius: var(--bm-radius-pill);
  color: var(--bm-text-muted);
  font-weight: 600;
  font-size: 0.8125rem;
  text-decoration: none;
  transition: background-color 120ms ease, color 120ms ease;
}
.dd-jump a:hover { background: var(--bm-subtle); color: var(--bm-text); }
.dd-jump a[aria-current] {
  color: var(--bm-accent-soft-text);
  background: var(--bm-accent-soft);
}
</style>
