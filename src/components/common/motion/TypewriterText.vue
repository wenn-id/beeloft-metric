<template>
  <span ref="rootEl" class="bm-tw">
    <span class="sr-only">{{ fullPlainText }}</span>
    <span class="bm-tw__ghost" aria-hidden="true">
      <template v-for="(line, idx) in lines" :key="idx">
        <span>{{ line }}</span>
        <br v-if="idx < lines.length - 1" />
      </template>
    </span>
    <span class="bm-tw__live" aria-hidden="true">
      <template v-for="(line, idx) in visibleLines" :key="idx">
        <span>{{ line }}</span>
        <br v-if="idx < visibleLines.length - 1" />
      </template>
      <span
        v-if="showCaret && (!done || persistCaret)"
        class="bm-tw__caret"
        :class="{ 'bm-tw__caret--blink': done && persistCaret }"
      ></span>
    </span>
  </span>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = withDefaults(
  defineProps<{
    lines: string[];
    trigger?: 'mount' | 'scroll';
    active?: boolean;
    charDelayMs?: number;
    startDelayMs?: number;
    showCaret?: boolean;
    persistCaret?: boolean;
  }>(),
  {
    trigger: 'mount',
    active: true,
    charDelayMs: 26,
    startDelayMs: 90,
    showCaret: false,
    persistCaret: false
  }
);

const emit = defineEmits<{ (e: 'complete'): void }>();

const rootEl = ref<HTMLElement | null>(null);
const totalChars = computed(() => props.lines.reduce((sum, l) => sum + l.length, 0));
const fullPlainText = computed(() => props.lines.join(' '));

const reducedMotion =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const revealedCount = ref(reducedMotion ? totalChars.value : 0);
const done = ref(reducedMotion);

const visibleLines = computed(() => {
  let remaining = revealedCount.value;
  return props.lines.map((line) => {
    if (remaining <= 0) return '';
    const slice = line.slice(0, remaining);
    remaining -= line.length;
    return slice;
  });
});

let started = false;
let rafId = 0;
let startTimer: ReturnType<typeof setTimeout> | null = null;
let observer: IntersectionObserver | undefined;

function startTyping(): void {
  if (started) return;
  started = true;

  if (reducedMotion || totalChars.value === 0) {
    revealedCount.value = totalChars.value;
    done.value = true;
    emit('complete');
    return;
  }

  startTimer = setTimeout(() => {
    const t0 = performance.now();
    const total = totalChars.value;
    const msPerChar = Math.max(10, props.charDelayMs);

    const step = (now: number) => {
      const elapsed = now - t0;
      const next = Math.min(total, Math.floor(elapsed / msPerChar) + 1);
      if (next !== revealedCount.value) {
        revealedCount.value = next;
      }
      if (next < total) {
        rafId = requestAnimationFrame(step);
      } else {
        done.value = true;
        emit('complete');
      }
    };

    rafId = requestAnimationFrame(step);
  }, props.startDelayMs);
}

let mounted = false;

function armTrigger(): void {
  if (!mounted || started || !props.active) return;

  if (reducedMotion) {
    started = true;
    revealedCount.value = totalChars.value;
    done.value = true;
    emit('complete');
    return;
  }

  if (props.trigger === 'mount' || typeof IntersectionObserver === 'undefined') {
    startTyping();
    return;
  }

  observer?.disconnect();
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          startTyping();
          observer?.disconnect();
          break;
        }
      }
    },
    { threshold: 0.25 }
  );
  if (rootEl.value) observer.observe(rootEl.value);
}

watch(
  () => props.active,
  (isActive) => {
    if (isActive) armTrigger();
  }
);

onMounted(() => {
  mounted = true;
  if (reducedMotion) {
    emit('complete');
    return;
  }
  armTrigger();
});

onBeforeUnmount(() => {
  if (startTimer) clearTimeout(startTimer);
  if (rafId) cancelAnimationFrame(rafId);
  observer?.disconnect();
});
</script>

<style scoped>
.bm-tw {
  display: inline-grid;
  position: relative;
}

.bm-tw__ghost,
.bm-tw__live {
  grid-area: 1 / 1;
}

.bm-tw__ghost {
  visibility: hidden;
  pointer-events: none;
  user-select: none;
}

.bm-tw__caret {
  display: inline-block;
  width: 2.5px;
  height: 0.88em;
  margin-left: 5px;
  vertical-align: -0.09em;
  background: linear-gradient(180deg, #4285f4 0%, #34a853 44%, #fbbc04 74%, #ea4335 100%);
  border-radius: 2px;
}

.bm-tw__caret--blink {
  animation: bm-caret-blink 1.15s ease-in-out infinite;
}

@keyframes bm-caret-blink {
  0%, 45% { opacity: 1; }
  55%, 92% { opacity: 0.14; }
  100% { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .bm-tw__caret--blink {
    animation: none;
  }
}
</style>
