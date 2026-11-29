<template>
  <div class="bm-ag-field-wrap" :class="{ 'bm-ag-field-wrap--compact': variant === 'closing' }">
    <canvas ref="canvas" class="bm-hero-signal-field" aria-hidden="true" />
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

interface FieldParticle {
  nx: number;
  ny: number;
  baseAngle: number;
  phase: number;
  driftSpeed: number;
  driftAmp: number;
  size: number;
  baseLen: number;
  depth: number;
  ringNoise: number;
  ox: number;
  oy: number;
  vx: number;
  vy: number;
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

// Angular spectrum stops mirroring antigravity.google magnetic field halo
const lightStops: Array<[number, number, number]> = [
  [66, 133, 244],  // Cobalt blue
  [94, 106, 210],  // Indigo
  [147, 83, 211],  // Violet
  [234, 67, 53],   // Coral red
  [245, 158, 11],  // Warm amber
  [52, 168, 83]    // Emerald
];

const darkStops: Array<[number, number, number]> = [
  [138, 180, 248],
  [154, 165, 255],
  [197, 138, 249],
  [242, 139, 130],
  [253, 214, 99],
  [129, 201, 149]
];

function seeded(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function sampleSpectrum(
  t: number,
  stops: Array<[number, number, number]>
): [number, number, number] {
  const wrapped = ((t % 1) + 1) % 1;
  const scaled = wrapped * stops.length;
  const i0 = Math.floor(scaled) % stops.length;
  const i1 = (i0 + 1) % stops.length;
  const frac = scaled - Math.floor(scaled);
  const c0 = stops[i0];
  const c1 = stops[i1];
  return [
    Math.round(c0[0] + (c1[0] - c0[0]) * frac),
    Math.round(c0[1] + (c1[1] - c0[1]) * frac),
    Math.round(c0[2] + (c1[2] - c0[2]) * frac)
  ];
}

// Evenly distributed jittered grid across 100% of the viewport so particles feel crisp & airy with zero clumping
const cols = props.variant === 'closing' ? 22 : 30;
const rows = props.variant === 'closing' ? 12 : 20;
const particles: FieldParticle[] = [];
for (let r = 0; r < rows; r += 1) {
  for (let c = 0; c < cols; c += 1) {
    const idx = r * cols + c + 1;
    const jx = (seeded(idx * 5 + 1) - 0.5) * 0.86;
    const jy = (seeded(idx * 5 + 2) - 0.5) * 0.86;
    const s3 = seeded(idx * 5 + 3);
    const s4 = seeded(idx * 5 + 4);
    const s5 = seeded(idx * 5 + 5);
    particles.push({
      nx: (c + 0.5 + jx) / cols,
      ny: (r + 0.5 + jy) / rows,
      baseAngle: s3 * Math.PI * 2,
      phase: s4 * Math.PI * 2,
      driftSpeed: 0.45 + s5 * 0.65,
      driftAmp: 5 + s3 * 9,
      size: 1.05 + s4 * 1.15,
      baseLen: 1.8 + s5 * 2.8,
      depth: 0.5 + s3 * 0.75,
      ringNoise: (s4 - 0.5) * 0.26,
      ox: 0,
      oy: 0,
      vx: 0,
      vy: 0
    });
  }
}

let ctx: CanvasRenderingContext2D | null = null;
let resizeObserver: ResizeObserver | undefined;
let visibilityObserver: IntersectionObserver | undefined;
let frame = 0;
let lastDraw = -Infinity;
let mountedAt = 0;
let visible = true;
let width = 0;
let height = 0;

// Smooth-lerped gravitational attractor: drifts gracefully on idle, springs smoothly toward cursor anywhere in hero
let pointerActive = false;
let targetX = 0;
let targetY = 0;
let attractorX = 0;
let attractorY = 0;
let pulseAt = -Infinity;
let pulseX = 0;
let pulseY = 0;

function onWindowPointerMove(event: PointerEvent): void {
  if (prefersReduced.value || paused.value || event.pointerType === 'touch') return;
  const el = canvas.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom
  ) {
    targetX = event.clientX - rect.left;
    targetY = event.clientY - rect.top;
    pointerActive = true;
  } else {
    pointerActive = false;
  }
}

function onWindowPointerDown(event: PointerEvent): void {
  if (prefersReduced.value || paused.value) return;
  const el = canvas.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom
  ) {
    pulseX = event.clientX - rect.left;
    pulseY = event.clientY - rect.top;
    targetX = pulseX;
    targetY = pulseY;
    pointerActive = true;
    pulseAt = performance.now();
  }
}

