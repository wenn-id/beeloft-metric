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

type GlyphKind = 'crosshair' | 'ring' | 'chevron' | 'sparkline';

interface GlyphParticle {
  nx: number;
  ny: number;
  kind: GlyphKind;
  baseAngle: number;
  phase: number;
  driftSpeed: number;
  driftAmp: number;
  scale: number;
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

// Google-inspired telemetry spectrum stops for Data-Lens illumination
const lightStops: Array<[number, number, number]> = [
  [66, 133, 244],  // Cobalt blue
  [52, 168, 83],   // Emerald
  [245, 158, 11],  // Amber gold
  [234, 67, 53],   // Coral red
  [139, 92, 246]   // Vivid violet
];

const darkStops: Array<[number, number, number]> = [
  [138, 180, 248],
  [129, 201, 149],
  [253, 214, 99],
  [242, 139, 130],
  [197, 138, 249]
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

// Balanced telemetry glyph mix: crosshairs (+), hollow peak rings (o), chevrons (^), mini-sparklines
const glyphDistribution: GlyphKind[] = [
  'crosshair',
  'ring',
  'crosshair',
  'chevron',
  'sparkline',
  'ring',
  'crosshair',
  'chevron',
  'sparkline'
];

const cols = props.variant === 'closing' ? 14 : 19;
const rows = props.variant === 'closing' ? 8 : 12;
const particles: GlyphParticle[] = [];

for (let r = 0; r < rows; r += 1) {
  for (let c = 0; c < cols; c += 1) {
    const idx = r * cols + c + 1;
    const jx = (seeded(idx * 7 + 1) - 0.5) * 0.78;
    const jy = (seeded(idx * 7 + 2) - 0.5) * 0.78;
    const s3 = seeded(idx * 7 + 3);
    const s4 = seeded(idx * 7 + 4);
    const s5 = seeded(idx * 7 + 5);
    const kind = glyphDistribution[Math.floor(s3 * glyphDistribution.length)];
    particles.push({
      nx: (c + 0.5 + jx) / cols,
      ny: (r + 0.5 + jy) / rows,
      kind,
      baseAngle: (s4 - 0.5) * 0.7,
      phase: s5 * Math.PI * 2,
      driftSpeed: 0.35 + s4 * 0.5,
      driftAmp: 4.5 + s3 * 7.5,
      scale: 0.82 + s5 * 0.42,
      depth: 0.55 + s3 * 0.65,
      ringNoise: (s4 - 0.5) * 0.2,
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

function drawGlyph(
  c: CanvasRenderingContext2D,
  kind: GlyphKind,
  x: number,
  y: number,
  angle: number,
  scale: number,
  lineWidth: number,
  strokeStyle: string
): void {
  c.save();
  c.translate(x, y);
  if (angle !== 0) c.rotate(angle);
  c.strokeStyle = strokeStyle;
  c.lineWidth = lineWidth;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.beginPath();

  if (kind === 'crosshair') {
    const arm = 4.6 * scale;
    c.moveTo(-arm, 0);
    c.lineTo(arm, 0);
    c.moveTo(0, -arm);
    c.lineTo(0, arm);
  } else if (kind === 'ring') {
    c.arc(0, 0, 3.8 * scale, 0, Math.PI * 2);
  } else if (kind === 'chevron') {
    const w = 4.1 * scale;
    const h = 2.6 * scale;
    c.moveTo(-w, h);
    c.lineTo(0, -h);
    c.lineTo(w, h);
  } else {
    // Crisp 4-point mini-sparkline trend glyph
    const s = scale;
    c.moveTo(-7.2 * s, 3.4 * s);
    c.lineTo(-2.4 * s, -2.2 * s);
    c.lineTo(1.8 * s, 1.4 * s);
    c.lineTo(7.2 * s, -4.2 * s);
  }

  c.stroke();
  c.restore();
}

function draw(now: number): void {
  if (!ctx || !width || !height) return;

  const still = prefersReduced.value || paused.value;
  const elapsed = still ? 2.2 : Math.max(0, (now - mountedAt) * 0.001);
  // Smooth page-open radial liftoff bloom (0s -> 1.5s)
  const bloomT = Math.min(1, elapsed / 1.5);
  const bloom = 1 - Math.pow(1 - bloomT, 3);
  const time = still ? 0.5 : elapsed;
  const scrollShift = props.scrollProgress || 0;

  // Idle inspection lens floats gently across the right/center-right arc
  const idleX =
    props.variant === 'closing'
      ? width * (0.5 + Math.sin(time * 0.25) * 0.2)
      : width * (0.68 + Math.cos(time * 0.28) * 0.14);
  const idleY =
    props.variant === 'closing'
      ? height * (0.52 + Math.cos(time * 0.22) * 0.12)
      : height * (0.52 + Math.sin(time * 0.36) * 0.14) - scrollShift * 40;

  const destX = pointerActive && !still ? targetX : idleX;
  const destY = pointerActive && !still ? targetY : idleY;

  if (attractorX === 0 && attractorY === 0) {
    attractorX = destX;
    attractorY = destY;
  } else if (!still) {
    const ease = pointerActive ? 0.075 : 0.025;
    attractorX += (destX - attractorX) * ease;
    attractorY += (destY - attractorY) * ease;
  }

  const minDim = Math.min(width, height);
  const lensRadius = minDim * (0.31 + scrollShift * 0.11) * (0.68 + bloom * 0.32);
  const lensBand = minDim * 0.22;
  const innerPocket = lensRadius * 0.44;

  const pulse = still ? 0 : Math.max(0, 1 - (now - pulseAt) / 920);
  const pulseRadius = (1 - pulse) * minDim * 0.5;

  const stops = props.dark ? darkStops : lightStops;
  const baseRgb = props.dark ? [174, 186, 206] : [102, 112, 128];

  ctx.clearRect(0, 0, width, height);

  // Subtle translucent Data-Lens rim aura matching Option 3 inspection lens feel
  const rimGrad = ctx.createRadialGradient(
    attractorX,
    attractorY,
    Math.max(1, lensRadius - lensBand * 0.7),
    attractorX,
    attractorY,
    lensRadius + lensBand * 0.7
  );
  const auraAlpha = (props.dark ? 0.12 : 0.075) * bloom;
  rimGrad.addColorStop(0, 'rgba(66, 133, 244, 0)');
  rimGrad.addColorStop(0.5, `rgba(66, 133, 244, ${auraAlpha.toFixed(3)})`);
  rimGrad.addColorStop(1, 'rgba(66, 133, 244, 0)');
  ctx.fillStyle = rimGrad;
  ctx.beginPath();
  ctx.arc(attractorX, attractorY, lensRadius + lensBand * 0.7, 0, Math.PI * 2);
  ctx.fill();

  for (const p of particles) {
    const bx =
      p.nx * width +
      Math.sin(time * p.driftSpeed + p.phase) * p.driftAmp * p.depth;
    const by =
      p.ny * height +
      Math.cos(time * (p.driftSpeed * 0.85) + p.phase) * (p.driftAmp * 0.8) * p.depth -
      scrollShift * 44 * p.depth;

    const dx = bx - attractorX;
    const dy = by - attractorY;
    const dist = Math.hypot(dx, dy);
    const dirAngle = Math.atan2(dy, dx);

    const organicRadius =
      lensRadius * (1 + Math.sin(dirAngle * 3 + time * 0.8) * 0.07 + p.ringNoise);
    const bandDist = Math.abs(dist - organicRadius);
    const haloEnergy = Math.max(0, 1 - bandDist / lensBand);
    const smoothHalo = haloEnergy * haloEnergy * (3 - 2 * haloEnergy);

    // Click radar pulse briefly illuminates & nudges glyphs as the ring passes through them
    let pulseBoost = 0;
    if (pulse > 0.01) {
      const rdx = bx - pulseX;
      const rdy = by - pulseY;
      const rdist = Math.hypot(rdx, rdy);
      if (rdist > 1 && Math.abs(rdist - pulseRadius) < 46) {
        const wave = (1 - Math.abs(rdist - pulseRadius) / 46) * pulse;
        pulseBoost = wave;
        p.vx += (rdx / rdist) * wave * 12;
        p.vy += (rdy / rdist) * wave * 12;
      }
    }

    if (!still && dist > 1 && dist < organicRadius * 1.15) {
      const pushFactor =
        dist < innerPocket ? (1 - dist / innerPocket) * 24 : smoothHalo * 10;
      const desiredOx = (dx / dist) * pushFactor * p.depth;
      const desiredOy = (dy / dist) * pushFactor * p.depth;
      p.vx += (desiredOx - p.ox) * 0.11;
      p.vy += (desiredOy - p.oy) * 0.11;
    } else if (!still) {
      p.vx += (0 - p.ox) * 0.08;
      p.vy += (0 - p.oy) * 0.08;
    }

    p.vx *= 0.82;
    p.vy *= 0.82;
    p.ox += p.vx;
    p.oy += p.vy;

    const fx = bx + p.ox;
    const fy = by + p.oy;
    if (fx < -24 || fx > width + 24 || fy < -24 || fy > height + 24) continue;

    const lensStrength = Math.min(1, smoothHalo + pulseBoost * 0.75);

    // Keep centered hero headline & CTA pills ultra-clean & razor legible
    let centerMask = 1;
    if (props.variant === 'hero') {
      const hdx = (fx - width * 0.5) / (width * 0.29);
      const hdy = (fy - height * 0.47) / (height * 0.26);
      const hDist = Math.hypot(hdx, hdy);
      if (hDist < 1) {
        centerMask = 0.08 + hDist * hDist * 0.92;
      }
    }

    if (centerMask < 0.11) continue;

    // Color transitions from subtle neutral charcoal into vivid Google telemetry spectrum inside the Data-Lens
    const colorBlend = Math.min(1, lensStrength * 1.25);
    const specT = (dirAngle / (Math.PI * 2) + 0.7 + time * 0.025) % 1;
    const specRgb = sampleSpectrum(specT, stops);
    const r = Math.round(baseRgb[0] + (specRgb[0] - baseRgb[0]) * colorBlend);
    const g = Math.round(baseRgb[1] + (specRgb[1] - baseRgb[1]) * colorBlend);
    const b = Math.round(baseRgb[2] + (specRgb[2] - baseRgb[2]) * colorBlend);

    const pocketFade =
      dist < innerPocket ? 0.25 + (dist / innerPocket) * 0.75 : 1;

    const idleAlpha = 0.24 + p.depth * 0.18;
    const activeAlpha = 0.55 + lensStrength * 0.43;
    const finalAlpha =
      (idleAlpha + (activeAlpha - idleAlpha) * lensStrength) *
      centerMask *
      pocketFade *
      bloom;

    // Subtle orientation shift: chevrons align radially along lens arc; crosshairs stay crisp upright; sparklines tilt gently
    let glyphAngle = 0;
    if (p.kind === 'chevron') {
      glyphAngle = p.baseAngle + (dirAngle + Math.PI * 0.5 - p.baseAngle) * lensStrength;
    } else if (p.kind === 'sparkline') {
      glyphAngle = p.baseAngle * 0.5 + Math.sin(time * 0.5 + p.phase) * 0.18 + lensStrength * 0.22;
    }

    const glyphScale = p.scale * (0.92 + lensStrength * 0.28) * (0.8 + bloom * 0.2);
    const strokeW = (1.25 + lensStrength * 0.7) * (p.kind === 'ring' ? 1.15 : 1);

    drawGlyph(
      ctx,
      p.kind,
      fx,
      fy,
      glyphAngle,
      glyphScale,
      strokeW,
      `rgba(${r}, ${g}, ${b}, ${Math.min(1, finalAlpha).toFixed(3)})`
    );
  }

  if (pulse > 0.01) {
    ctx.strokeStyle = `rgba(66, 133, 244, ${(pulse * 0.24).toFixed(3)})`;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(pulseX, pulseY, pulseRadius, 0, Math.PI * 2);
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
  if (attractorX === 0 && attractorY === 0) {
    attractorX = width * (props.variant === 'closing' ? 0.5 : 0.68);
    attractorY = height * 0.52;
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
