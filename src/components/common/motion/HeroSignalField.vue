<template>
  <div
    class="bm-ag-field-wrap"
    :class="{
      'bm-ag-field-wrap--compact': variant === 'closing',
      'bm-ag-field-wrap--sticky': stickyBackdrop
    }"
  >
    <canvas ref="canvas" class="bm-hero-signal-field" aria-hidden="true" />
    <button
      v-if="showControls && !prefersReduced"
      type="button"
      class="bm-field-pause"
      :class="{ 'bm-field-pause--faded': (scrollProgress || 0) > 0.32 }"
      :aria-pressed="paused"
      :aria-label="paused ? 'Resume background metric ring motion' : 'Pause background metric ring motion'"
      @click="togglePause"
    >
      <span class="bm-field-pause__dot" :class="{ 'bm-field-pause__dot--paused': paused }" aria-hidden="true"></span>
      <span>{{ paused ? 'Resume motion' : 'Pause motion' }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

interface RingBar {
  index: number;
  theta: number;
  cosT: number;
  sinT: number;
  depth01: number;
  baseWeight: number;
  isAccentTick: boolean;
  jitter: number;
  phase: number;
  speed: number;
  currentHeight: number;
}

interface ProjectedBar {
  bar: RingBar;
  x: number;
  baseY: number;
  topY: number;
  height: number;
  lit: number;
  specNorm: number;
  rgb: [number, number, number];
  alpha: number;
  lineWidth: number;
}

const props = withDefaults(
  defineProps<{
    dark: boolean;
    scrollProgress?: number;
    variant?: 'hero' | 'closing';
    showControls?: boolean;
    stickyBackdrop?: boolean;
  }>(),
  {
    scrollProgress: 0,
    variant: 'hero',
    showControls: true,
    stickyBackdrop: false
  }
);

const canvas = ref<HTMLCanvasElement | null>(null);
const paused = ref(false);
const prefersReduced = ref(false);

const reducedMotion =
  typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

// Spectrum from inner active arc edge (Cobalt Blue) toward leading crest (Coral Red)
const lightSpectrum: Array<[number, number, number]> = [
  [66, 133, 244],  // Cobalt blue
  [84, 104, 206],  // Deep indigo blue
  [52, 168, 83],   // Emerald green
  [244, 180, 0],   // Warm amber gold
  [234, 67, 53]    // Coral red
];

const darkSpectrum: Array<[number, number, number]> = [
  [138, 180, 248],
  [147, 162, 245],
  [129, 201, 149],
  [253, 214, 99],
  [242, 139, 130]
];

function seeded(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function normalizeAngle(rad: number): number {
  let a = rad % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function angularDistance(a: number, b: number): number {
  return Math.abs(normalizeAngle(a - b));
}

function sampleGradient(
  t: number,
  stops: Array<[number, number, number]>
): [number, number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (stops.length - 1);
  const i0 = Math.floor(scaled);
  const i1 = Math.min(stops.length - 1, i0 + 1);
  const frac = scaled - i0;
  const c0 = stops[i0];
  const c1 = stops[i1];
  return [
    Math.round(c0[0] + (c1[0] - c0[0]) * frac),
    Math.round(c0[1] + (c1[1] - c0[1]) * frac),
    Math.round(c0[2] + (c1[2] - c0[2]) * frac)
  ];
}

const barCount = props.variant === 'closing' ? 116 : 164;
const bars: RingBar[] = [];

for (let i = 0; i < barCount; i += 1) {
  const theta = (i / barCount) * Math.PI * 2 - Math.PI;
  const s1 = seeded(i * 13 + 1);
  const s2 = seeded(i * 13 + 2);
  const s3 = seeded(i * 13 + 3);
  const isAccentTick = s1 > 0.84;
  bars.push({
    index: i,
    theta,
    cosT: Math.cos(theta),
    sinT: Math.sin(theta),
    depth01: (Math.sin(theta) + 1) * 0.5,
    baseWeight: isAccentTick ? 0.58 + s2 * 0.42 : 0.16 + s2 * 0.42,
    isAccentTick,
    jitter: (s3 - 0.5) * 0.24,
    phase: s2 * Math.PI * 2,
    speed: 0.75 + s3 * 0.65,
    currentHeight: 0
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

// Default illuminated arc centered gracefully on the right curve (theta ~ 0.06 rad)
const REST_ANGLE = 0.06;
let pointerActive = false;
let pointerAngle = REST_ANGLE;
let activeAngle = REST_ANGLE;
let centerOffsetX = 0;
let centerOffsetY = 0;
let targetOffsetX = 0;
let targetOffsetY = 0;
let pulseAt = -Infinity;
let pulseOriginAngle = REST_ANGLE;

function computeEllipse(scrollShift: number, bloom: number, offsetX = 0, offsetY = 0) {
  const isClosing = props.variant === 'closing';
  const expand = (0.91 + bloom * 0.09) * (1 + scrollShift * (isClosing ? 0.13 : 0.26));
  const cx = width * 0.5 + (isClosing ? 0 : offsetX);
  const baseCy = isClosing
    ? height * 0.56 - scrollShift * 28
    : props.stickyBackdrop
      ? height * 0.47 - scrollShift * 18
      : height * 0.54 - scrollShift * 42;
  const cy = baseCy + (isClosing ? 0 : offsetY);
  const maxRx = width < 640 ? width * 0.455 : Math.min(width * 0.44, 650);
  const rx = maxRx * expand;
  const maxRy = isClosing
    ? Math.min(height * 0.31, rx * 0.42)
    : Math.min(height * 0.365, rx * 0.505);
  const ry = Math.max(88, maxRy) * expand;
  return { cx, cy, rx, ry };
}

function updatePointerAngle(clientX: number, clientY: number): boolean {
  const el = canvas.value;
  if (!el || !width || !height) return false;
  const rect = el.getBoundingClientRect();
  if (
    clientX >= rect.left &&
    clientX <= rect.right &&
    clientY >= rect.top &&
    clientY <= rect.bottom
  ) {
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const scrollShift = props.scrollProgress || 0;

    if (props.variant !== 'closing') {
      const normX = Math.max(-1, Math.min(1, (px - width * 0.5) / Math.max(1, width * 0.5)));
      const normY = Math.max(-1, Math.min(1, (py - height * 0.5) / Math.max(1, height * 0.5)));
      const driftBoost = 1 + scrollShift * 0.38;
      targetOffsetX = normX * Math.min(width * 0.24, 260) * driftBoost;
      targetOffsetY = normY * Math.min(height * 0.2, 155) * driftBoost;
    }

    const { cx, cy, rx, ry } = computeEllipse(scrollShift, 1, centerOffsetX, centerOffsetY);
    const originX = props.variant === 'closing' ? cx : width * 0.5 * 0.55 + cx * 0.45;
    const originY = props.variant === 'closing' ? cy : height * 0.54 * 0.55 + cy * 0.45;
    const nx = (px - originX) / Math.max(1, rx);
    const ny = (py - originY) / Math.max(1, ry);
    if (Math.hypot(nx, ny) > 0.1) {
      pointerAngle = Math.atan2(ny, nx);
    }
    return true;
  }
  return false;
}

function onWindowPointerMove(event: PointerEvent): void {
  if (prefersReduced.value || paused.value || event.pointerType === 'touch') return;
  pointerActive = updatePointerAngle(event.clientX, event.clientY);
  if (!pointerActive) {
    targetOffsetX = 0;
    targetOffsetY = 0;
  }
}

function onWindowPointerDown(event: PointerEvent): void {
  if (prefersReduced.value || paused.value) return;
  if (updatePointerAngle(event.clientX, event.clientY)) {
    pointerActive = true;
    pulseOriginAngle = pointerAngle;
    pulseAt = performance.now();
  }
}

function togglePause(): void {
  paused.value = !paused.value;
  syncAnimation();
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Continuous multi-peak analytical wave envelope so adjacent lit bars form realistic chart hills
function litEnvelope(theta: number, active: number, time: number): number {
  const rel = normalizeAngle(theta - active);
  const absRel = Math.abs(rel);
  const progress = Math.max(0, 1 - absRel / 1.48);

  // Sculptural two-crest rise climbing from the blue edge up to the coral-red right peak
  const primaryRise = Math.pow(progress, 1.32);
  const crestWave =
    0.5 +
    0.5 * Math.sin(absRel * 5.6 - time * 0.95 + (rel >= 0 ? 0.35 : -0.85));
  const subHarmonic =
    0.5 +
    0.5 * Math.cos(absRel * 10.4 + time * 0.65);

  return Math.max(0.12, primaryRise * (0.58 + crestWave * 0.34 + subHarmonic * 0.14));
}

function drawTrendCurve(
  c: CanvasRenderingContext2D,
  chain: ProjectedBar[],
  isFront: boolean,
  bloom: number,
  bgColor: string,
  fade: number
): void {
  if (chain.length < 3 || bloom < 0.12 || fade < 0.02) return;

  // Build smoothed upper envelope points riding gracefully across local wave crests
  const rawHeights = chain.map((item) => item.height);
  const smoothed = rawHeights.map((_, i) => {
    const hM2 = rawHeights[Math.max(0, i - 2)];
    const hM1 = rawHeights[Math.max(0, i - 1)];
    const h0 = rawHeights[i];
    const hP1 = rawHeights[Math.min(rawHeights.length - 1, i + 1)];
    const hP2 = rawHeights[Math.min(rawHeights.length - 1, i + 2)];
    return hM2 * 0.14 + hM1 * 0.22 + h0 * 0.28 + hP1 * 0.22 + hP2 * 0.14;
  });

  const pts: Array<{
    x: number;
    y: number;
    rgb: [number, number, number];
    lit: number;
    isCrest: boolean;
  }> = [];

  for (let i = 0; i < chain.length; i += 1) {
    const cur = chain[i];
    const prevS = smoothed[Math.max(0, i - 1)];
    const curS = smoothed[i];
    const nextS = smoothed[Math.min(smoothed.length - 1, i + 1)];
    const envHeight = Math.max(curS + 7, cur.height + 2.5);
    const crestCheck =
      i > 1 &&
      i < chain.length - 2 &&
      curS >= prevS &&
      curS >= nextS &&
      cur.height >= rawHeights[i - 1] &&
      cur.height >= rawHeights[i + 1];

    pts.push({
      x: cur.x,
      y: cur.baseY - envHeight,
      rgb: cur.rgb,
      lit: cur.lit,
      isCrest: crestCheck
    });
  }

  const lineReveal = smoothstep(0.18, 0.95, bloom) * fade;
  const strokeAlphaBase = (isFront ? 0.9 : 0.74) * lineReveal;

  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.lineWidth = isFront ? 1.45 : 1.15;

  // Lead-in segment from first endpoint to first midpoint
  const firstAlpha = Math.min(1, strokeAlphaBase * smoothstep(0.05, 0.35, pts[0].lit));
  if (firstAlpha >= 0.03) {
    c.strokeStyle = `rgba(${pts[0].rgb[0]}, ${pts[0].rgb[1]}, ${pts[0].rgb[2]}, ${firstAlpha.toFixed(3)})`;
    c.beginPath();
    c.moveTo(pts[0].x, pts[0].y);
    c.lineTo((pts[0].x + pts[1].x) * 0.5, (pts[0].y + pts[1].y) * 0.5);
    c.stroke();
  }

  // Color-segmented smooth midpoint quadratic spline along the illuminated arc
  for (let i = 1; i < pts.length - 1; i += 1) {
    const pPrev = pts[i - 1];
    const pCur = pts[i];
    const pNext = pts[i + 1];

    const mx0 = (pPrev.x + pCur.x) * 0.5;
    const my0 = (pPrev.y + pCur.y) * 0.5;
    const mx1 = (pCur.x + pNext.x) * 0.5;
    const my1 = (pCur.y + pNext.y) * 0.5;

    const alpha = Math.min(1, strokeAlphaBase * smoothstep(0.05, 0.35, pCur.lit));
    if (alpha < 0.03) continue;

    c.strokeStyle = `rgba(${pCur.rgb[0]}, ${pCur.rgb[1]}, ${pCur.rgb[2]}, ${alpha.toFixed(3)})`;
    c.beginPath();
    c.moveTo(mx0, my0);
    c.quadraticCurveTo(pCur.x, pCur.y, mx1, my1);
    c.stroke();
  }

  // Lead-out segment from last midpoint to final endpoint
  const lastIdx = pts.length - 1;
  const lastPt = pts[lastIdx];
  const prevLastPt = pts[lastIdx - 1];
  const lastAlpha = Math.min(1, strokeAlphaBase * smoothstep(0.05, 0.35, lastPt.lit));
  if (lastAlpha >= 0.03) {
    c.strokeStyle = `rgba(${lastPt.rgb[0]}, ${lastPt.rgb[1]}, ${lastPt.rgb[2]}, ${lastAlpha.toFixed(3)})`;
    c.beginPath();
    c.moveTo((prevLastPt.x + lastPt.x) * 0.5, (prevLastPt.y + lastPt.y) * 0.5);
    c.lineTo(lastPt.x, lastPt.y);
    c.stroke();
  }

  // Crisp peak nodes resting directly on key crests along the trend curve
  for (let i = 1; i < pts.length - 1; i += 1) {
    const p = pts[i];
    if (!p.isCrest || p.lit < 0.25) continue;
    const dotAlpha = Math.min(1, lineReveal * (isFront ? 0.96 : 0.8));
    const r = isFront ? 2.5 : 2.05;

    c.fillStyle = bgColor;
    c.beginPath();
    c.arc(p.x, p.y, r + 1.1, 0, Math.PI * 2);
    c.fill();

    c.fillStyle = `rgba(${p.rgb[0]}, ${p.rgb[1]}, ${p.rgb[2]}, ${dotAlpha.toFixed(3)})`;
    c.beginPath();
    c.arc(p.x, p.y, r, 0, Math.PI * 2);
    c.fill();
  }

  c.restore();
}

function draw(now: number): void {
  if (!ctx || !width || !height) return;

  const still = prefersReduced.value || paused.value;
  const elapsed = still ? 2.6 : Math.max(0, (now - mountedAt) * 0.001);
  const bloomT = Math.min(1, elapsed / 1.55);
  const bloom = 1 - Math.pow(1 - bloomT, 3);
  const time = still ? 0.45 : elapsed;
  const scrollShift = props.scrollProgress || 0;

  // Smooth orbital spotlight angle + ring center drift tracking cursor gracefully even while scrolling
  const idleAngle = REST_ANGLE + Math.sin(time * 0.32) * 0.08;
  const targetAngle = pointerActive && !still ? pointerAngle : idleAngle;
  if (still) {
    activeAngle = REST_ANGLE;
    centerOffsetX = 0;
    centerOffsetY = 0;
  } else {
    const diff = normalizeAngle(targetAngle - activeAngle);
    activeAngle = normalizeAngle(activeAngle + diff * (pointerActive ? 0.08 : 0.032));
    const centerEase = pointerActive ? 0.052 : 0.026;
    centerOffsetX += (targetOffsetX - centerOffsetX) * centerEase;
    centerOffsetY += (targetOffsetY - centerOffsetY) * centerEase;
  }

  const { cx, cy, rx, ry } = computeEllipse(scrollShift, bloom, centerOffsetX, centerOffsetY);
  const litHalfSpan = 1.46; // ~84 deg above & below active angle (mirrors reference right-arc sweep)

  const pulseAge = still ? 99 : (now - pulseAt) * 0.001;
  const pulseActive = pulseAge >= 0 && pulseAge < 1.1;
  const pulseThetaRadius = pulseAge * 3.2;

  const spectrum = props.dark ? darkSpectrum : lightSpectrum;
  const bgColor = props.dark ? '#0b0c10' : '#ffffff';

  const maxLitBarH = Math.min(height * (props.variant === 'closing' ? 0.2 : 0.255), width < 640 ? 96 : 168);
  const scrollFade =
    props.variant === 'closing'
      ? 1
      : (1 - scrollShift * 0.18) * (1 - smoothstep(0.68, 0.98, scrollShift));

  ctx.clearRect(0, 0, width, height);
  if (scrollFade < 0.015) return;

  const projected: ProjectedBar[] = [];

  for (const bar of bars) {
    const bx = cx + rx * bar.cosT;
    const by = cy + ry * bar.sinT;

    const angDist = angularDistance(bar.theta, activeAngle);
    const rawLit = Math.max(0, 1 - angDist / litHalfSpan);
    const lit = rawLit * rawLit * (3 - 2 * rawLit);

    // Directional radial liftoff bloom sweeping outward from the active arc
    const sweepDelay = (angDist / Math.PI) * 0.36;
    const barBloom = smoothstep(sweepDelay, sweepDelay + 0.58, bloomT);

    // Sculptural multi-peak rise only on bars illuminated by the active spotlight or click ripple
    const env = litEnvelope(bar.theta, activeAngle, time);
    const litTargetH =
      (16 + env * maxLitBarH * (1 + bar.jitter * 0.38)) *
      (0.76 + bar.depth01 * 0.34);

    // Click radar wave momentarily reveals bars around the 360-degree ring as it passes
    let pulseLift = 0;
    if (pulseActive) {
      const pDist = angularDistance(bar.theta, pulseOriginAngle);
      const waveDist = Math.abs(pDist - pulseThetaRadius);
      if (waveDist < 0.42) {
        const decay = 1 - pulseAge / 1.1;
        pulseLift = (1 - waveDist / 0.42) * decay;
      }
    }

    // Unlit orbital segments stay completely collapsed (0 height) until the cursor moves toward them
    let desiredH = (litTargetH * lit + pulseLift * 46) * barBloom;

    // Keep bars neatly framed inside hero bounds (never clipping top edge or crossing CTA pills)
    if (bar.sinT < -0.5) {
      desiredH = Math.min(desiredH, Math.max(0, by - 14));
    }
    if (props.variant === 'hero' && bar.sinT > 0.62 && Math.abs(bar.cosT) < 0.48) {
      desiredH = Math.min(desiredH, height * 0.165);
    }

    if (still) {
      bar.currentHeight = desiredH;
    } else {
      bar.currentHeight += (desiredH - bar.currentHeight) * 0.14;
      if (desiredH < 0.25 && bar.currentHeight < 0.4) {
        bar.currentHeight = 0;
      }
    }

    const h = Math.max(0, bar.currentHeight);

    // Map spectral position: 0 (Cobalt Blue) at inner lit boundary -> 1 (Coral Red) at leading crest
    const specNorm = Math.max(0, Math.min(1, 1 - angDist / litHalfSpan));
    const [r, g, b] = sampleGradient(Math.pow(specNorm, 1.08), spectrum);

    // Unlit bars remain fully invisible (alpha = 0) and fade in smoothly only as the cursor approaches
    const presence = Math.min(1, lit + pulseLift * 0.9);
    const revealAlpha = smoothstep(0.02, 0.28, presence) * smoothstep(0.5, 10, h);
    const litAlpha = 0.76 + bar.depth01 * 0.22;
    const alpha = litAlpha * revealAlpha * barBloom * scrollFade;

    const baseWidth = bar.isAccentTick ? 1.85 : 1.45;
    const litWidth = 2.15 + bar.depth01 * 1.45;
    const lineWidth = baseWidth + (litWidth - baseWidth) * lit + bar.depth01 * 0.45;

    projected.push({
      bar,
      x: bx,
      baseY: by,
      topY: by - h,
      height: h,
      lit,
      specNorm,
      rgb: [r, g, b],
      alpha,
      lineWidth
    });
  }

  // Split into back arc (sinT < 0) and front arc (sinT >= 0) for authentic 3D depth layering
  const backBars = projected
    .filter((p) => p.bar.sinT < 0)
    .sort((a, b) => a.bar.sinT - b.bar.sinT);
  const frontBars = projected
    .filter((p) => p.bar.sinT >= 0)
    .sort((a, b) => a.bar.sinT - b.bar.sinT);

  const drawBarSet = (items: ProjectedBar[]) => {
    if (!ctx) return;
    ctx.lineCap = 'round';
    for (const item of items) {
      if (item.height < 1 || item.alpha < 0.02) continue;
      ctx.strokeStyle = `rgba(${item.rgb[0]}, ${item.rgb[1]}, ${item.rgb[2]}, ${Math.min(1, item.alpha).toFixed(3)})`;
      ctx.lineWidth = item.lineWidth;
      ctx.beginPath();
      ctx.moveTo(item.x, item.baseY);
      ctx.lineTo(item.x, item.topY);
      ctx.stroke();
    }
  };

  // Build ordered lit chains for upper (back) and lower (front) trend curves without hairpin kinks
  const backLitChain = projected
    .filter((p) => p.bar.sinT < 0 && p.lit > 0.04)
    .sort((a, b) => a.bar.theta - b.bar.theta);
  const frontLitChain = projected
    .filter((p) => p.bar.sinT >= 0 && p.lit > 0.04)
    .sort((a, b) => a.bar.theta - b.bar.theta);

  // Split any chain that wraps across the -PI/+PI seam so curves stay continuous when orbiting left
  const splitContinuous = (chain: ProjectedBar[]): ProjectedBar[][] => {
    if (chain.length < 3) return [];
    const groups: ProjectedBar[][] = [[chain[0]]];
    for (let i = 1; i < chain.length; i += 1) {
      const gap = Math.abs(chain[i].bar.theta - chain[i - 1].bar.theta);
      if (gap > (Math.PI * 2 / barCount) * 2.5) {
        groups.push([chain[i]]);
      } else {
        groups[groups.length - 1].push(chain[i]);
      }
    }
    return groups;
  };

  // Pass 1: Background orbital bars + upper trend curve
  drawBarSet(backBars);
  for (const segment of splitContinuous(backLitChain)) {
    drawTrendCurve(ctx, segment, false, bloom, bgColor, scrollFade);
  }

  // Pass 2: Foreground orbital bars + lower trend curve layered cleanly in front
  drawBarSet(frontBars);
  for (const segment of splitContinuous(frontLitChain)) {
    drawTrendCurve(ctx, segment, true, bloom, bgColor, scrollFade);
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

.bm-ag-field-wrap--sticky {
  position: sticky;
  inset: auto;
  top: 0;
  left: 0;
  width: 100%;
  height: 100svh;
  margin-bottom: -100svh;
  z-index: 0;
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
  transition: opacity 240ms ease, border-color 160ms ease, color 160ms ease, background-color 160ms ease;
}

.bm-field-pause--faded {
  opacity: 0;
  pointer-events: none;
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

.bm-ag-field-wrap--sticky .bm-field-pause {
  bottom: clamp(118px, 13.5vh, 134px);
}

.bm-ag-field-wrap--compact .bm-field-pause {
  display: none;
}
</style>
