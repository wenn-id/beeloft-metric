<template>
  <div
    ref="container"
    class="bm-ag-field-wrap"
    :class="{ 'bm-ag-field-wrap--compact': variant === 'closing' }"
    :style="{ opacity: containerOpacity }"
  >
    <canvas ref="canvas" class="bm-hero-signal-field" aria-hidden="true" />
    <button
      v-if="showControls && !prefersReduced"
      type="button"
      class="bm-field-pause"
      :aria-pressed="paused"
      :aria-label="paused ? 'Resume background emerald jelly particle motion' : 'Pause background emerald jelly particle motion'"
      @click="togglePause"
    >
      <span class="bm-field-pause__dot" :class="{ 'bm-field-pause__dot--paused': paused }" aria-hidden="true"></span>
      <span>{{ paused ? 'Resume motion' : 'Pause motion' }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type * as ThreeNS from 'three';
import { createSmoothNoise1D, samplePoissonDiskField } from './poissonField';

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

const container = ref<HTMLDivElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const paused = ref(false);
const prefersReduced = ref(false);

const reducedMotion =
  typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

// Mirror antigravity.google's GSAP scroll fade (opacity 1 -> 0 across hero scroll)
const containerOpacity = computed(() => {
  if (props.variant === 'closing') return 1;
  const p = Math.max(0, Math.min(1, props.scrollProgress || 0));
  return Number(Math.max(0, 1 - p * 1.15).toFixed(3));
});

const SIM_SIZE = 256;
const RING_WIDTH = 0.008;
const RING_WIDTH_2 = 0.108;
const RING_DISPLACEMENT = 0.58;
const PARTICLES_SCALE_FACTOR = 0.62; // golden-mean micro-jelly scale (4-5.6px at ring crest, 1.5-2.5px ambient)

// Ashima Arts 3D Simplex Noise GLSL (identical family used in antigravity.google)
const SIMPLEX_3D_GLSL = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
             i.z + vec4(0.0, i1.z, i2.z, 1.0))
           + i.y + vec4(0.0, i1.y, i2.y, 1.0))
           + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x;
  p1 *= norm.y;
  p2 *= norm.z;
  p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
`;

const SIM_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const INIT_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uRefTex;
varying vec2 vUv;
void main() {
  vec4 ref = texture2D(uRefTex, vUv);
  gl_FragColor = vec4(ref.xy, 0.0, 0.0);
}
`;

// Exact antigravity.google GPGPU ping-pong breathing ring + 4-octave simplex drift simulation
const SIM_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uRefTex;
uniform sampler2D uPrevTex;
uniform float uTime;
uniform vec2 uRingPos;
uniform float uRingRadius;
uniform float uRingWidth;
uniform float uRingWidth2;
uniform float uRingDisplacement;
varying vec2 vUv;

${SIMPLEX_3D_GLSL}

