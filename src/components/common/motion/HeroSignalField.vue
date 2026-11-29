<template>
  <div class="bm-ag-field-wrap" :class="{ 'bm-ag-field-wrap--compact': variant === 'closing' }">
    <canvas
      ref="canvas"
      class="bm-hero-signal-field"
      aria-hidden="true"
      @pointermove="movePointer"
      @pointerdown="pressPointer"
      @pointerleave="hovering = false"
      @pointercancel="clearPointer"
    />
    <button
      v-if="showControls && !prefersReduced"
      type="button"
      class="bm-field-pause"
      :aria-pressed="paused"
      :aria-label="paused ? 'Resume background particle motion' : 'Pause background particle motion'"
      @click="togglePause"
    >
      <span class="bm-field-pause__dot" :class="{ 'bm-field-pause__dot--paused': paused }" aria-hidden="true"></span>
      <span>{{ paused ? 'Resume motion' : 'Pause motion' }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

interface Particle {
  baseAngle: number;
  baseRadius: number;
  radialSpread: number;
  angularSpeed: number;
  driftPhase: number;
  colorIdx: number;
  isAmbient: boolean;
  ambientX: number;
  ambientY: number;
  size: number;
  dashLen: number;
  depth: number;
  vx: number;
  vy: number;
  ox: number;
  oy: number;
}

const props = withDefaults(
  defineProps<{
    dark: boolean;
    scrollProgress?: number;
    variant?: 'hero' | 'closing';
    showControls?: boolean;
  }>(),
  {
    scrollProgress: 0,
    variant: 'hero',
    showControls: true
  }
);

const canvas = ref<HTMLCanvasElement | null>(null);
const paused = ref(false);
const prefersReduced = ref(false);

const reducedMotion =
  typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

const palettes = {
  light: ['#4285f4', '#5e6ad2', '#ea4335', '#fbbc04', '#34a853', '#9b72cb'],
  dark: ['#8ab4f8', '#9aa5ff', '#f28b82', '#fdd663', '#81c995', '#c58af9']
};

function seededRandom(index: number): number {
  const x = Math.sin(index * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

const count = props.variant === 'closing' ? 240 : 420;
const particles: Particle[] = Array.from({ length: count }, (_, i) => {
  const r1 = seededRandom(i * 3 + 1);
  const r2 = seededRandom(i * 3 + 2);
  const r3 = seededRandom(i * 3 + 3);
  const isAmbient = i % 3 === 0;
  return {
    baseAngle: r1 * Math.PI * 2,
    baseRadius: 0.2 + r2 * 0.54,
    radialSpread: (r3 - 0.5) * 0.14,
    angularSpeed: (0.045 + r3 * 0.065) * (i % 7 === 0 ? -1 : 1),
    driftPhase: r2 * Math.PI * 2,
    colorIdx: Math.floor(r1 * palettes.light.length),
    isAmbient,
    ambientX: r1,
    ambientY: r2,
    size: isAmbient ? 0.9 + r3 * 1.15 : 1.35 + r3 * 2.1,
    dashLen: isAmbient ? 1.4 + r3 * 2.4 : 4.5 + r3 * 8.5,
    depth: 0.45 + r3 * 0.85,
    vx: 0,
    vy: 0,
    ox: 0,
    oy: 0
  };
});

let ctx: CanvasRenderingContext2D | null = null;
let resizeObserver: ResizeObserver | undefined;
let visibilityObserver: IntersectionObserver | undefined;
let frame = 0;
let lastDraw = -Infinity;
let mountedAt = 0;
let visible = true;
let width = 0;
let height = 0;
let pointerX = 0;
let pointerY = 0;
let hovering = false;
let pulseAt = -Infinity;
let influence = 0;

function setPointer(event: PointerEvent): void {
  const bounds = canvas.value?.getBoundingClientRect();
  if (!bounds) return;
  pointerX = event.clientX - bounds.left;
  pointerY = event.clientY - bounds.top;
}

function movePointer(event: PointerEvent): void {
  if (prefersReduced.value || paused.value || event.pointerType === 'touch') return;
  setPointer(event);
  hovering = true;
}

function pressPointer(event: PointerEvent): void {
  if (prefersReduced.value || paused.value) return;
  setPointer(event);
  pulseAt = performance.now();
}

function clearPointer(): void {
  hovering = false;
  pulseAt = -Infinity;
}

function togglePause(): void {
  paused.value = !paused.value;
  syncAnimation();
}

function draw(now: number): void {
  if (!ctx || !width || !height) return;

  const still = prefersReduced.value || paused.value;
  const elapsed = still ? 1.2 : Math.max(0, (now - mountedAt) * 0.001);
  // Smooth liftoff radial bloom during the first 1.1s on page entrance
  const bloomT = Math.min(1, elapsed / 1.1);
  const bloom = 1 - Math.pow(1 - bloomT, 3);
  const time = still ? 0.4 : elapsed;

  const pulse = still ? 0 : Math.max(0, 1 - (now - pulseAt) / 900);
  influence += ((hovering && !still ? 1 : 0) - influence) * 0.14;
  const force = Math.max(influence, pulse);
  const interactRadius = Math.min(width * 0.24, 210);

  const palette = props.dark ? palettes.dark : palettes.light;
  const ambientColor = props.dark ? 'rgba(198, 208, 224, 0.34)' : 'rgba(130, 140, 156, 0.34)';
  const minDim = Math.min(width, height);
  const scrollShift = props.scrollProgress || 0;

  // Sweep focus sits toward the right-center matching antigravity.google hero framing
  const centerX = props.variant === 'closing' ? width * 0.5 : width * 0.72;
  const centerY =
    (props.variant === 'closing' ? height * 0.52 : height * 0.56) - scrollShift * 56;
  const ringScale = minDim * (0.72 + scrollShift * 0.22) * (0.86 + bloom * 0.14);

  ctx.clearRect(0, 0, width, height);
  ctx.lineCap = 'round';

  for (const p of particles) {
    let x: number;
    let y: number;
    let angle: number;
    let alpha: number;

    if (p.isAmbient) {
      x = p.ambientX * width + Math.sin(time * 0.35 + p.driftPhase) * 14 * p.depth;
      y =
        p.ambientY * height +
        Math.cos(time * 0.28 + p.driftPhase) * 10 * p.depth -
        scrollShift * 36 * p.depth;
      angle = p.baseAngle + time * 0.12;
      alpha = (0.18 + p.depth * 0.28) * bloom;
    } else {
      const a = p.baseAngle + time * p.angularSpeed;
      const radialWave = Math.sin(time * 0.65 + p.driftPhase) * 0.035;
      const rx = (p.baseRadius + p.radialSpread + radialWave) * ringScale * 1.18;
      const ry = (p.baseRadius + p.radialSpread - radialWave) * ringScale * 0.96;
      x = centerX + Math.cos(a) * rx;
      y = centerY + Math.sin(a) * ry;
      // Tangent directional orientation so dashes sweep gracefully along orbital vectors
      angle = Math.atan2(Math.cos(a) * ry, -Math.sin(a) * rx);

      // Keep center headline zone crisp and legible while letting right sweep shine vividly
      const centerDist = Math.hypot((x - width * 0.5) / (width * 0.32), (y - height * 0.48) / (height * 0.3));
      const headlineClearance =
        props.variant === 'hero' ? Math.min(1, Math.max(0.14, (centerDist - 0.55) / 0.75)) : 0.75;
      alpha = (0.38 + p.depth * 0.56) * headlineClearance * bloom;
    }

    if (force > 0.01) {
      const dx = x + p.ox - pointerX;
      const dy = y + p.oy - pointerY;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.1 && dist < interactRadius) {
        const push = Math.pow(1 - dist / interactRadius, 2) * force * 34 * p.depth;
        p.vx += (dx / dist) * push * 0.18;
        p.vy += (dy / dist) * push * 0.18;
      }
    }

    p.vx *= 0.84;
    p.vy *= 0.84;
    p.ox = (p.ox + p.vx) * 0.9;
    p.oy = (p.oy + p.vy) * 0.9;

    const fx = x + p.ox;
    const fy = y + p.oy;
    if (fx < -24 || fx > width + 24 || fy < -24 || fy > height + 24) continue;

    const len = p.dashLen * (0.75 + p.depth * 0.45);
    const half = len * 0.5;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    ctx.strokeStyle = p.isAmbient ? ambientColor : palette[p.colorIdx];
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.lineWidth = p.size;
    ctx.beginPath();
    ctx.moveTo(fx - cos * half, fy - sin * half);
    ctx.lineTo(fx + cos * half, fy + sin * half);
    ctx.stroke();
  }

  if (pulse > 0) {
    ctx.strokeStyle = palette[0];
    ctx.globalAlpha = pulse * 0.22;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(pointerX, pointerY, (1 - pulse) * interactRadius * 1.1, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.globalAlpha = 1;
}

function animate(now: number): void {
  if (now - lastDraw >= 1000 / 48) {
    draw(now);
    lastDraw = now;
  }
  frame = requestAnimationFrame(animate);
}

function syncAnimation(): void {
  cancelAnimationFrame(frame);
  prefersReduced.value = Boolean(reducedMotion?.matches);
  if (!visible || prefersReduced.value || paused.value) clearPointer();
  draw(performance.now());
  if (visible && !prefersReduced.value && !paused.value) {
    frame = requestAnimationFrame(animate);
  }
}

function resize(): void {
  const element = canvas.value;
  if (!element || !ctx) return;
  width = element.clientWidth;
  height = element.clientHeight;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  element.width = Math.round(width * ratio);
  element.height = Math.round(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  draw(performance.now());
}

watch(
  () => [props.dark, props.scrollProgress],
  () => draw(performance.now())
);

onMounted(() => {
  mountedAt = performance.now();
  const element = canvas.value;
  ctx = element?.getContext('2d') ?? null;
  if (!element || !ctx) return;
  prefersReduced.value = Boolean(reducedMotion?.matches);
  resize();

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(element);
  }
  if (typeof IntersectionObserver !== 'undefined') {
    visibilityObserver = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      syncAnimation();
    });
    visibilityObserver.observe(element);
  }
  reducedMotion?.addEventListener('change', syncAnimation);
  syncAnimation();
});

onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  resizeObserver?.disconnect();
  visibilityObserver?.disconnect();
  reducedMotion?.removeEventListener('change', syncAnimation);
});
</script>

<style scoped>
.bm-ag-field-wrap {
  position: absolute;
  inset: 0;
  overflow: hidden;
}

.bm-hero-signal-field {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
}

.bm-field-pause {
  position: absolute;
  right: clamp(16px, 2.5vw, 32px);
  bottom: clamp(16px, 2.5vw, 28px);
  z-index: 4;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid var(--bm-divider);
  border-radius: 9999px;
  background: color-mix(in srgb, var(--bm-bg) 88%, transparent);
  color: var(--bm-text-muted);
  font-family: var(--font-display);
  font-size: 12px;
  font-weight: 500;
  transition: border-color 160ms ease, color 160ms ease, background-color 160ms ease;
}

.bm-field-pause:hover {
  border-color: var(--bm-control-border);
  color: var(--bm-text);
  background: var(--bm-bg);
}

.bm-field-pause__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #34a853;
}

.bm-field-pause__dot--paused {
  background: var(--bm-text-muted);
}

.bm-ag-field-wrap--compact .bm-field-pause {
  display: none;
}
</style>
