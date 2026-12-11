<template>
  <div class="bm-ag-field-wrap" :class="{ 'bm-ag-field-wrap--compact': variant === 'closing' }">
    <canvas ref="canvas" class="bm-hero-signal-field" aria-hidden="true" />
    <button
      v-if="showControls && !prefersReduced"
      type="button"
      class="bm-field-pause"
      :aria-pressed="paused"
      :aria-label="paused ? 'Resume background emerald particle motion' : 'Pause background emerald particle motion'"
      @click="togglePause"
    >
      <span class="bm-field-pause__dot" :class="{ 'bm-field-pause__dot--paused': paused }" aria-hidden="true"></span>
      <span>{{ paused ? 'Resume motion' : 'Pause motion' }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

type Rgb = [number, number, number];

interface JellyParticle {
  id: number;
  /** Normalized polar/radial coordinates around the field center. */
  angle: number;
  radialDist: number;
  jitterX: number;
  jitterY: number;
  /** Depth layer in [0.24, 1.0]: far micro-dust -> mid orbs -> near glossy jelly drops. */
  depth: number;
  baseRadius: number;
  shadeIdx: number;
  /** Organic ambient drift parameters. */
  driftPhaseA: number;
  driftPhaseB: number;
  driftSpeed: number;
  driftAmp: number;
  /** Underdamped spring physics state in CSS px relative to home. */
  ox: number;
  oy: number;
  vx: number;
  vy: number;
  /** Internal jelly wobble oscillator (quadrupole squash/stretch resonance). */
  wobble: number;
  wobbleVel: number;
  wobbleAngle: number;
  wobbleFreq: number;
  wobbleDamp: number;
  /** Smoothed activation intensity [0..1] from sweeping wave / pointer / shockwave. */
  glow: number;
  bloomDelay: number;
}

interface Shockwave {
  x: number;
  y: number;
  bornAt: number;
  maxRadius: number;
  strength: number;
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

// Brand-matched Voution emerald palette (crisp on white & luminous on obsidian)
const LIGHT_SHADES: Array<{ core: Rgb; edge: Rgb; spec: string }> = [
  { core: [16, 185, 129], edge: [5, 150, 105], spec: 'rgba(236, 253, 245, 0.72)' },   // Voution Emerald #10B981
  { core: [52, 211, 153], edge: [16, 185, 129], spec: 'rgba(255, 255, 255, 0.76)' },  // Fresh Mint #34D399
  { core: [5, 150, 105], edge: [4, 120, 87], spec: 'rgba(209, 250, 229, 0.65)' },     // Deep Emerald #059669
  { core: [110, 231, 183], edge: [16, 185, 129], spec: 'rgba(255, 255, 255, 0.80)' }, // Soft Jade #6EE7B7
  { core: [20, 184, 166], edge: [13, 148, 136], spec: 'rgba(240, 253, 250, 0.68)' }   // Emerald-Teal accent
];

const DARK_SHADES: Array<{ core: Rgb; edge: Rgb; spec: string }> = [
  { core: [52, 211, 153], edge: [16, 185, 129], spec: 'rgba(236, 253, 245, 0.78)' },  // Luminous Mint #34D399
  { core: [16, 185, 129], edge: [5, 150, 105], spec: 'rgba(209, 250, 229, 0.72)' },   // Voution Emerald #10B981
  { core: [110, 231, 183], edge: [52, 211, 153], spec: 'rgba(255, 255, 255, 0.85)' }, // Bioluminescent Mint #6EE7B7
  { core: [45, 212, 191], edge: [16, 185, 129], spec: 'rgba(240, 253, 250, 0.72)' },  // Bright Jade-Teal
  { core: [5, 150, 105], edge: [6, 95, 70], spec: 'rgba(167, 243, 208, 0.58)' }       // Deep Emerald depth
];

function seeded(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function normalizeAngle(rad: number): number {
  let a = rad % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Golden-angle spiral distribution with organic jitter so particles breathe across the full viewport
// like antigravity.google while keeping the center headline + CTA zone airy and readable.
const particleCount = props.variant === 'closing' ? 140 : 264;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const particles: JellyParticle[] = [];

for (let i = 0; i < particleCount; i += 1) {
  const u = (i + 0.5) / particleCount;
  const s1 = seeded(i * 19 + 1);
  const s2 = seeded(i * 19 + 2);
  const s3 = seeded(i * 19 + 3);
  const s4 = seeded(i * 19 + 4);
  const s5 = seeded(i * 19 + 5);

  const angle = i * GOLDEN_ANGLE + (s1 - 0.5) * 0.42;
  // Bias outward from the headline core (0.28..1.16) for a clean, Antigravity-style breathing halo
  const radialDist = 0.28 + Math.pow(u, 0.76) * 0.88 + (s2 - 0.5) * 0.08;

  // Depth layers: ~48% fine micro-droplets, ~39% plump mid jelly orbs, ~13% hero glossy jelly drops
  let depth: number;
  let baseRadius: number;
  if (s3 < 0.48) {
    depth = 0.24 + (s3 / 0.48) * 0.28;
    baseRadius = 1.7 + s4 * 1.9;
  } else if (s3 < 0.87) {
    depth = 0.52 + ((s3 - 0.48) / 0.39) * 0.30;
    baseRadius = 3.9 + s4 * 3.1;
  } else {
    depth = 0.82 + ((s3 - 0.87) / 0.13) * 0.18;
    baseRadius = 7.4 + s4 * 3.9;
  }

  // Slight natural clustering bias toward the right & lower-right arc on initial rest
  const rightBias = Math.cos(angle - 0.22) * 0.5 + 0.5;
  const shadeIdx = Math.floor(s5 * LIGHT_SHADES.length) % LIGHT_SHADES.length;

  particles.push({
    id: i,
    angle,
    radialDist,
    jitterX: (s1 - 0.5) * 0.09,
    jitterY: (s2 - 0.5) * 0.09,
    depth,
    baseRadius: baseRadius * (0.9 + rightBias * 0.16),
    shadeIdx,
    driftPhaseA: s1 * Math.PI * 2,
    driftPhaseB: s2 * Math.PI * 2,
    driftSpeed: 0.42 + s4 * 0.58,
    driftAmp: (7 + depth * 15) * (props.variant === 'closing' ? 0.72 : 1),
    ox: 0,
    oy: 0,
    vx: 0,
    vy: 0,
    wobble: 0,
    wobbleVel: 0,
    wobbleAngle: angle,
    wobbleFreq: 10.5 + s5 * 5.5,
    wobbleDamp: 3.1 + s4 * 1.1,
    glow: 0,
    bloomDelay: 0.04 + clamp((radialDist - 0.2) * 0.38, 0, 0.42) + s4 * 0.08
  });
}

// Painter's order: draw far dust first, plump translucent near jelly drops on top
particles.sort((a, b) => a.depth - b.depth);

let ctx: CanvasRenderingContext2D | null = null;
let resizeObserver: ResizeObserver | undefined;
let visibilityObserver: IntersectionObserver | undefined;
let frame = 0;
let lastFrameAt = 0;
let mountedAt = 0;
let visible = true;
let width = 0;
let height = 0;

// Interactive cursor state (smoothed for fluid elastic wake)
let pointerInside = false;
let pointerX = 0;
let pointerY = 0;
let smoothPointerX = 0;
let smoothPointerY = 0;
let pointerVx = 0;
let pointerVy = 0;
let pointerEnergy = 0;

const shockwaves: Shockwave[] = [];
const BLOB_POINTS = 14;
const BLOB_COS = new Float32Array(BLOB_POINTS);
const BLOB_SIN = new Float32Array(BLOB_POINTS);
const BLOB_COS2 = new Float32Array(BLOB_POINTS);
const BLOB_COS3 = new Float32Array(BLOB_POINTS);
const BLOB_PX = new Float32Array(BLOB_POINTS);
const BLOB_PY = new Float32Array(BLOB_POINTS);

for (let k = 0; k < BLOB_POINTS; k += 1) {
  const th = (k / BLOB_POINTS) * Math.PI * 2;
  BLOB_COS[k] = Math.cos(th);
  BLOB_SIN[k] = Math.sin(th);
  BLOB_COS2[k] = Math.cos(2 * th);
  BLOB_COS3[k] = Math.cos(3 * th);
}

function updatePointer(clientX: number, clientY: number): boolean {
  const el = canvas.value;
  if (!el || !width || !height) return false;
  const rect = el.getBoundingClientRect();
  if (
    clientX >= rect.left &&
    clientX <= rect.right &&
    clientY >= rect.top &&
    clientY <= rect.bottom
  ) {
    const nx = clientX - rect.left;
    const ny = clientY - rect.top;
    if (!pointerInside) {
      smoothPointerX = nx;
      smoothPointerY = ny;
      pointerVx = 0;
      pointerVy = 0;
    } else {
      pointerVx = clamp(nx - pointerX, -65, 65);
      pointerVy = clamp(ny - pointerY, -65, 65);
    }
    pointerX = nx;
    pointerY = ny;
    pointerInside = true;
    pointerEnergy = Math.min(1, pointerEnergy + Math.hypot(pointerVx, pointerVy) * 0.03 + 0.18);
    return true;
  }
  pointerInside = false;
  return false;
}

function onWindowPointerMove(event: PointerEvent): void {
  if (prefersReduced.value || paused.value || event.pointerType === 'touch') return;
  updatePointer(event.clientX, event.clientY);
}

function onWindowPointerDown(event: PointerEvent): void {
  if (prefersReduced.value || paused.value) return;
  if (updatePointer(event.clientX, event.clientY)) {
    shockwaves.push({
      x: pointerX,
      y: pointerY,
      bornAt: performance.now(),
      maxRadius: Math.hypot(width, height) * 0.72,
      strength: 1
    });
    if (shockwaves.length > 3) shockwaves.shift();
  }
}

function onDocumentPointerLeave(): void {
  pointerInside = false;
}

function togglePause(): void {
  paused.value = !paused.value;
  syncAnimation();
}

function computeHome(
  p: JellyParticle,
  timeSec: number,
  scrollShift: number,
  bloom: number
): { x: number; y: number; centerDistNorm: number; ringAngle: number } {
  const isClosing = props.variant === 'closing';
  const cx = width * 0.5;
  const cy = height * (isClosing ? 0.52 : 0.49) - scrollShift * (34 + p.depth * 36);

  // Span full viewport width/height organically so outer droplets embrace the entire screen
  const spanX = Math.max(width * 0.52, 320);
  const spanY = Math.max(height * (isClosing ? 0.56 : 0.54), 240);

  // Subtle slow orbital breathing like zero-G suspension
  const orbitAngle = p.angle + Math.sin(timeSec * 0.24 + p.driftPhaseA) * 0.045;
  const breathe = 1 + Math.sin(timeSec * 0.65 + p.radialDist * 3.2) * 0.025 + scrollShift * 0.14 * p.depth;
  const radialScale = p.radialDist * breathe * (0.78 + bloom * 0.22);

  const driftX = Math.cos(timeSec * p.driftSpeed + p.driftPhaseA) * p.driftAmp;
  const driftY = Math.sin(timeSec * p.driftSpeed * 0.86 + p.driftPhaseB) * p.driftAmp;

  const rx = Math.cos(orbitAngle) * spanX * radialScale + p.jitterX * width + driftX;
  const ry = Math.sin(orbitAngle) * spanY * radialScale + p.jitterY * height + driftY;

  const x = cx + rx;
  const y = cy + ry;

  // Elliptical normalized distance from hero headline + CTA center (keeps typography crisp)
  const textSafeRx = Math.min(width * 0.39, 470);
  const textSafeRy = Math.min(height * 0.33, 255);
  const safeCy = height * (isClosing ? 0.52 : 0.51) - scrollShift * 24;
  const centerDistNorm = Math.hypot((x - cx) / Math.max(1, textSafeRx), (y - safeCy) / Math.max(1, textSafeRy));

  return { x, y, centerDistNorm, ringAngle: Math.atan2(ry, rx) };
}

/**
 * Draws a single flexible emerald jelly droplet.
 * - Preserves 2D area (squash * stretch === 1) when stretched by velocity or jelly wobble.
 * - Uses a smooth closed quadratic midpoint curve over 14 harmonic points when deformed,
 *   producing genuine gelatinous/liquid organic curvature (quadrupole wobble + teardrop trail).
 * - Adds a subtle translucent radial body + specular catchlight on larger droplets.
 */
function drawJellyDroplet(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  angle: number,
  stretchDelta: number,
  teardrop: number,
  wobblePhase: number,
  shade: { core: Rgb; edge: Rgb; spec: string },
  alpha: number,
  isDark: boolean,
  glowBoost: number
): void {
  if (radius < 0.5 || alpha < 0.015) return;

  const stretch = clamp(1 + stretchDelta, 0.76, 1.40);
  const squash = 1 / stretch;
  const deformMag = Math.abs(stretch - 1) + Math.abs(teardrop);
  const [cr, cg, cb] = shade.core;
  const [er, eg, eb] = shade.edge;

  c.save();
  c.translate(x, y);
  c.rotate(angle);

  // Soft bioluminescent aura on active/near droplets in dark mode (or bright pulse in light mode)
  if (radius >= 4.0 && (isDark || glowBoost > 0.25)) {
    const haloR = radius * (isDark ? 2.5 : 1.75) * Math.max(stretch, squash);
    const haloAlpha = alpha * (isDark ? 0.26 + glowBoost * 0.24 : 0.08 + glowBoost * 0.12);
    const halo = c.createRadialGradient(0, 0, radius * 0.2, 0, 0, haloR);
    halo.addColorStop(0, `rgba(${cr}, ${cg}, ${cb}, ${haloAlpha.toFixed(3)})`);
    halo.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
    c.fillStyle = halo;
    c.beginPath();
    c.arc(0, 0, haloR, 0, Math.PI * 2);
    c.fill();
  }

  // Build shape path: fast crisp circle/ellipse for tiny/calm dust, plump organic jelly spline for active orbs
  c.beginPath();
  if (radius < 3.4 || deformMag < 0.02) {
    c.ellipse(0, 0, radius * stretch, radius * squash, 0, 0, Math.PI * 2);
  } else {
    const qAmp = clamp(stretchDelta * 0.28, -0.18, 0.22);
    const tAmp = clamp(teardrop * 0.14, -0.12, 0.12);
    const ripple = Math.sin(wobblePhase) * clamp(deformMag * 0.09, 0, 0.06);
    for (let k = 0; k < BLOB_POINTS; k += 1) {
      const rMod = 1 + qAmp * BLOB_COS2[k] + tAmp * BLOB_COS3[k] + ripple * BLOB_SIN[k];
      BLOB_PX[k] = BLOB_COS[k] * radius * stretch * rMod;
      BLOB_PY[k] = BLOB_SIN[k] * radius * squash * rMod;
    }
    const last = BLOB_POINTS - 1;
    const startX = (BLOB_PX[last] + BLOB_PX[0]) * 0.5;
    const startY = (BLOB_PY[last] + BLOB_PY[0]) * 0.5;
    c.moveTo(startX, startY);
    for (let k = 0; k < BLOB_POINTS; k += 1) {
      const next = (k + 1) % BLOB_POINTS;
      const mx = (BLOB_PX[k] + BLOB_PX[next]) * 0.5;
      const my = (BLOB_PY[k] + BLOB_PY[next]) * 0.5;
      c.quadraticCurveTo(BLOB_PX[k], BLOB_PY[k], mx, my);
    }
    c.closePath();
  }

  // Translucent emerald jelly body shading for mid/near droplets; flat fill for micro-dust
  if (radius >= 4.2) {
    const grad = c.createRadialGradient(
      -radius * 0.28 * stretch,
      -radius * 0.28 * squash,
      radius * 0.08,
      0,
      0,
      radius * Math.max(stretch, squash) * 1.15
    );
    const innerAlpha = clamp(alpha * (isDark ? 0.96 : 0.92), 0, 1);
    const outerAlpha = clamp(alpha * (isDark ? 0.72 : 0.80), 0, 1);
    grad.addColorStop(0, `rgba(${Math.min(255, cr + 34)}, ${Math.min(255, cg + 24)}, ${Math.min(255, cb + 24)}, ${innerAlpha.toFixed(3)})`);
    grad.addColorStop(0.55, `rgba(${cr}, ${cg}, ${cb}, ${innerAlpha.toFixed(3)})`);
    grad.addColorStop(1, `rgba(${er}, ${eg}, ${eb}, ${outerAlpha.toFixed(3)})`);
    c.fillStyle = grad;
    c.fill();

    // Soft glossy jelly specular catchlight on top-left curve
    if (radius >= 5.6 && alpha > 0.22) {
      c.fillStyle = shade.spec;
      c.globalAlpha = clamp(alpha * (0.42 + glowBoost * 0.28), 0, 0.85);
      c.beginPath();
      c.ellipse(
        -radius * 0.28 * stretch,
        -radius * 0.28 * squash,
        radius * 0.26 * Math.sqrt(stretch),
        radius * 0.16 * Math.sqrt(squash),
        -0.55,
        0,
        Math.PI * 2
      );
      c.fill();
      c.globalAlpha = 1;
    }
  } else {
    c.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`;
    c.fill();
  }

  c.restore();
}

function stepAndDraw(now: number, dtSec: number): void {
  if (!ctx || !width || !height) return;
  const c = ctx;
  const isDark = props.dark;
  const isStatic = prefersReduced.value || paused.value;
  const shades = isDark ? DARK_SHADES : LIGHT_SHADES;
  const scrollShift = clamp(props.scrollProgress || 0, 0, 1);
  const elapsedSec = Math.max(0, (now - mountedAt) * 0.001);
  const timeSec = isStatic ? 2.4 : elapsedSec;

  c.clearRect(0, 0, width, height);

  // Smoothly track pointer & decay pointer velocity
  if (!isStatic) {
    const follow = 1 - Math.exp(-dtSec * 14);
    if (pointerInside) {
      smoothPointerX += (pointerX - smoothPointerX) * follow;
      smoothPointerY += (pointerY - smoothPointerY) * follow;
    }
    const decay = Math.exp(-dtSec * 7.5);
    pointerVx *= decay;
    pointerVy *= decay;
    pointerEnergy *= Math.exp(-dtSec * (pointerInside ? 2.6 : 4.2));
  }

  // Prune finished shockwaves
  const WAVE_SPEED = 560; // px/s
  for (let i = shockwaves.length - 1; i >= 0; i -= 1) {
    const age = (now - shockwaves[i].bornAt) * 0.001;
    if (age * WAVE_SPEED > shockwaves[i].maxRadius + 120) {
      shockwaves.splice(i, 1);
    }
  }

  // Ambient sweeping focus ring (Antigravity-style luminous band orbiting softly around the hero)
  const sweepAngle = 0.24 + Math.sin(timeSec * 0.34) * 0.95 + Math.cos(timeSec * 0.17) * 0.55;
  const sweepRadiusNorm = 0.68 + Math.sin(timeSec * 0.52) * 0.14;
  const pointerSpeed = Math.hypot(pointerVx, pointerVy);
  const pointerRadius = Math.min(230, Math.max(150, Math.min(width, height) * 0.26));

  for (let i = 0; i < particles.length; i += 1) {
    const p = particles[i];

    // Elastic entrance bloom with subtle jelly overshoot
    const rawBloom = isStatic ? 1 : clamp((elapsedSec - p.bloomDelay) / 0.95, 0, 1);
    const bloomEase = rawBloom >= 1
      ? 1
      : 1 - Math.pow(1 - rawBloom, 3) * Math.cos(rawBloom * Math.PI * 1.45);
    if (rawBloom <= 0.001) continue;

    const home = computeHome(p, timeSec, scrollShift, bloomEase);

    // Ambient Antigravity-like crescent wave band excitation
    const angDiff = Math.abs(normalizeAngle(home.ringAngle - sweepAngle));
    const angularCrest = Math.exp(-(angDiff * angDiff) / 1.35);
    const radialCrest = Math.exp(-Math.pow((p.radialDist - sweepRadiusNorm) / 0.34, 2));
    const ambientWave = angularCrest * (0.45 + 0.55 * radialCrest);

    let activeImpulse = 0;

    if (!isStatic) {
      const liveX = home.x + p.ox;
      const liveY = home.y + p.oy;

      // 1. Ambient breathing radial ripple push (gives organic rolling jelly cadence even idle)
      const waveRipple = Math.sin(p.radialDist * 7.5 - timeSec * 1.85 + p.angle * 0.8);
      const ambientPush = ambientWave * waveRipple * 18 * p.depth;
      p.vx += Math.cos(home.ringAngle) * ambientPush * dtSec;
      p.vy += Math.sin(home.ringAngle) * ambientPush * dtSec;

      // 2. Interactive pointer repulsion + elastic fluid drag along cursor direction
      if (pointerInside || pointerEnergy > 0.02) {
        const dx = liveX - smoothPointerX;
        const dy = liveY - smoothPointerY;
        const dist = Math.hypot(dx, dy);
        if (dist < pointerRadius && dist > 0.001) {
          const falloff = Math.pow(1 - dist / pointerRadius, 1.7);
          const nx = dx / dist;
          const ny = dy / dist;

          // Gentle radial parting + tangential swirl following cursor movement
          const pushForce = (260 + pointerSpeed * 16) * falloff * (0.55 + p.depth * 0.65);
          p.vx += (nx * pushForce + pointerVx * 11 * falloff * p.depth) * dtSec;
          p.vy += (ny * pushForce + pointerVy * 11 * falloff * p.depth) * dtSec;

          // Excite internal jelly jiggle spring when cursor brushes near
          const jiggleKick = (6.5 + pointerSpeed * 0.42) * falloff;
          p.wobbleVel += jiggleKick * dtSec * 18;
          p.wobbleAngle = Math.atan2(
            ny * 0.7 + pointerVy * 0.04,
            nx * 0.7 + pointerVx * 0.04
          );
          activeImpulse = Math.max(activeImpulse, falloff);
        }
      }

      // 3. Click/tap elastic shockwaves propagating across the whole field
      for (let s = 0; s < shockwaves.length; s += 1) {
        const sw = shockwaves[s];
        const age = (now - sw.bornAt) * 0.001;
        const waveR = age * WAVE_SPEED;
        const dx = liveX - sw.x;
        const dy = liveY - sw.y;
        const dist = Math.hypot(dx, dy);
        const band = Math.abs(dist - waveR);
        const ringWidth = 95;
        if (band < ringWidth && dist > 0.001) {
          const envelope = Math.cos((band / ringWidth) * (Math.PI * 0.5));
          const fade = clamp(1 - waveR / sw.maxRadius, 0, 1);
          const kick = envelope * envelope * fade * sw.strength;
          const nx = dx / dist;
          const ny = dy / dist;
          p.vx += nx * kick * 980 * (0.6 + p.depth * 0.5) * dtSec;
          p.vy += ny * kick * 980 * (0.6 + p.depth * 0.5) * dtSec;
          p.wobbleVel += kick * 26 * dtSec * 12;
          p.wobbleAngle = Math.atan2(ny, nx);
          activeImpulse = Math.max(activeImpulse, kick);
        }
      }

      // 4. Underdamped Hooke spring restoring each droplet back to home (bouncy jelly rebound!)
      const stiffness = 19 + p.depth * 11;
      const damping = 3.2 + p.depth * 1.1; // intentionally underdamped for flexible spring bounce
      const ax = -stiffness * p.ox - damping * p.vx;
      const ay = -stiffness * p.oy - damping * p.vy;
      p.vx += ax * dtSec;
      p.vy += ay * dtSec;
      p.ox += p.vx * dtSec;
      p.oy += p.vy * dtSec;

      // Clamp extreme displacements cleanly
      const maxDisp = 135;
      const disp = Math.hypot(p.ox, p.oy);
      if (disp > maxDisp) {
        const s = maxDisp / disp;
        p.ox *= s;
        p.oy *= s;
      }

      // 5. Internal jelly quadrupole wobble oscillator (continues jiggling after rebound!)
      const speed = Math.hypot(p.vx, p.vy);
      if (speed > 18) {
        p.wobbleAngle = Math.atan2(p.vy, p.vx);
      }
      // Gentle ambient jiggle when riding the active crest
      const ambientJiggleTarget = ambientWave * Math.sin(timeSec * 3.1 + p.driftPhaseA) * 0.065;
      const wAcc =
        -(p.wobbleFreq * p.wobbleFreq) * (p.wobble - ambientJiggleTarget) -
        p.wobbleDamp * p.wobbleVel;
      p.wobbleVel += wAcc * dtSec;
      p.wobble = clamp(p.wobble + p.wobbleVel * dtSec, -0.42, 0.48);

      // Smooth activation glow
      const targetGlow = clamp(ambientWave * 0.65 + activeImpulse * 1.15, 0, 1);
      p.glow += (targetGlow - p.glow) * (1 - Math.exp(-dtSec * 6.5));
    } else {
      p.glow = ambientWave * 0.6;
      p.wobble = 0;
    }

    const drawX = home.x + p.ox;
    const drawY = home.y + p.oy;

    // Keep the center behind the headline & CTA airy and crystal-clear
    const centerMask = smoothstep(0.76, 1.24, home.centerDistNorm);
    if (centerMask < 0.04) continue;

    // Soft viewport edge fade so particles never pop abruptly at the borders
    const edgePad = 24;
    const edgeAlpha =
      smoothstep(-edgePad, 48, drawX) *
      smoothstep(-edgePad, 48, width - drawX) *
      smoothstep(-edgePad, 48, drawY) *
      smoothstep(-edgePad, 48, height - drawY);
    if (edgeAlpha < 0.02) continue;

    const speed = isStatic ? 0 : Math.hypot(p.vx, p.vy);
    const velStretch = clamp(speed * 0.0018, 0, 0.34);
    const totalStretchDelta = velStretch + p.wobble * 0.88;
    const teardrop = clamp(speed * 0.0014, 0, 0.36);

    // Droplets inside the sweeping ring / near cursor swell gently like breathing jelly
    const swell = 1 + p.glow * 0.32 + Math.sin(timeSec * 1.6 + p.driftPhaseB) * 0.05;
    const radius = p.baseRadius * swell * bloomEase * (0.48 + 0.52 * centerMask);

    const baseAlpha = isDark
      ? 0.24 + p.depth * 0.48 + p.glow * 0.28
      : 0.22 + p.depth * 0.48 + p.glow * 0.26;
    const finalAlpha = clamp(baseAlpha * centerMask * edgeAlpha * (1 - scrollShift * 0.35), 0, 0.94);

    // Orient along velocity when moving fast, otherwise along wobble/radial axis
    const orientAngle = speed > 14 ? Math.atan2(p.vy, p.vx) : p.wobbleAngle;
    const shade = shades[p.shadeIdx];

    drawJellyDroplet(
      c,
      drawX,
      drawY,
      radius,
      orientAngle,
      totalStretchDelta,
      teardrop,
      timeSec * 5.2 + p.driftPhaseA,
      shade,
      finalAlpha,
      isDark,
      p.glow
    );
  }
}

function animate(now: number): void {
  if (!visible || prefersReduced.value || paused.value) return;
  const rawDt = lastFrameAt ? (now - lastFrameAt) * 0.001 : 1 / 60;
  // Cap dt at 40ms so tab switches never cause spring explosions
  const dt = clamp(rawDt, 0.004, 0.04);
  lastFrameAt = now;
  stepAndDraw(now, dt);
  frame = requestAnimationFrame(animate);
}

function syncAnimation(): void {
  cancelAnimationFrame(frame);
  prefersReduced.value = Boolean(reducedMotion?.matches);
  if (!visible || prefersReduced.value || paused.value) {
    pointerInside = false;
  }
  lastFrameAt = performance.now();
  stepAndDraw(lastFrameAt, 1 / 60);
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
  stepAndDraw(performance.now(), 1 / 60);
}

watch(
  () => [props.dark, props.scrollProgress],
  () => stepAndDraw(performance.now(), 1 / 60)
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
  document.addEventListener('pointerleave', onDocumentPointerLeave, { passive: true });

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
  document.removeEventListener('pointerleave', onDocumentPointerLeave);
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
  background: #10b981;
}

.bm-field-pause__dot--paused {
  background: var(--bm-text-muted);
}

.bm-ag-field-wrap--compact .bm-field-pause {
  display: none;
}
</style>