void main() {
  vec2 refPos = texture2D(uRefTex, vUv).xy;
  vec4 pFrame = texture2D(uPrevTex, vUv);

  float time = uTime * 0.5;
  vec2 curentPos = refPos;
  vec2 pos = pFrame.xy * 0.8;
  float scale = pFrame.z;
  float velocity = pFrame.w;

  float dist = distance(curentPos.xy, uRingPos);
  float noise0 = snoise(vec3(curentPos.xy * 0.2 + vec2(18.4924, 72.9744), time * 0.5));
  float dist1 = distance(curentPos.xy + (noise0 * 0.005), uRingPos);

  float t  = smoothstep(uRingRadius - (uRingWidth  * 2.0), uRingRadius, dist)
           - smoothstep(uRingRadius, uRingRadius + uRingWidth,  dist1);
  float t2 = smoothstep(uRingRadius - (uRingWidth2 * 2.0), uRingRadius, dist)
           - smoothstep(uRingRadius, uRingRadius + uRingWidth2, dist1);
  float t3 = smoothstep(uRingRadius + uRingWidth2, uRingRadius, dist);

  t = pow(max(0.0, t), 2.0);
  t2 = pow(max(0.0, t2), 2.5);
  t += t2 * 3.2;
  // Keep ring interior airy and clean so hero typography and agent chips stay unobstructed
  t += t3 * 0.06;
  t += max(0.0, snoise(vec3(curentPos.xy * 26.0 + vec2(11.4924, 12.9744), time * 0.5))) * t3 * 0.14;

  float nS = snoise(vec3(curentPos.xy * 2.0 + vec2(18.4924, 72.9744), time * 0.5));
  t += pow(max(0.0, (nS + 1.15) * 0.5), 2.2) * 0.34;

  float noise1 = snoise(vec3(curentPos.xy * 4.0  + vec2(88.494,  32.4397), time * 0.35));
  float noise2 = snoise(vec3(curentPos.xy * 4.0  + vec2(50.904, 120.947),  time * 0.35));
  float noise3 = snoise(vec3(curentPos.xy * 20.0 + vec2(18.4924, 72.9744), time * 0.5));
  float noise4 = snoise(vec3(curentPos.xy * 20.0 + vec2(50.904, 120.947),  time * 0.5));

  vec2 disp = vec2(noise1, noise2) * 0.03 + vec2(noise3, noise4) * 0.005;
  disp.x += sin((refPos.x * 20.0) + (time * 4.0)) * 0.02 * clamp(dist, 0.0, 1.0);
  disp.y += cos((refPos.y * 20.0) + (time * 3.0)) * 0.02 * clamp(dist, 0.0, 1.0);

  pos -= (uRingPos - (curentPos + disp)) * pow(t2, 0.75) * uRingDisplacement;

  scale += (t - scale) * 0.2;
  vec2 finalPos = curentPos + disp + (pos * 0.25);
  velocity = velocity * 0.5 + scale * 0.25;

  gl_FragColor = vec4(finalPos, scale, velocity);
}
`;

const RENDER_VERT = /* glsl */ `
attribute vec2 aRefUv;
attribute float aSeed;

uniform sampler2D uSimTex;
uniform sampler2D uPrevTex;
uniform float uPixelRatio;
uniform float uParticleScale;

varying float vScale;
varying float vVelocity;
varying vec2 vLocalPos;
varying vec2 vMove;
varying float vScaleDelta;
varying float vSeed;

void main() {
  vec4 sim = texture2D(uSimTex, aRefUv);
  vec4 prev = texture2D(uPrevTex, aRefUv);

  vLocalPos = sim.xy;
  vScale = sim.z;
  vVelocity = sim.w;
  vMove = sim.xy - prev.xy;
  vScaleDelta = sim.z - prev.z;
  vSeed = aSeed;

  vec4 mvPosition = modelViewMatrix * vec4(sim.xy, 0.0, 1.0);
  gl_Position = projectionMatrix * mvPosition;

  // Golden-mean micro-jelly sizing: crisp 4-5.6px CSS orbs at ring crest, fine dust outside
  float rawSize = (vScale * 9.4) * (uPixelRatio * 0.52) * uParticleScale * (0.88 + aSeed * 0.24);
  gl_PointSize = clamp(rawSize, 0.0, 26.0 * uPixelRatio);
}
`;

// Round emerald flexible jelly SDF fragment shader
const RENDER_FRAG = /* glsl */ `
precision highp float;

uniform float uTime;
uniform vec2 uRingPos;
uniform float uAlpha;
uniform float uDarkMode;
uniform float uClickPulse;
uniform vec3 uColor1;
uniform vec3 uColor2;
uniform vec3 uColor3;

varying float vScale;
varying float vVelocity;
varying vec2 vLocalPos;
varying vec2 vMove;
varying float vScaleDelta;
varying float vSeed;

${SIMPLEX_3D_GLSL}

vec2 rotate2D(vec2 p, float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c) * p;
}