function togglePause(): void {
  paused.value = !paused.value;
  syncAnimation();
}

function draw(now: number): void {
  if (!ctx || !width || !height) return;

  const still = prefersReduced.value || paused.value;
  const elapsed = still ? 2.2 : Math.max(0, (now - mountedAt) * 0.001);
  // Smooth page-open radial liftoff bloom (0s -> 1.6s)
  const bloomT = Math.min(1, elapsed / 1.6);
  const bloom = 1 - Math.pow(1 - bloomT, 3);
  const time = still ? 0.6 : elapsed;
  const scrollShift = props.scrollProgress || 0;

  // Idle figure-8 gravitational orbit sitting across the right arc (just like antigravity.google)
  const idleX =
    props.variant === 'closing'
      ? width * (0.5 + Math.sin(time * 0.28) * 0.22)
      : width * (0.74 + Math.cos(time * 0.32) * 0.14);
  const idleY =
    props.variant === 'closing'
      ? height * (0.52 + Math.cos(time * 0.24) * 0.14)
      : height * (0.54 + Math.sin(time * 0.42) * 0.16) - scrollShift * 40;

  const destX = pointerActive && !still ? targetX : idleX;
  const destY = pointerActive && !still ? targetY : idleY;

  if (attractorX === 0 && attractorY === 0) {
    attractorX = destX;
    attractorY = destY;
  } else if (!still) {
    // Silky weightless spring-lerp follow
    const ease = pointerActive ? 0.075 : 0.028;
    attractorX += (destX - attractorX) * ease;
    attractorY += (destY - attractorY) * ease;
  }

  const minDim = Math.min(width, height);
  // Hollow magnetic ring radius that expands gently during page-open bloom & scroll liftoff
  const ringRadius = minDim * (0.29 + scrollShift * 0.12) * (0.65 + bloom * 0.35);
  const ringBand = minDim * 0.23;
  const innerPocket = ringRadius * 0.42;

  const pulse = still ? 0 : Math.max(0, 1 - (now - pulseAt) / 900);
  const pulseRadius = (1 - pulse) * minDim * 0.48;

  const stops = props.dark ? darkStops : lightStops;
  const baseRgb = props.dark ? [210, 218, 232] : [28, 32, 38];

  ctx.clearRect(0, 0, width, height);
  ctx.lineCap = 'round';

  for (const p of particles) {
    // Organic zero-gravity floating position
    const bx =
      p.nx * width +
      Math.sin(time * p.driftSpeed + p.phase) * p.driftAmp * p.depth;
    const by =
      p.ny * height +
      Math.cos(time * (p.driftSpeed * 0.85) + p.phase) * (p.driftAmp * 0.8) * p.depth -
      scrollShift * 48 * p.depth;

    const dx = bx - attractorX;
    const dy = by - attractorY;
    const dist = Math.hypot(dx, dy);
    const dirAngle = Math.atan2(dy, dx);

    // Organic wobble around the magnetic ring perimeter
    const organicRadius =
      ringRadius * (1 + Math.sin(dirAngle * 3 + time * 0.9) * 0.09 + p.ringNoise);
    const bandDist = Math.abs(dist - organicRadius);
    const haloEnergy = Math.max(0, 1 - bandDist / ringBand);
    const smoothHalo = haloEnergy * haloEnergy * (3 - 2 * haloEnergy);

    // Gentle weightless push away from the inner cursor core (creates clean breathing pocket)
    if (!still && dist > 1 && dist < organicRadius * 1.15) {
      const pushFactor =
        dist < innerPocket
          ? (1 - dist / innerPocket) * 28
          : smoothHalo * 12;
      const desiredOx = (dx / dist) * pushFactor * p.depth;
      const desiredOy = (dy / dist) * pushFactor * p.depth;
      p.vx += (desiredOx - p.ox) * 0.12;
      p.vy += (desiredOy - p.oy) * 0.12;
    } else if (!still) {
      p.vx += (0 - p.ox) * 0.08;
      p.vy += (0 - p.oy) * 0.08;
    }

    // Click ripple impulse
    if (pulse > 0.01) {
      const rdx = bx - pulseX;
      const rdy = by - pulseY;
      const rdist = Math.hypot(rdx, rdy);
      if (rdist > 1 && Math.abs(rdist - pulseRadius) < 42) {
        const wave = (1 - Math.abs(rdist - pulseRadius) / 42) * pulse * 14;
        p.vx += (rdx / rdist) * wave;
        p.vy += (rdy / rdist) * wave;
      }
    }

    p.vx *= 0.8;
    p.vy *= 0.8;
    p.ox += p.vx;
    p.oy += p.vy;

    const fx = bx + p.ox;
    const fy = by + p.oy;
    if (fx < -20 || fx > width + 20 || fy < -20 || fy > height + 20) continue;

    // Orient radially along magnetic field lines inside the halo, calm gentle tilt outside
    const radialAngle = dirAngle + Math.sin(time * 0.7 + p.phase) * 0.18;
    const idleAngle = p.baseAngle + Math.sin(time * 0.4 + p.phase) * 0.35;
    // Shortest angular interpolation
    let angleDiff = radialAngle - idleAngle;
    while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
    while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
    const finalAngle = idleAngle + angleDiff * smoothHalo;

    // Length & stroke weight grow crisply inside the magnetic halo ring
    const len = (p.baseLen + smoothHalo * (6.5 + p.depth * 3.8)) * (0.7 + bloom * 0.3);
    const strokeW = p.size + smoothHalo * 1.15;

    // Color transitions smoothly from crisp dark neutral specks to multi-spectrum Google palette inside the halo
    const colorBlend = Math.min(1, smoothHalo * 1.25);
    const specT = (dirAngle / (Math.PI * 2) + 0.62 + time * 0.03) % 1;
    const specRgb = sampleSpectrum(specT, stops);
    const r = Math.round(baseRgb[0] + (specRgb[0] - baseRgb[0]) * colorBlend);
    const g = Math.round(baseRgb[1] + (specRgb[1] - baseRgb[1]) * colorBlend);
    const b = Math.round(baseRgb[2] + (specRgb[2] - baseRgb[2]) * colorBlend);

    // Subtle soft clearance over the exact headline center so typography stays razor-sharp
    let centerMask = 1;
    if (props.variant === 'hero') {
      const hdx = (fx - width * 0.5) / (width * 0.28);
      const hdy = (fy - height * 0.47) / (height * 0.24);
      const hDist = Math.hypot(hdx, hdy);
      if (hDist < 1) {
        centerMask = 0.22 + hDist * 0.78;
      }
    }

    // Inner pocket softly fades specks immediately under the pointer tip
    const pocketFade =
      dist < innerPocket ? 0.18 + (dist / innerPocket) * 0.82 : 1;

    const baseAlpha = 0.26 + p.depth * 0.26;
    const haloAlpha = 0.55 + smoothHalo * 0.42;
    const finalAlpha =
      (baseAlpha + (haloAlpha - baseAlpha) * smoothHalo) *
      centerMask *
      pocketFade *
      bloom;

    const half = len * 0.5;
    const cos = Math.cos(finalAngle);
    const sin = Math.sin(finalAngle);

    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(1, finalAlpha).toFixed(3)})`;
    ctx.lineWidth = strokeW;
    ctx.beginPath();
    ctx.moveTo(fx - cos * half, fy - sin * half);
    ctx.lineTo(fx + cos * half, fy + sin * half);
    ctx.stroke();
  }

  ctx.globalAlpha = 1;
}

function animate(now: number): void {
  if (now - lastDraw >= 1000 / 60) {
    draw(now);
    lastDraw = now;
  }
  frame = requestAnimationFrame(animate);
}

function syncAnimation(): void {
  cancelAnimationFrame(frame);
  prefersReduced.value = Boolean(reducedMotion?.matches);
  if (!visible || prefersReduced.value || paused.value) {
    pointerActive = false;
  }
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
  if (attractorX === 0 && attractorY === 0) {
    attractorX = width * (props.variant === 'closing' ? 0.5 : 0.74);
    attractorY = height * 0.54;
  }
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

  window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
  window.addEventListener('pointerdown', onWindowPointerDown, { passive: true });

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
  window.removeEventListener('pointermove', onWindowPointerMove);
  window.removeEventListener('pointerdown', onWindowPointerDown);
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
  pointer-events: none;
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
  pointer-events: auto;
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
