<template>
  <div class="bm-ag-field-wrap" :class="{ 'bm-ag-field-wrap--compact': variant === 'closing' }">
    <canvas ref="canvas" class="bm-hero-signal-field" aria-hidden="true" />
    <button
      v-if="showControls && !prefersReduced"
      type="button"
      class="bm-field-pause"
      :aria-pressed="paused"
      :aria-label="paused ? 'Resume background radial bar motion' : 'Pause background radial bar motion'"
      @click="togglePause"
    >
      <span class="bm-field-pause__dot" :class="{ 'bm-field-pause__dot--paused': paused }" aria-hidden="true"></span>
      <span>{{ paused ? 'Resume motion' : 'Pause motion' }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

interface RadialBar {
  index: number;
  baseAngle: number;
  colorIndex: number;
  baseHeight: number;
  shade: number;
  phase: number;
  speed: number;
  currentLen: number;
}

interface AmbientTick {
  nx: number;
  ny: number;
  len: number;
  alpha: number;
  phase: number;
  speed: number;
  driftAmp: number;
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

// Curated 5-color editorial metric palette matching the radial equalizer reference
// 0: Sky/Cobalt Blue, 1: Deep Indigo, 2: Coral Red, 3: Warm Golden Amber, 4: Emerald Green
const lightPalette: Array<[number, number, number]> = [
  [82, 136, 224],  // Cobalt sky blue
  [86, 98, 168],   // Deep indigo
  [217, 91, 78],   // Coral red
  [234, 189, 64],  // Warm golden amber
  [64, 160, 108]   // Emerald green
];

const darkPalette: Array<[number, number, number]> = [
  [126, 174, 248],
  [142, 152, 232],
  [242, 128, 118],
  [247, 206, 92],
  [102, 204, 144]
];

// Rhythmic multi-bar color bands around the 360-degree radial equalizer
const clusterSequence = [
  0, 1, 2, 3, 4, 3, 0, 2, 1, 3, 4, 3, 2, 1, 3, 0, 1, 2
];

function seeded(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// 1. Build radial equalizer bars (126 hero bars, 96 closing bars)
const barCount = props.variant === 'closing' ? 96 : 126;
const radialBars: RadialBar[] = [];

for (let i = 0; i < barCount; i += 1) {
  const baseAngle = (i / barCount) * Math.PI * 2 - Math.PI * 0.5;
  const clusterPos = (i / barCount) * clusterSequence.length;
  const clusterIdx = Math.floor(clusterPos) % clusterSequence.length;
  const colorIndex = clusterSequence[clusterIdx];

  const s1 = seeded(i * 17 + 1);
  const s2 = seeded(i * 17 + 2);
  const s3 = seeded(i * 17 + 3);

  // Sculptural multi-peak profile matching crisp audio/metric equalizer clusters
  const macroWave =
    0.52 +
    0.26 * Math.sin(baseAngle * 4 + 0.5) +
    0.22 * Math.cos(baseAngle * 7 - 0.9);
  const localJitter = 0.62 + s1 * 0.68;
  const baseHeight = Math.max(0.22, Math.min(1.18, macroWave * localJitter));

  radialBars.push({
    index: i,
    baseAngle,
    colorIndex,
    baseHeight,
    shade: (s2 - 0.5) * 18,
    phase: s3 * Math.PI * 2,
    speed: 1.15 + s2 * 0.95,
    currentLen: 0
  });
}

// 2. Build sparse minimalist ambient vertical micro-ticks across the canvas
const tickCount = props.variant === 'closing' ? 28 : 54;
const ambientTicks: AmbientTick[] = [];

for (let i = 0; i < tickCount; i += 1) {
  const cols = props.variant === 'closing' ? 7 : 9;
  const rows = Math.ceil(tickCount / cols);
  const r = Math.floor(i / cols);
  const c = i % cols;
  const jx = (seeded(i * 23 + 1) - 0.5) * 0.82;
  const jy = (seeded(i * 23 + 2) - 0.5) * 0.82;
  const s3 = seeded(i * 23 + 3);
  const s4 = seeded(i * 23 + 4);

  ambientTicks.push({
    nx: Math.max(0.02, Math.min(0.98, (c + 0.5 + jx) / cols)),
    ny: Math.max(0.04, Math.min(0.96, (r + 0.5 + jy) / rows)),
    len: 7 + s3 * 5,
    alpha: 0.22 + s4 * 0.34,
    phase: s3 * Math.PI * 2,
    speed: 0.35 + s4 * 0.45,
    driftAmp: 3.5 + s3 * 5.5
  });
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

let pointerActive = false;
let targetX = 0;
let targetY = 0;
let ringX = 0;
let ringY = 0;
let ringVx = 0;
let ringVy = 0;
let pulseAt = -Infinity;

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
    targetX = event.clientX - rect.left;
    targetY = event.clientY - rect.top;
    pointerActive = true;
    pulseAt = performance.now();
  }
}

function togglePause(): void {
  paused.value = !paused.value;
  syncAnimation();
}

function headlineClearance(x: number, y: number): number {
  if (props.variant !== 'hero') {
    const cdx = (x - width * 0.5) / (width * 0.24);
    const cdy = (y - height * 0.5) / (height * 0.28);
    const d = Math.hypot(cdx, cdy);
    return d < 1 ? 0.12 + d * d * 0.88 : 1;
  }
  const hdx = (x - width * 0.48) / (width * 0.27);
  const hdy = (y - height * 0.5) / (height * 0.28);
  const hDist = Math.hypot(hdx, hdy);
  if (hDist < 1) {
    return 0.08 + Math.pow(hDist, 2.2) * 0.92;
  }
  return 1;
}

function draw(now: number): void {
  if (!ctx || !width || !height) return;

  const still = prefersReduced.value || paused.value;
  const elapsed = still ? 2.4 : Math.max(0, (now - mountedAt) * 0.001);
  const bloomT = Math.min(1, elapsed / 1.45);
  const bloom = 1 - Math.pow(1 - bloomT, 3);
  const time = still ? 0.35 : elapsed;
  const scrollShift = props.scrollProgress || 0;

  // Idle center matches the reference composition (right-side circular radial bar ring)
  const restX =
    props.variant === 'closing'
      ? width * (0.76 + Math.cos(time * 0.25) * 0.03)
      : width < 760
        ? width * 0.5
        : width * 0.745 + Math.cos(time * 0.32) * 14;
  const restY =
    props.variant === 'closing'
      ? height * 0.52
      : height * 0.555 + Math.sin(time * 0.38) * 10 - scrollShift * 42;

  const destX = pointerActive && !still ? targetX : restX;
  const destY = pointerActive && !still ? targetY : restY;

  if (ringX === 0 && ringY === 0) {
    ringX = destX;
    ringY = destY;
  } else if (still) {
    ringX = restX;
    ringY = restY;
    ringVx = 0;
    ringVy = 0;
  } else {
    const ease = pointerActive ? 0.072 : 0.028;
    const prevX = ringX;
    const prevY = ringY;
    ringX += (destX - ringX) * ease;
    ringY += (destY - ringY) * ease;
    ringVx = ringVx * 0.8 + (ringX - prevX) * 0.2;
    ringVy = ringVy * 0.8 + (ringY - prevY) * 0.2;
  }

  const minDim = Math.min(width, height);
  const scrollScale = 1 + scrollShift * 0.14;
  const innerR =
    Math.min(minDim * (props.variant === 'closing' ? 0.24 : 0.285), width < 760 ? 116 : 164) *
    (0.78 + bloom * 0.22) *
    scrollScale;
  const maxBarReach =
    Math.min(minDim * (props.variant === 'closing' ? 0.14 : 0.175), width < 760 ? 64 : 104) *
    scrollScale;

  const pulseAge = still ? 99 : (now - pulseAt) * 0.001;
  const pulseEnergy = pulseAge >= 0 && pulseAge < 0.85 ? Math.pow(1 - pulseAge / 0.85, 2) : 0;

  const palette = props.dark ? darkPalette : lightPalette;
  const tickRgb = props.dark ? [168, 180, 204] : [104, 114, 128];
  const scrollFade = Math.max(0.35, 1 - scrollShift * 0.55);

  ctx.clearRect(0, 0, width, height);

  // Layer 1: Minimalist ambient vertical micro-ticks scattered across the white/dark canvas
  ctx.lineCap = 'round';
  ctx.lineWidth = 1.25;
  for (const tick of ambientTicks) {
    const tx = tick.nx * width;
    const ty =
      tick.ny * height +
      Math.sin(time * tick.speed + tick.phase) * tick.driftAmp -
      scrollShift * 26;

    // Keep the inside of the radial equalizer ring pure white / clean negative space
    const distFromRing = Math.hypot(tx - ringX, ty - ringY);
    if (distFromRing < innerR + maxBarReach * 0.92) continue;

    const mask = headlineClearance(tx, ty);
    if (mask < 0.16) continue;

    const a = tick.alpha * mask * bloom * scrollFade;
    if (a < 0.02) continue;

    ctx.strokeStyle = `rgba(${tickRgb[0]}, ${tickRgb[1]}, ${tickRgb[2]}, ${a.toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(tx, ty - tick.len * 0.5);
    ctx.lineTo(tx, ty + tick.len * 0.5);
    ctx.stroke();
  }

  // Layer 2: Signature Radial Equalizer / Bar-Pulse Ring
  const slowSpin = still ? 0 : time * 0.045;
  const barWidth = width < 760 ? 2.3 : 3.1;
  const velMag = Math.min(18, Math.hypot(ringVx, ringVy));
  const velAngle = Math.atan2(ringVy, ringVx);

  ctx.lineCap = 'butt';
  ctx.lineWidth = barWidth;

  for (const bar of radialBars) {
    const angle = bar.baseAngle + slowSpin;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    // Clockwise radial bloom stagger on page open
    const orderNorm = bar.index / barCount;
    const barBloom = smoothstep(orderNorm * 0.42, orderNorm * 0.42 + 0.52, bloomT);

    // Subtle live equalizer breathing + directional pointer momentum stretch + click burst
    const breathe =
      0.86 +
      0.14 * Math.sin(time * bar.speed + bar.phase) +
      0.08 * Math.cos(time * 0.7 - bar.baseAngle * 3);
    const dirBoost =
      velMag > 0.4 ? Math.max(0, Math.cos(angle - velAngle)) * (velMag / 18) * 0.32 : 0;
    const clickBoost =
      pulseEnergy > 0
        ? pulseEnergy * (0.38 + 0.22 * Math.sin(bar.baseAngle * 6 + pulseAge * 14))
        : 0;

    // Sample midpoint for smooth headline clearance fade on the left edge facing hero copy
    const sampleX = ringX + cosA * (innerR + maxBarReach * 0.45);
    const sampleY = ringY + sinA * (innerR + maxBarReach * 0.45);
    const clear = headlineClearance(sampleX, sampleY);

    const targetLen =
      maxBarReach *
      bar.baseHeight *
      (breathe + dirBoost + clickBoost) *
      (0.32 + clear * 0.68) *
      barBloom;

    if (still || bar.currentLen === 0) {
      bar.currentLen = targetLen;
    } else {
      bar.currentLen += (targetLen - bar.currentLen) * 0.16;
    }

    const len = Math.max(2, bar.currentLen);
    const x0 = ringX + cosA * innerR;
    const y0 = ringY + sinA * innerR;
    const x1 = ringX + cosA * (innerR + len);
    const y1 = ringY + sinA * (innerR + len);

    const baseRgb = palette[bar.colorIndex];
    const r = Math.max(0, Math.min(255, Math.round(baseRgb[0] + bar.shade)));
    const g = Math.max(0, Math.min(255, Math.round(baseRgb[1] + bar.shade)));
    const b = Math.max(0, Math.min(255, Math.round(baseRgb[2] + bar.shade)));

    // Smooth opacity taper on the left edge facing the hero title (exact reference feel)
    const alpha = Math.min(1, (0.06 + clear * 0.92) * barBloom * scrollFade);
    if (alpha < 0.03) continue;

    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  // Subtle concentric click shockwave expanding outward from the radial ring
  if (pulseEnergy > 0.02) {
    const waveR = innerR + (1 - pulseEnergy) * maxBarReach * 1.65;
    ctx.strokeStyle = `rgba(66, 133, 244, ${(pulseEnergy * 0.24).toFixed(3)})`;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(ringX, ringY, waveR, 0, Math.PI * 2);
    ctx.stroke();
  }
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
  if (ringX === 0 && ringY === 0) {
    ringX = width < 760 ? width * 0.5 : width * 0.745;
    ringY = height * 0.555;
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
