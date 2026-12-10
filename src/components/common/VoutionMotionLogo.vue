<template>
  <span
    class="bm-voution-motion"
    :style="wrapperStyle"
    :role="decorative ? undefined : 'img'"
    :aria-label="decorative ? undefined : label"
    :aria-hidden="decorative ? 'true' : undefined"
  >
    <VoutionLogo
      v-if="paused"
      variant="lockup"
      :height="numericHeight"
      decorative
    />
    <img
      v-else
      :key="assetSrc"
      :src="assetSrc"
      alt=""
      aria-hidden="true"
      decoding="async"
      draggable="false"
      class="bm-voution-motion__img"
      :style="imgStyle"
    />
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import VoutionLogo from '@/components/common/VoutionLogo.vue';
import { useAppStore } from '@/stores/appStore';

// Animated SVGs use viewBox="-84 -116 920 384" to leave flight headroom for the emerald droplet,
// while the resting lockup occupies 752 x 152 centered symmetrically inside that frame.
const LOCKUP_W = 752;
const LOCKUP_H = 152;
const SVG_VIEWBOX_H = 384;

const props = withDefaults(
  defineProps<{
    mode?: 'once' | 'loop';
    height?: number;
    forceTheme?: 'light' | 'dark';
    paused?: boolean;
    label?: string;
    decorative?: boolean;
  }>(),
  {
    mode: 'once',
    height: 32,
    forceTheme: undefined,
    paused: false,
    label: 'Voution',
    decorative: false
  }
);

const store = useAppStore();

const numericHeight = computed(() => Math.max(16, Number(props.height) || 32));
const resolvedTheme = computed<'light' | 'dark'>(() => props.forceTheme ?? store.theme);

const assetSrc = computed(() => {
  const isLoop = props.mode === 'loop';
  const isDark = resolvedTheme.value === 'dark';
  if (isLoop) {
    return isDark ? '/brand/voution-letter-wave-loop-dark.svg' : '/brand/voution-letter-wave-loop.svg';
  }
  return isDark ? '/brand/voution-letter-wave-dark.svg' : '/brand/voution-letter-wave.svg';
});

const wrapperStyle = computed(() => ({
  height: `${numericHeight.value}px`,
  width: `${Math.round((numericHeight.value * LOCKUP_W) / LOCKUP_H)}px`
}));

const imgStyle = computed(() => ({
  height: `${(numericHeight.value * (SVG_VIEWBOX_H / LOCKUP_H)).toFixed(2)}px`
}));
</script>

<style scoped>
.bm-voution-motion {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  overflow: visible;
  vertical-align: middle;
}

.bm-voution-motion__img {
  display: block;
  width: auto;
  max-width: none;
  flex-shrink: 0;
  pointer-events: none;
  user-select: none;
}
</style>