void main() {
  float vis = smoothstep(0.22, 0.58, vScale);
  if (vis < 0.01) discard;

  // Soft elliptical clearance over Voution's central headline + CTA + "Works with" stack
  vec2 centerRel = vec2(vLocalPos.x / 0.225, (vLocalPos.y + 0.012) / 0.148);
  float centerClear = smoothstep(0.62, 1.28, length(centerRel));

  vec2 uv = gl_PointCoord - 0.5;

  // Subtle radial orientation + micro-jelly elasticity (gentle, never over-stretched)
  float noiseAngle = snoise(vec3(vLocalPos * 10.0 + vec2(18.4924, 72.9744), uTime * 0.85));
  float radialAngle = atan(vLocalPos.y - uRingPos.y, vLocalPos.x - uRingPos.x);
  float moveSpeed = length(vMove);
  float moveAngle = moveSpeed > 0.00025 ? atan(vMove.y, vMove.x) : radialAngle;
  float orientAngle = mix(radialAngle, moveAngle, smoothstep(0.0004, 0.004, moveSpeed)) + noiseAngle * 0.32;

  vec2 p = rotate2D(uv, -orientAngle);

  // Micro-jelly physics: stays softly round, with subtle volume-preserving +/-14% elastic flex
  float activeEnergy = clamp(vVelocity * 0.72 + moveSpeed * 70.0 + abs(vScaleDelta) * 1.4 + uClickPulse * 0.4, 0.0, 1.15);
  float wobblePhase = uTime * (5.6 + vSeed * 3.2) + vSeed * 6.2831853;
  float jellyWobble = sin(wobblePhase) * (0.018 + activeEnergy * 0.055);
  float ringFlex = clamp(moveSpeed * 24.0 + vScaleDelta * 0.45 + jellyWobble, -0.11, 0.16);

  float stretch = clamp(1.0 + ringFlex, 0.89, 1.16);
  float squash = 1.0 / stretch;

  vec2 q = vec2(p.x / stretch, p.y / squash);
  float r = length(q);
  float theta = atan(q.y, q.x);

  // Micro organic surface-tension contour (delicate jelly softness, zero needle distortion)
  float harmonic2 = cos(2.0 * theta + wobblePhase * 0.3) * (0.008 + activeEnergy * 0.020);
  float harmonic3 = cos(3.0 * theta) * clamp(moveSpeed * 16.0, 0.0, 0.024);
  float baseRadius = 0.34;
  float sdf = r - (baseRadius + harmonic2 * baseRadius + harmonic3 * baseRadius);

  // Smooth anti-aliased micro-droplet edge
  float edgeWidth = mix(0.075, 0.042, clamp(vScale * 0.35, 0.0, 1.0));
  float mask = smoothstep(edgeWidth, -edgeWidth, sdf);
  if (mask < 0.01) discard;

  // 3-stop Voution Emerald color blend driven by 3D Simplex Noise in space & time
  float noiseColor = (snoise(vec3(vLocalPos * 2.0 + vec2(74.664, 91.556), uTime * 0.5)) + 1.0) * 0.5;
  float progress = smoothstep(0.0, 0.78, pow(noiseColor, 1.65));
  vec3 col = mix(
    mix(uColor1, uColor2, clamp(progress / 0.72, 0.0, 1.0)),
    mix(uColor2, uColor3, clamp((progress - 0.72) / 0.28, 0.0, 1.0)),
    step(0.72, progress)
  );

  // Subtle translucent jelly volume shading + soft specular pinprick
  float coreShade = smoothstep(baseRadius, 0.0, r);
  vec3 bodyColor = mix(col * 0.92, col * 1.14, coreShade);

  vec2 specDelta = uv - vec2(-0.08, -0.09);
  float spec = exp(-dot(specDelta, specDelta) * 120.0) * smoothstep(0.85, 2.1, vScale);
  vec3 highlightTint = mix(vec3(0.90, 1.0, 0.96), vec3(0.95, 1.0, 0.98), uDarkMode);
  bodyColor = mix(bodyColor, highlightTint, clamp(spec * (0.42 + uDarkMode * 0.16), 0.0, 0.62));

  // Velocity-weighted presence: passive particles stay whisper-soft, active ring crest glows clean emerald
  float velEnergy = clamp(vVelocity * 1.05, 0.0, 1.0);
  if (uDarkMode > 0.5) {
    bodyColor = mix(bodyColor * 0.75, bodyColor * 1.28, velEnergy);
  } else {
    bodyColor = mix(mix(bodyColor, vec3(0.45, 0.91, 0.73), 0.35), bodyColor, 0.28 + velEnergy * 0.72);
  }

  float presence = (0.18 + 0.82 * pow(velEnergy, 0.78)) * (0.08 + 0.92 * centerClear);
  float alpha = uAlpha * mask * vis * presence;
  if (alpha < 0.012) discard;

  gl_FragColor = vec4(bodyColor, clamp(alpha, 0.0, 0.88));
}
`;

interface WebGLRuntime {
  THREE: typeof ThreeNS;
  renderer: ThreeNS.WebGLRenderer;
  camera: ThreeNS.PerspectiveCamera;
  simCamera: ThreeNS.OrthographicCamera;
  simScene: ThreeNS.Scene;
  renderScene: ThreeNS.Scene;
  refTex: ThreeNS.DataTexture;
  rtA: ThreeNS.WebGLRenderTarget;
  rtB: ThreeNS.WebGLRenderTarget;
  initMat: ThreeNS.ShaderMaterial;
  simMat: ThreeNS.ShaderMaterial;
  renderMat: ThreeNS.ShaderMaterial;
  simQuad: ThreeNS.Mesh;
  points: ThreeNS.Points;
  raycaster: ThreeNS.Raycaster;
  rayPlane: ThreeNS.Mesh;
  pointerNdc: ThreeNS.Vector2;
  cursorPos: ThreeNS.Vector2;
  ringPos: ThreeNS.Vector2;
  currentRead: ThreeNS.WebGLRenderTarget;
  currentWrite: ThreeNS.WebGLRenderTarget;
  cleanup: () => void;
}

let runtime: WebGLRuntime | null = null;
let rafId = 0;
let disposed = false;
let visible = true;
let startTime = 0;
let lastNow = 0;
let simTime = 0;
let frameParity = 0;
let pointerMoved = false;
let pointerInside = false;
let pointerClientX = 0;
let pointerClientY = 0;
let clickPulse = 0;
let resizeObserver: ResizeObserver | undefined;
let visibilityObserver: IntersectionObserver | undefined;

const noiseX = createSmoothNoise1D(0x10b981);
const noiseY = createSmoothNoise1D(0x34d399);

function applyThemeUniforms(): void {
  if (!runtime) return;
  const { renderMat } = runtime;
  if (props.dark) {
    renderMat.uniforms.uDarkMode.value = 1.0;
    // Exact sRGB Voution Emerald dark palette: #059669 -> #10B981 -> #6EE7B7
    renderMat.uniforms.uColor1.value.set(5 / 255, 150 / 255, 105 / 255);
    renderMat.uniforms.uColor2.value.set(16 / 255, 185 / 255, 129 / 255);
    renderMat.uniforms.uColor3.value.set(110 / 255, 231 / 255, 183 / 255);
  } else {
    renderMat.uniforms.uDarkMode.value = 0.0;
    // Exact sRGB Voution Emerald light palette: #10B981 -> #34D399 -> #059669
    renderMat.uniforms.uColor1.value.set(16 / 255, 185 / 255, 129 / 255);
    renderMat.uniforms.uColor2.value.set(52 / 255, 211 / 255, 153 / 255);
    renderMat.uniforms.uColor3.value.set(5 / 255, 150 / 255, 105 / 255);
  }
}

function updateCanvasSize(): void {
  const el = container.value;
  if (!el || !runtime) return;
  const width = Math.max(1, el.clientWidth);
  const height = Math.max(1, el.clientHeight);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  runtime.renderer.setPixelRatio(dpr);
  runtime.renderer.setSize(width, height, false);
  runtime.camera.aspect = width / height;
  runtime.camera.updateProjectionMatrix();

  runtime.renderMat.uniforms.uPixelRatio.value = dpr;
  runtime.renderMat.uniforms.uParticleScale.value = (width / 2000) * PARTICLES_SCALE_FACTOR;
}

function stepSimulation(tSec: number, updatePointer: boolean): void {
  if (!runtime) return;
  const rt = runtime;

  // 1D smooth value noise channels (exact antigravity.google idle/ambient drift)
  const n = noiseX(tSec * 0.42);
  const r = noiseY(tSec * 0.37 + 19.3);

  if (updatePointer && pointerInside && canvas.value) {
    const rect = canvas.value.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      rt.pointerNdc.set(
        ((pointerClientX - rect.left) / rect.width) * 2 - 1,
        -(((pointerClientY - rect.top) / rect.height) * 2 - 1)
      );
      rt.raycaster.setFromCamera(rt.pointerNdc, rt.camera);
      const hits = rt.raycaster.intersectObject(rt.rayPlane, false);
      if (hits.length > 0) {
        const hit = hits[0].point;
        rt.cursorPos.set(hit.x * 0.175 + n * 0.1, hit.y * 0.175 + r * 0.1);
      }
    }
    pointerMoved = false;
  } else if (!pointerInside) {
    rt.cursorPos.set(n * 0.2, r * 0.1);
  }

  // Signature weightless Antigravity glide inertia: 0.02 tracking pointer, 0.01 drifting idle
  const lerpRate = pointerInside ? 0.02 : 0.01;
  rt.ringPos.x += (rt.cursorPos.x - rt.ringPos.x) * lerpRate;
  rt.ringPos.y += (rt.cursorPos.y - rt.ringPos.y) * lerpRate;

  // Breathing ring radius framed wider around Voution's 3-line headline + "Works with" stack
  const ringRadius =
    0.205 + Math.sin(tSec * 1.0) * 0.028 + Math.cos(tSec * 3.0) * 0.018 + clickPulse * 0.036;

  rt.simMat.uniforms.uPrevTex.value = rt.currentRead.texture;
  rt.simMat.uniforms.uTime.value = tSec;
  rt.simMat.uniforms.uRingPos.value.copy(rt.ringPos);
  rt.simMat.uniforms.uRingRadius.value = ringRadius;
  rt.simMat.uniforms.uRingDisplacement.value = RING_DISPLACEMENT + clickPulse * 0.24;

  rt.simQuad.material = rt.simMat;
  rt.renderer.setRenderTarget(rt.currentWrite);
  rt.renderer.render(rt.simScene, rt.simCamera);
  rt.renderer.setRenderTarget(null);

  // Swap ping-pong buffers (keep previous read texture bound as uPrevTex for velocity vectors!)
  const prevRead = rt.currentRead;
  rt.currentRead = rt.currentWrite;
  rt.currentWrite = prevRead;

  rt.renderMat.uniforms.uSimTex.value = rt.currentRead.texture;
  rt.renderMat.uniforms.uPrevTex.value = rt.currentWrite.texture;
  rt.renderMat.uniforms.uTime.value = tSec;
  rt.renderMat.uniforms.uRingPos.value.copy(rt.ringPos);
  rt.renderMat.uniforms.uClickPulse.value = clickPulse;
}

function renderFrame(): void {
  if (!runtime) return;
  runtime.renderer.render(runtime.renderScene, runtime.camera);
}

function animate(now: number): void {
  if (disposed || !runtime || !visible || prefersReduced.value || paused.value) return;
  rafId = requestAnimationFrame(animate);

  frameParity += 1;
  // Mirror antigravity.google mobile frame-pacing (skip alternate frames <= 768px)
  if (window.innerWidth <= 768 && frameParity % 2 === 1) return;

  const dt = lastNow ? Math.min(0.05, Math.max(0.004, (now - lastNow) * 0.001)) : 1 / 60;
  lastNow = now;
  simTime += dt;
  clickPulse *= Math.exp(-dt * 3.6);
  if (clickPulse < 0.002) clickPulse = 0;

  // Raycast every second frame when pointer moved (exact antigravity.google cadence)
  const shouldRaycast = pointerMoved && frameParity % 2 === 0;
  stepSimulation(simTime, shouldRaycast);
  renderFrame();
}

function syncAnimation(): void {
  cancelAnimationFrame(rafId);
  prefersReduced.value = Boolean(reducedMotion?.matches);
  if (!runtime) return;

  if (!visible || prefersReduced.value || paused.value) {
    pointerInside = false;
    renderFrame();
    return;
  }
  lastNow = performance.now();
  rafId = requestAnimationFrame(animate);
}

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
    pointerInside = true;
    pointerClientX = event.clientX;
    pointerClientY = event.clientY;
    pointerMoved = true;
  } else {
    pointerInside = false;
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
    pointerInside = true;
    pointerClientX = event.clientX;
    pointerClientY = event.clientY;
    pointerMoved = true;
    clickPulse = Math.min(1.0, clickPulse + 0.85);
  }
}

function onDocumentPointerLeave(): void {
  pointerInside = false;
}

function togglePause(): void {
  paused.value = !paused.value;
  syncAnimation();
}

async function initWebGL(): Promise<void> {
  const el = canvas.value;
  const wrap = container.value;
  if (!el || !wrap || disposed) return;

  const THREE = await import('three');
  if (disposed || !canvas.value || !container.value) return;

  let renderer: ThreeNS.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas: el,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
      stencil: false,
      precision: 'highp'
    });
  } catch {
    return;
  }

  const gl = renderer.getContext();
  const supportsHalfFloatRT =
    Boolean(gl.getExtension('EXT_color_buffer_float')) ||
    Boolean(gl.getExtension('EXT_color_buffer_half_float'));
  if (!supportsHalfFloatRT) {
    renderer.dispose();
    return;
  }

  renderer.setClearColor(0x000000, 0);

  const isReduced = Boolean(reducedMotion?.matches);
  const isClosing = props.variant === 'closing';
  const baseDensity = isClosing ? 175 : 230;
  const effectiveDensity = isReduced ? Math.min(baseDensity, 110) : baseDensity;
  const sampled = samplePoissonDiskField({
    density: effectiveDensity,
    span: 500,
    tries: isReduced ? 12 : 20,
    maxPoints: SIM_SIZE * SIM_SIZE,
    seed: isClosing ? 0x564f5532 : 0x564f5531
  });

  // Pack normalized [-1, 1] Poisson disk reference points into a 256x256 Float DataTexture
  const refData = new Float32Array(SIM_SIZE * SIM_SIZE * 4);
  const positions = new Float32Array(sampled.count * 3);
  const refUvs = new Float32Array(sampled.count * 2);

  for (let i = 0; i < sampled.count; i += 1) {
    const nx = sampled.coords[i * 2];
    const ny = sampled.coords[i * 2 + 1];
    refData[i * 4] = nx;
    refData[i * 4 + 1] = ny;
    refData[i * 4 + 2] = 0;
    refData[i * 4 + 3] = 0;

    positions[i * 3] = nx;
    positions[i * 3 + 1] = ny;
    positions[i * 3 + 2] = 0;

    refUvs[i * 2] = ((i % SIM_SIZE) + 0.5) / SIM_SIZE;
    refUvs[i * 2 + 1] = (Math.floor(i / SIM_SIZE) + 0.5) / SIM_SIZE;
  }

  const refTex = new THREE.DataTexture(
    refData,
    SIM_SIZE,
    SIM_SIZE,
    THREE.RGBAFormat,
    THREE.FloatType
  );
  refTex.minFilter = THREE.NearestFilter;
  refTex.magFilter = THREE.NearestFilter;
  refTex.wrapS = THREE.RepeatWrapping;
  refTex.wrapT = THREE.RepeatWrapping;
  refTex.needsUpdate = true;

  const rtOpts: ThreeNS.RenderTargetOptions = {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    depthBuffer: false,
    stencilBuffer: false
  };
  const rtA = new THREE.WebGLRenderTarget(SIM_SIZE, SIM_SIZE, rtOpts);
  const rtB = new THREE.WebGLRenderTarget(SIM_SIZE, SIM_SIZE, rtOpts);

  const simCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const simScene = new THREE.Scene();
  const simGeo = new THREE.PlaneGeometry(2, 2);

  const initMat = new THREE.ShaderMaterial({
    vertexShader: SIM_VERT,
    fragmentShader: INIT_FRAG,
    uniforms: { uRefTex: { value: refTex } },
    depthTest: false,
    depthWrite: false
  });

  const simMat = new THREE.ShaderMaterial({
    vertexShader: SIM_VERT,
    fragmentShader: SIM_FRAG,
    uniforms: {
      uRefTex: { value: refTex },
      uPrevTex: { value: rtA.texture },
      uTime: { value: 0 },
      uRingPos: { value: new THREE.Vector2(0.0, 0.0) },
      uRingRadius: { value: 0.205 },
      uRingWidth: { value: RING_WIDTH },
      uRingWidth2: { value: RING_WIDTH_2 },
      uRingDisplacement: { value: RING_DISPLACEMENT }
    },
    depthTest: false,
    depthWrite: false
  });

  const simQuad = new THREE.Mesh(simGeo, initMat);
  simScene.add(simQuad);

  // Initialize ping-pong buffers with reference positions
  renderer.setRenderTarget(rtA);
  renderer.render(simScene, simCamera);
  renderer.setRenderTarget(rtB);
  renderer.render(simScene, simCamera);
  renderer.setRenderTarget(null);

  const renderScene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
  camera.position.z = 3.1;

  const pointsGeo = new THREE.BufferGeometry();
  pointsGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  pointsGeo.setAttribute('aRefUv', new THREE.BufferAttribute(refUvs, 2));
  pointsGeo.setAttribute('aSeed', new THREE.BufferAttribute(sampled.seeds, 1));

  const renderMat = new THREE.ShaderMaterial({
    vertexShader: RENDER_VERT,
    fragmentShader: RENDER_FRAG,
    uniforms: {
      uSimTex: { value: rtA.texture },
      uPrevTex: { value: rtB.texture },
      uTime: { value: 0 },
      uRingPos: { value: new THREE.Vector2(0.0, 0.0) },
      uPixelRatio: { value: 1 },
      uParticleScale: { value: 0.5 },
      uAlpha: { value: 0.90 },
      uDarkMode: { value: props.dark ? 1.0 : 0.0 },
      uClickPulse: { value: 0.0 },
      uColor1: { value: new THREE.Vector3(16 / 255, 185 / 255, 129 / 255) },
      uColor2: { value: new THREE.Vector3(52 / 255, 211 / 255, 153 / 255) },
      uColor3: { value: new THREE.Vector3(5 / 255, 150 / 255, 105 / 255) }
    },
    transparent: true,
    depthTest: false,
    depthWrite: false
  });

  const points = new THREE.Points(pointsGeo, renderMat);
  points.scale.set(5, 5, 5);
  points.frustumCulled = false;
  renderScene.add(points);

  // Invisible 12.5 x 12.5 z=0 plane for cursor raycasting (exact antigravity.google geometry)
  const rayPlaneGeo = new THREE.PlaneGeometry(12.5, 12.5);
  const rayPlaneMat = new THREE.MeshBasicMaterial({ visible: false });
  const rayPlane = new THREE.Mesh(rayPlaneGeo, rayPlaneMat);
  renderScene.add(rayPlane);

  runtime = {
    THREE,
    renderer,
    camera,
    simCamera,
    simScene,
    renderScene,
    refTex,
    rtA,
    rtB,
    initMat,
    simMat,
    renderMat,
    simQuad,
    points,
    raycaster: new THREE.Raycaster(),
    rayPlane,
    pointerNdc: new THREE.Vector2(),
    cursorPos: new THREE.Vector2(0.0, 0.0),
    ringPos: new THREE.Vector2(0.0, 0.0),
    currentRead: rtA,
    currentWrite: rtB,
    cleanup: () => {
      simGeo.dispose();
      initMat.dispose();
      simMat.dispose();
      pointsGeo.dispose();
      renderMat.dispose();
      rayPlaneGeo.dispose();
      rayPlaneMat.dispose();
      refTex.dispose();
      rtA.dispose();
      rtB.dispose();
      renderer.dispose();
    }
  };

  applyThemeUniforms();
  updateCanvasSize();

  // Warm-start 16 simulation frames so the breathing ring is gracefully populated on first paint
  simTime = 1.6;
  for (let w = 0; w < 16; w += 1) {
    simTime += 1 / 60;
    stepSimulation(simTime, false);
  }
  renderFrame();
  syncAnimation();
}

watch(
  () => props.dark,
  () => {
    applyThemeUniforms();
    renderFrame();
  }
);

onMounted(() => {
  startTime = performance.now();
  lastNow = startTime;
  prefersReduced.value = Boolean(reducedMotion?.matches);

  window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
  window.addEventListener('pointerdown', onWindowPointerDown, { passive: true });
  document.addEventListener('pointerleave', onDocumentPointerLeave, { passive: true });

  if (typeof ResizeObserver !== 'undefined' && container.value) {
    resizeObserver = new ResizeObserver(updateCanvasSize);
    resizeObserver.observe(container.value);
  }
  if (typeof IntersectionObserver !== 'undefined' && container.value) {
    visibilityObserver = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
        syncAnimation();
      },
      { rootMargin: '100px 0px' }
    );
    visibilityObserver.observe(container.value);
  }
  reducedMotion?.addEventListener('change', syncAnimation);

  void initWebGL();
});

onBeforeUnmount(() => {
  disposed = true;
  cancelAnimationFrame(rafId);
  window.removeEventListener('pointermove', onWindowPointerMove);
  window.removeEventListener('pointerdown', onWindowPointerDown);
  document.removeEventListener('pointerleave', onDocumentPointerLeave);
  resizeObserver?.disconnect();
  visibilityObserver?.disconnect();
  reducedMotion?.removeEventListener('change', syncAnimation);
  runtime?.cleanup();
  runtime = null;
});
</script>

<style scoped>
.bm-ag-field-wrap {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  transition: opacity 80ms linear;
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
