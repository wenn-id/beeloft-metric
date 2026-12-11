<template>
  <div ref="stageRoot" class="bm-cinema" :class="{ 'bm-cinema--modal': isModal }">
    <!-- Pure black 16:9 cinema viewport -->
    <div
      ref="viewportEl"
      class="bm-cinema__viewport"
      :class="{
        'bm-cinema__viewport--interactive': !isModal,
        'bm-cinema__viewport--hide-cursor': useMagneticPill && stageHovered && !overCornerDock
      }"
      @pointerenter="onViewportPointerEnter"
      @pointermove="onViewportPointerMove"
      @pointerleave="onViewportPointerLeave"
      @click="onViewportClick"
    >
      <!-- Act 1 & ambient background canvas: glowing spectrum dome + orbital dust -->
      <canvas ref="introCanvas" class="bm-cinema__canvas" aria-hidden="true" />

      <!-- Act 1: Centered Voution Brand Reveal on pure black -->
      <div
        class="bm-cinema__logo-reveal"
        :style="{
          opacity: logoOpacity,
          transform: `translate(-50%, -50%) scale(${logoScale.toFixed(4)})`
        }"
        aria-hidden="true"
      >
        <div class="bm-cinema__wordmark">
          <VoutionMotionLogo mode="loop" force-theme="dark" :height="52" decorative class="bm-cinema__brand-lockup" />
          <span class="bm-cinema__brand-sub" :style="{ opacity: subtitleOpacity }">
            Cloudflare Edge analytics, AI publishing &amp; attribution
          </span>
        </div>
      </div>

      <!-- Acts 2-4: Crisp bright Workspace Window floating on pure black (Antigravity 00:31-00:33 aesthetic) -->
      <div
        v-show="windowOpacity > 0.01"
        class="bm-demo-win-shell"
        :style="{
          opacity: windowOpacity,
          transform: `translate(-50%, -50%) scale(${windowScale.toFixed(4)})`
        }"
        aria-hidden="true"
      >
        <div class="bm-demo-win">
          <!-- Window title bar -->
          <div class="bm-demo-win__chrome">
            <div class="bm-demo-win__lights">
              <span class="bm-dot bm-dot--red"></span>
              <span class="bm-dot bm-dot--yellow"></span>
              <span class="bm-dot bm-dot--green"></span>
            </div>
            <div class="bm-demo-win__url">
              <span class="bm-demo-win__lock"></span>
              <span>voution.com / {{ activeRouteLabel }}</span>
            </div>
            <div class="bm-demo-win__edge-pill">
              <span class="bm-demo-win__pulse"></span>
              <span>Edge D1 · Live</span>
            </div>
          </div>

          <div class="bm-demo-win__body">
            <!-- Left workspace rail -->
            <aside class="bm-demo-rail">
              <div class="bm-demo-rail__brand">
                <VoutionLogo variant="icon" :height="18" decorative />
                <span>Studio Brand</span>
              </div>
              <div
                class="bm-demo-rail__item"
                :class="{ 'bm-demo-rail__item--active': activeScene === 'analytics' }"
              >
                <span class="bm-rail-ico bm-rail-ico--blue"></span>
                <span>Brand Analytics</span>
              </div>
              <div
                class="bm-demo-rail__item"
                :class="{ 'bm-demo-rail__item--active': activeScene === 'planner' }"
              >
                <span class="bm-rail-ico bm-rail-ico--green"></span>
                <span>AI Planner</span>
              </div>
              <div
                class="bm-demo-rail__item"
                :class="{ 'bm-demo-rail__item--active': activeScene === 'tracker' }"
              >
                <span class="bm-rail-ico bm-rail-ico--amber"></span>
                <span>Real-Time Web</span>
              </div>
              <div class="bm-demo-rail__item">
                <span class="bm-rail-ico bm-rail-ico--slate"></span>
                <span>SmartLink Bio</span>
              </div>
              <div class="bm-demo-rail__item">
                <span class="bm-rail-ico bm-rail-ico--slate"></span>
                <span>PDF Reports</span>
              </div>

              <div class="bm-demo-rail__footer">
                <span class="bm-demo-rail__plan">STARTER TRIAL</span>
                <span class="bm-demo-rail__channels">15 networks synced</span>
              </div>
            </aside>

            <!-- Main simulated workspace canvas -->
            <div class="bm-demo-main">
              <!-- ACT 2: Brand Summary Analytics -->
              <div v-if="activeScene === 'analytics'" class="bm-demo-pane">
                <div class="bm-demo-pane__head">
                  <div>
                    <div class="bm-demo-pane__kicker">MULTI-CHANNEL EVOLUTION</div>
                    <div class="bm-demo-pane__title">Brand Summary</div>
                  </div>
                  <div class="bm-demo-range-pills">
                    <span :class="{ 'is-on': !rangeExpanded }">14D</span>
                    <span :class="{ 'is-on': rangeExpanded }">30D</span>
                  </div>
                </div>

                <div class="bm-demo-kpis">
                  <div class="bm-demo-kpi">
                    <span class="bm-demo-kpi__label">Impressions</span>
                    <strong class="bm-demo-kpi__val tabular-nums">{{ animatedImpressions }}</strong>
                    <span class="bm-demo-kpi__delta">+{{ rangeExpanded ? '41.8' : '24.6' }}%</span>
                  </div>
                  <div class="bm-demo-kpi">
                    <span class="bm-demo-kpi__label">Avg. Daily Reach</span>
                    <strong class="bm-demo-kpi__val tabular-nums">{{ animatedReach }}</strong>
                    <span class="bm-demo-kpi__delta">+{{ rangeExpanded ? '32.4' : '18.2' }}%</span>
                  </div>
                  <div class="bm-demo-kpi">
                    <span class="bm-demo-kpi__label">SmartLink Clicks</span>
                    <strong class="bm-demo-kpi__val tabular-nums">{{ animatedClicks }}</strong>
                    <span class="bm-demo-kpi__delta">+{{ rangeExpanded ? '54.1' : '29.0' }}%</span>
                  </div>
                </div>

                <div class="bm-demo-chart-card">
                  <div class="bm-demo-chart-bars">
                    <div
                      v-for="(bar, idx) in demoBars"
                      :key="idx"
                      class="bm-demo-bar-col"
                      :class="{ 'is-hovered': hoveredBarIndex === idx }"
                    >
                      <div
                        class="bm-demo-bar"
                        :style="{
                          height: `${bar.pct}%`,
                          background: bar.color
                        }"
                      ></div>
                      <span class="bm-demo-bar-lbl">{{ bar.label }}</span>
                    </div>
                  </div>
                  <!-- Smooth floating tooltip following demo cursor -->
                  <div
                    v-if="hoveredBarIndex >= 0"
                    class="bm-demo-tooltip"
                    :style="{ left: `${Math.min(72, Math.max(12, hoveredBarIndex * 8.2 + 4))}%` }"
                  >
                    <strong>{{ demoBars[hoveredBarIndex].date }}</strong>
                    <span>{{ demoBars[hoveredBarIndex].impressions }} impressions</span>
                    <span class="bm-demo-tooltip__sub">{{ demoBars[hoveredBarIndex].reach }} reach</span>
                  </div>
                </div>
              </div>

              <!-- ACT 3: Workers AI Caption Composer & Multi-Channel Calendar -->
              <div v-else-if="activeScene === 'planner'" class="bm-demo-pane">
                <div class="bm-demo-pane__head">
                  <div>
                    <div class="bm-demo-pane__kicker">WORKERS AI + CRON AUTO-PUBLISHER</div>
                    <div class="bm-demo-pane__title">Campaign Planner</div>
                  </div>
                  <span class="bm-demo-chip" :class="{ 'bm-demo-chip--green': plannerScheduled }">
                    {{ plannerScheduled ? 'Cron */5m armed' : 'Drafting campaign' }}
                  </span>
                </div>

                <div class="bm-demo-planner-grid">
                  <div class="bm-demo-ai-box">
                    <div class="bm-demo-ai-box__label">AI Prompt</div>
                    <div class="bm-demo-ai-input">
                      <span>{{ typedAiPrompt }}</span>
                      <span v-if="aiCursorBlink" class="bm-demo-caret"></span>
                    </div>
                    <div class="bm-demo-ai-btn-row">
                      <span class="bm-demo-btn" :class="{ 'bm-demo-btn--active': aiGenerated }">
                        {{ aiGenerated ? 'Draft generated' : 'Generate with Workers AI' }}
                      </span>
                      <span class="bm-demo-btn bm-demo-btn--dark" :class="{ 'bm-demo-btn--pulse': plannerScheduled }">
                        {{ plannerScheduled ? 'Scheduled (5 channels)' : 'Schedule all' }}
                      </span>
                    </div>
                    <div class="bm-demo-ai-result" :class="{ 'is-ready': aiGenerated }">
                      <template v-if="aiGenerated">
                        <strong>Ready for IG, LinkedIn &amp; TikTok:</strong>
                        <p>
                          Q4 launch metrics are live. Track every reel, link click, and conversion in one Cloudflare Edge workspace. #Voution
                        </p>
                      </template>
                      <template v-else>
                        <span class="bm-demo-ai-placeholder">Workers AI output appears here...</span>
                      </template>
                    </div>
                  </div>

                  <div class="bm-demo-cal">
                    <div class="bm-demo-cal__head">
                      <span>Mon</span>
                      <span>Tue</span>
                      <span>Wed</span>
                      <span>Thu</span>
                      <span>Fri</span>
                    </div>
                    <div class="bm-demo-cal__slots">
                      <div class="bm-cal-card bm-cal-card--blue">
                        <span>IG Reel</span>
                        <small>09:00</small>
                      </div>
                      <div class="bm-cal-card bm-cal-card--amber">
                        <span>TikTok</span>
                        <small>13:30</small>
                      </div>
                      <div
                        class="bm-cal-card bm-cal-card--new"
                        :class="{ 'is-placed': plannerScheduled }"
                      >
                        <span>LinkedIn</span>
                        <small>18:30 · Auto</small>
                      </div>
                      <div
                        class="bm-cal-card bm-cal-card--new bm-cal-card--green"
                        :class="{ 'is-placed': plannerScheduled }"
                      >
                        <span>IG Carousel</span>
                        <small>18:30 · Auto</small>
                      </div>
                      <div
                        class="bm-cal-card bm-cal-card--new bm-cal-card--coral"
                        :class="{ 'is-placed': plannerScheduled }"
                      >
                        <span>YouTube Short</span>
                        <small>19:00 · Auto</small>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <!-- ACT 4: Real-Time Cloudflare Edge Web Tracker & PDF Export -->
              <div v-else class="bm-demo-pane">
                <div class="bm-demo-pane__head">
                  <div>
                    <div class="bm-demo-pane__kicker">FIRST-PARTY TRACKER.JS + D1</div>
                    <div class="bm-demo-pane__title">Real-Time Web Attribution</div>
                  </div>
                  <span class="bm-demo-btn bm-demo-btn--dark" :class="{ 'bm-demo-btn--green': reportExported }">
                    {{ reportExported ? 'PDF 1.4 Exported' : 'Export PDF 1.4' }}
                  </span>
                </div>

                <div class="bm-demo-tracker-grid">
                  <div class="bm-demo-map">
                    <div class="bm-demo-map__label">Live Cloudflare Edge PoPs</div>
                    <div class="bm-demo-map__grid">
                      <span class="bm-map-node bm-map-node--id"><i></i><b>Jakarta · ID</b></span>
                      <span class="bm-map-node bm-map-node--sg"><i></i><b>Singapore · SG</b></span>
                      <span class="bm-map-node bm-map-node--eu"><i></i><b>London · GB</b></span>
                      <span class="bm-map-node bm-map-node--us"><i></i><b>Virginia · US</b></span>
                    </div>
                    <div class="bm-demo-map__stat">
                      <strong>148</strong> active visitors · <span>28 ms edge latency</span>
                    </div>
                  </div>

                  <div class="bm-demo-log">
                    <div class="bm-demo-log__head">Live D1 Event Stream</div>
                    <div
                      v-for="(ev, idx) in visibleTrackerEvents"
                      :key="ev.id"
                      class="bm-demo-log__row"
                      :style="{ opacity: idx < trackerEventCount ? 1 : 0.2 }"
                    >
                      <span class="bm-log-tag">{{ ev.country }}</span>
                      <code>{{ ev.path }}</code>
                      <small>{{ ev.time }}</small>
                    </div>
                  </div>
                </div>

                <div class="bm-demo-toast" :class="{ 'is-shown': reportExported }">
                  <span class="bm-demo-toast__dot"></span>
                  <span>Q4_Executive_Report.pdf (PDF 1.4) &amp; RFC 4180 CSV ready for download</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Animated precision demo cursor gliding across UI targets -->
          <div
            class="bm-demo-cursor"
            :style="{
              left: `${cursorPos.x}%`,
              top: `${cursorPos.y}%`,
              opacity: cursorPos.visible ? 1 : 0
            }"
          >
            <span v-if="cursorPos.clicking" class="bm-demo-cursor__ring"></span>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <path
                d="M5 3L19 12.2L12.1 13.7L9.3 20.2L5 3Z"
                fill="#121316"
                stroke="#ffffff"
                stroke-width="1.8"
                stroke-linejoin="round"
              />
            </svg>
          </div>
        </div>
      </div>

      <!-- Antigravity-signature magnetic cursor-tracking white pill CTA (inline stage only) -->
      <button
        v-if="!isModal"
        type="button"
        class="bm-cinema__play-intro"
        :class="{
          'bm-cinema__play-intro--visible': showMagneticPill,
          'bm-cinema__play-intro--magnetic': useMagneticPill
        }"
        :style="magneticPillStyle"
        aria-label="Play intro in theater view"
        @focus="pillFocused = true"
        @blur="pillFocused = false"
        @click.stop="openTheaterModal"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M4.2 2.7L13.1 8L4.2 13.3V2.7Z" />
        </svg>
        <span>Play intro</span>
      </button>

      <!-- Minimal bottom-right corner controls on inline stage (replaces heavy HUD bar) -->
      <div
        v-if="!isModal"
        ref="cornerDockEl"
        class="bm-cinema__corner-dock"
        :class="{ 'bm-cinema__corner-dock--dim': stageHovered && !overCornerDock }"
        @pointerenter="overCornerDock = true"
        @pointerleave="overCornerDock = false"
        @click.stop
      >
        <button
          v-if="showSandboxSwitch"
          type="button"
          class="bm-cinema__corner-pill"
          @click="emit('open-sandbox')"
        >
          <span>Sandbox</span>
          <span aria-hidden="true">↗</span>
        </button>
        <button
          type="button"
          class="bm-cinema__corner-circle"
          :aria-pressed="!isPlaying"
          :aria-label="isPlaying ? 'Pause product demo video' : 'Play product demo video'"
          @click="togglePlay"
        >
          <svg v-if="isPlaying" width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <rect x="3" y="2.5" width="3.5" height="11" rx="1" />
            <rect x="9.5" y="2.5" width="3.5" height="11" rx="1" />
          </svg>
          <svg v-else width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M4.6 2.7L13.4 8L4.6 13.3V2.7Z" />
          </svg>
        </button>
      </div>

      <!-- Full bottom HUD bar & timeline scrubber inside Theater Modal -->
      <div v-if="isModal" class="bm-cinema__hud">
        <div class="bm-cinema__hud-left">
          <button
            type="button"
            class="bm-cinema__hud-btn"
            :aria-pressed="!isPlaying"
            :aria-label="isPlaying ? 'Pause product demo video' : 'Play product demo video'"
            @click="togglePlay"
          >
            <svg v-if="isPlaying" width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <rect x="3" y="2.5" width="3.5" height="11" rx="1" />
              <rect x="9.5" y="2.5" width="3.5" height="11" rx="1" />
            </svg>
            <svg v-else width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M4.2 2.7L13.1 8L4.2 13.3V2.7Z" />
            </svg>
            <span>{{ isPlaying ? 'Pause' : 'Play' }}</span>
          </button>

          <span class="bm-cinema__chapter-badge">
            {{ currentChapter.index }} / 04 · {{ currentChapter.label }}
          </span>
        </div>

        <!-- Clickable chapter pills in theater modal -->
        <div class="bm-cinema__chapters" role="group" aria-label="Demo chapters">
          <button
            v-for="ch in chapters"
            :key="ch.id"
            type="button"
            class="bm-cinema__ch-pill"
            :class="{ 'is-active': currentChapter.id === ch.id }"
            @click="seekTo(ch.start)"
          >
            {{ ch.label }}
          </button>
        </div>

        <div class="bm-cinema__hud-right">
          <span class="bm-cinema__time tabular-nums">
            {{ formatTime(playhead) }} / {{ formatTime(TOTAL_DURATION) }}
          </span>
          <button
            type="button"
            class="bm-cinema__hud-btn"
            @click="seekTo(0); isPlaying = true"
          >
            Restart
          </button>
          <button
            type="button"
            class="bm-cinema__hud-btn bm-cinema__hud-btn--close"
            aria-label="Close intro theater"
            @click="emit('close')"
          >
            Close ✕
          </button>
        </div>
      </div>

      <!-- Interactive hairline progress scrubber inside Theater Modal -->
      <button
        v-if="isModal"
        type="button"
        class="bm-cinema__scrubber"
        :aria-label="`Seek demo timeline, currently ${formatTime(playhead)} of ${formatTime(TOTAL_DURATION)}`"
        @click="onScrubClick"
      >
        <span class="bm-cinema__scrubber-track">
          <span
            class="bm-cinema__scrubber-fill"
            :style="{ width: `${(playhead / TOTAL_DURATION) * 100}%` }"
          ></span>
        </span>
      </button>
    </div>

    <!-- Fullscreen Theater Modal triggered by floating "Play intro" pill -->
    <Teleport to="body">
      <div
        v-if="!isModal && theaterOpen"
        class="bm-theater-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Voution intro product walkthrough"
        @click.self="closeTheaterModal"
      >
        <div ref="theaterDialogRef" class="bm-theater-shell" tabindex="-1">
          <ProductDemoReel
            :is-modal="true"
            :initial-time="0"
            :show-sandbox-switch="false"
            @close="closeTheaterModal"
          />
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import VoutionLogo from '@/components/common/VoutionLogo.vue';
import VoutionMotionLogo from '@/components/common/VoutionMotionLogo.vue';

defineOptions({ name: 'ProductDemoReel' });

const props = withDefaults(
  defineProps<{
    isModal?: boolean;
    initialTime?: number;
    showSandboxSwitch?: boolean;
  }>(),
  {
    isModal: false,
    initialTime: 0,
    showSandboxSwitch: true
  }
);

const emit = defineEmits<{
  (e: 'open-sandbox'): void;
  (e: 'close'): void;
}>();

const TOTAL_DURATION = 24;

const chapters = [
  { id: 'intro', index: '01', label: 'Prism Intro', start: 0 },
  { id: 'analytics', index: '02', label: 'Brand Analytics', start: 4.8 },
  { id: 'planner', index: '03', label: 'AI Planner', start: 10.8 },
  { id: 'tracker', index: '04', label: 'Edge Tracker', start: 16.6 }
] as const;

const stageRoot = ref<HTMLElement | null>(null);
const viewportEl = ref<HTMLElement | null>(null);
const cornerDockEl = ref<HTMLElement | null>(null);
const introCanvas = ref<HTMLCanvasElement | null>(null);

const prefersReduced =
  typeof window !== 'undefined' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const hasFinePointer =
  typeof window !== 'undefined' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

const playhead = ref(prefersReduced && !props.isModal ? 7.6 : props.initialTime);
const isPlaying = ref(props.isModal ? true : !prefersReduced);
const theaterOpen = ref(false);

const stageHovered = ref(false);
const overCornerDock = ref(false);
const pillFocused = ref(false);
const pillX = ref(0);
const pillY = ref(0);
let targetPillX = 0;
let targetPillY = 0;
let pillInitialized = false;
let hasGlobalPointer = false;
let lastPointerClientX = 0;
let lastPointerClientY = 0;

const useMagneticPill = computed(() => !props.isModal && hasFinePointer && !prefersReduced);
const showMagneticPill = computed(() => {
  if (props.isModal) return false;
  if (!useMagneticPill.value) return true;
  return (stageHovered.value && !overCornerDock.value) || pillFocused.value;
});

const magneticPillStyle = computed(() => {
  if (!useMagneticPill.value || pillFocused.value) return {};
  return {
    left: '0px',
    top: '0px',
    right: 'auto',
    bottom: 'auto',
    transform: `translate3d(${pillX.value.toFixed(1)}px, ${pillY.value.toFixed(1)}px, 0) translate(-50%, -50%) scale(${showMagneticPill.value ? 1 : 0.88})`
  };
});

function getLocalPointFromClient(clientX: number, clientY: number): { x: number; y: number } | null {
  const el = viewportEl.value;
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const scaleX = rect.width / Math.max(1, el.offsetWidth);
  const scaleY = rect.height / Math.max(1, el.offsetHeight);
  return {
    x: (clientX - rect.left) / Math.max(0.1, scaleX),
    y: (clientY - rect.top) / Math.max(0.1, scaleY)
  };
}

function syncPointerToStage(): void {
  if (!useMagneticPill.value || !hasGlobalPointer || theaterOpen.value) return;
  const el = viewportEl.value;
  if (!el) return;

  const rect = el.getBoundingClientRect();
  const insideBounds =
    rect.width > 0 &&
    rect.height > 0 &&
    lastPointerClientX >= rect.left &&
    lastPointerClientX <= rect.right &&
    lastPointerClientY >= rect.top &&
    lastPointerClientY <= rect.bottom;

  if (!insideBounds) {
    stageHovered.value = false;
    overCornerDock.value = false;
    return;
  }

  // Respect overlays (sticky header, modals, drawers) covering the stage during scroll
  const topEl = document.elementFromPoint(lastPointerClientX, lastPointerClientY);
  if (topEl && !el.contains(topEl)) {
    stageHovered.value = false;
    overCornerDock.value = false;
    return;
  }

  const dockRect = cornerDockEl.value?.getBoundingClientRect();
  overCornerDock.value = Boolean(
    dockRect &&
      lastPointerClientX >= dockRect.left &&
      lastPointerClientX <= dockRect.right &&
      lastPointerClientY >= dockRect.top &&
      lastPointerClientY <= dockRect.bottom
  );

  const pt = getLocalPointFromClient(lastPointerClientX, lastPointerClientY);
  if (!pt) return;

  targetPillX = pt.x;
  targetPillY = pt.y;
  if (!stageHovered.value || !pillInitialized) {
    pillX.value = pt.x;
    pillY.value = pt.y;
    pillInitialized = true;
    stageHovered.value = true;
  }
}

function recordPointerClient(event: PointerEvent): boolean {
  if (!useMagneticPill.value || event.pointerType === 'touch') return false;
  hasGlobalPointer = true;
  lastPointerClientX = event.clientX;
  lastPointerClientY = event.clientY;
  return true;
}

function onWindowPointerMove(event: PointerEvent): void {
  if (!recordPointerClient(event)) return;
  syncPointerToStage();
}

function onWindowScrollOrResize(): void {
  if (!hasGlobalPointer || !useMagneticPill.value) return;
  syncPointerToStage();
}

function onDocumentPointerLeave(): void {
  hasGlobalPointer = false;
  stageHovered.value = false;
  overCornerDock.value = false;
}

function onViewportPointerEnter(event: PointerEvent): void {
  if (!recordPointerClient(event)) return;
  syncPointerToStage();
}

function onViewportPointerMove(event: PointerEvent): void {
  if (!recordPointerClient(event)) return;
  syncPointerToStage();
}

function onViewportPointerLeave(event: PointerEvent): void {
  if (!useMagneticPill.value) return;
  const pt = getLocalPointFromClient(event.clientX, event.clientY);
  if (pt) {
    targetPillX = pt.x;
    targetPillY = pt.y;
  }
  stageHovered.value = false;
  overCornerDock.value = false;
}

function onViewportClick(): void {
  if (!props.isModal) {
    openTheaterModal();
  }
}

let rafId = 0;
let lastTs = 0;
let inViewport = true;
let visibilityObserver: IntersectionObserver | undefined;
let resizeObserver: ResizeObserver | undefined;
let canvasCtx: CanvasRenderingContext2D | null = null;
let cw = 0;
let ch = 0;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

const currentChapter = computed(() => {
  const t = playhead.value;
  if (t < 4.6) return chapters[0];
  if (t < 10.6) return chapters[1];
  if (t < 16.4) return chapters[2];
  return chapters[3];
});

const activeScene = computed<'analytics' | 'planner' | 'tracker'>(() => {
  const t = playhead.value;
  if (t < 10.6) return 'analytics';
  if (t < 16.4) return 'planner';
  return 'tracker';
});

const activeRouteLabel = computed(() => {
  if (activeScene.value === 'analytics') return 'evolution/brandSummary';
  if (activeScene.value === 'planner') return 'planner/calendar';
  return 'evolution/web/real-time';
});

// Act 1 logo reveal timing (1.6s -> 4.6s)
const logoOpacity = computed(() => {
  const t = playhead.value;
  const fadeIn = smoothstep(1.5, 2.35, t);
  const fadeOut = 1 - smoothstep(3.95, 4.65, t);
  return fadeIn * fadeOut;
});

const subtitleOpacity = computed(() => {
  const t = playhead.value;
  return smoothstep(2.15, 2.75, t) * (1 - smoothstep(3.85, 4.45, t));
});

const logoScale = computed(() => {
  const t = playhead.value;
  return 0.94 + smoothstep(1.5, 2.5, t) * 0.06 + smoothstep(3.95, 4.65, t) * 0.04;
});

// Acts 2-4 crisp workspace window timing (4.5s -> 22.8s)
const windowOpacity = computed(() => {
  const t = playhead.value;
  const fadeIn = smoothstep(4.45, 5.1, t);
  const fadeOut = 1 - smoothstep(22.1, 22.85, t);
  return fadeIn * fadeOut;
});

const windowScale = computed(() => {
  const t = playhead.value;
  return 0.94 + smoothstep(4.45, 5.2, t) * 0.06 - smoothstep(22.1, 22.9, t) * 0.04;
});

// Act 2: Analytics dynamics
const rangeExpanded = computed(() => playhead.value >= 6.4);
const rangeBlend = computed(() => smoothstep(6.4, 7.15, playhead.value));

const animatedImpressions = computed(() =>
  Math.round(lerp(92000, 184420, rangeBlend.value)).toLocaleString()
);
const animatedReach = computed(() =>
  Math.round(lerp(4358, 6812, rangeBlend.value)).toLocaleString()
);
const animatedClicks = computed(() =>
  Math.round(lerp(1158, 2940, rangeBlend.value)).toLocaleString()
);

const baseBarSpec = [
  { label: '01', date: 'Sep 19', b14: 44, b30: 52, imp: '12,480', reach: '4,890', color: '#4285f4' },
  { label: '02', date: 'Sep 20', b14: 56, b30: 64, imp: '14,910', reach: '5,420', color: '#4285f4' },
  { label: '03', date: 'Sep 21', b14: 38, b30: 49, imp: '11,240', reach: '4,110', color: '#4c73e8' },
  { label: '04', date: 'Sep 22', b14: 48, b30: 71, imp: '16,800', reach: '6,050', color: '#5468ce' },
  { label: '05', date: 'Sep 23', b14: 62, b30: 78, imp: '18,220', reach: '6,490', color: '#34a853' },
  { label: '06', date: 'Sep 24', b14: 54, b30: 66, imp: '15,640', reach: '5,730', color: '#34a853' },
  { label: '07', date: 'Sep 25', b14: 72, b30: 88, imp: '21,490', reach: '7,410', color: '#34a853' },
  { label: '08', date: 'Sep 26', b14: 84, b30: 96, imp: '24,180', reach: '8,290', color: '#f4b400' },
  { label: '09', date: 'Sep 27', b14: 60, b30: 74, imp: '17,920', reach: '6,180', color: '#f4b400' },
  { label: '10', date: 'Sep 28', b14: 74, b30: 92, imp: '22,840', reach: '7,860', color: '#ea4335' }
];

const demoBars = computed(() => {
  const b = rangeBlend.value;
  const enter = smoothstep(4.65, 5.55, playhead.value);
  return baseBarSpec.map((item) => ({
    label: item.label,
    date: item.date,
    pct: Math.round(lerp(item.b14, item.b30, b) * enter),
    impressions: item.imp,
    reach: item.reach,
    color: item.color
  }));
});

const hoveredBarIndex = computed(() => {
  const t = playhead.value;
  if (t < 7.4 || t >= 10.1) return -1;
  if (t < 8.3) return 6;
  if (t < 9.2) return 7;
  return 9;
});

// Act 3: AI Planner dynamics
const fullAiPrompt = 'Launch Q4 collection across IG, LinkedIn & TikTok';
const typedAiPrompt = computed(() => {
  const t = playhead.value;
  if (t < 11.1) return '';
  const progress = Math.min(1, (t - 11.1) / 1.7);
  return fullAiPrompt.slice(0, Math.floor(progress * fullAiPrompt.length));
});
const aiCursorBlink = computed(() => playhead.value >= 11.0 && playhead.value < 13.2);
const aiGenerated = computed(() => playhead.value >= 13.3);
const plannerScheduled = computed(() => playhead.value >= 14.8);

// Act 4: Real-Time Edge Tracker dynamics
const visibleTrackerEvents = [
  { id: 1, country: 'ID', path: 'pageview /pricing', time: 'just now' },
  { id: 2, country: 'SG', path: 'click /bio/studio', time: '2s ago' },
  { id: 3, country: 'GB', path: 'pageview /features', time: '4s ago' },
  { id: 4, country: 'US', path: 'signup /register', time: '7s ago' }
];
const trackerEventCount = computed(() => {
  const t = playhead.value;
  if (t < 16.8) return 1;
  if (t < 17.4) return 2;
  if (t < 18.0) return 3;
  return 4;
});
const reportExported = computed(() => playhead.value >= 19.35);

// Choreographed demo cursor keyframes (x%, y%, clicking)
interface CursorKeyframe {
  t: number;
  x: number;
  y: number;
  click?: boolean;
}

const cursorTrack: CursorKeyframe[] = [
  { t: 5.0, x: 52, y: 66 },
  { t: 6.2, x: 88, y: 20 },
  { t: 6.45, x: 88, y: 20, click: true },
  { t: 7.5, x: 64, y: 62 },
  { t: 8.4, x: 73, y: 56 },
  { t: 9.3, x: 86, y: 58 },
  { t: 10.45, x: 12, y: 39 },
  { t: 10.65, x: 12, y: 39, click: true },
  { t: 12.9, x: 40, y: 51 },
  { t: 13.25, x: 40, y: 51, click: true },
  { t: 14.55, x: 57, y: 51 },
  { t: 14.8, x: 57, y: 51, click: true },
  { t: 16.25, x: 12, y: 49 },
  { t: 16.45, x: 12, y: 49, click: true },
  { t: 17.8, x: 46, y: 56 },
  { t: 19.1, x: 84, y: 20 },
  { t: 19.35, x: 84, y: 20, click: true },
  { t: 21.6, x: 70, y: 42 }
];

const cursorPos = computed(() => {
  const t = playhead.value;
  if (t < 5.0 || t > 22.0) {
    return { x: 52, y: 66, visible: false, clicking: false };
  }
  let a = cursorTrack[0];
  let b = cursorTrack[cursorTrack.length - 1];
  for (let i = 0; i < cursorTrack.length - 1; i += 1) {
    if (t >= cursorTrack[i].t && t <= cursorTrack[i + 1].t) {
      a = cursorTrack[i];
      b = cursorTrack[i + 1];
      break;
    }
  }
  const span = Math.max(0.01, b.t - a.t);
  const ease = smoothstep(0, 1, (t - a.t) / span);
  const clicking = cursorTrack.some((k) => k.click && Math.abs(t - k.t) < 0.22);
  return {
    x: lerp(a.x, b.x, ease),
    y: lerp(a.y, b.y, ease),
    visible: true,
    clicking
  };
});

// Pure black cinema canvas: luminous Antigravity-style spectrum light dome + ambient dust
const dustParticles = Array.from({ length: 72 }, (_, i) => {
  const s1 = Math.sin(i * 78.233 + 11.4) * 43758.5453;
  const s2 = Math.sin(i * 39.17 + 93.1) * 43758.5453;
  const s3 = Math.sin(i * 19.71 + 41.9) * 43758.5453;
  return {
    x: s1 - Math.floor(s1),
    y: s2 - Math.floor(s2),
    r: 0.7 + (s3 - Math.floor(s3)) * 1.4,
    phase: (s1 - Math.floor(s1)) * Math.PI * 2
  };
});

function drawCinemaBackdrop(t: number): void {
  if (!canvasCtx || !cw || !ch) return;
  const c = canvasCtx;
  c.clearRect(0, 0, cw, ch);

  // Pure obsidian theater floor
  c.fillStyle = '#030407';
  c.fillRect(0, 0, cw, ch);

  // Subtle ambient telemetry dust across the dark cinema canvas
  const dustAlphaBase = t < 5.0 || t > 21.8 ? 0.52 : 0.22;
  for (const p of dustParticles) {
    const px = ((p.x + t * 0.004) % 1) * cw;
    const py = ((p.y - t * 0.003 + 1) % 1) * ch;
    const tw = 0.45 + 0.55 * Math.sin(t * 1.4 + p.phase);
    c.fillStyle = `rgba(186, 206, 245, ${(dustAlphaBase * tw * 0.42).toFixed(3)})`;
    c.beginPath();
    c.arc(px, py, p.r, 0, Math.PI * 2);
    c.fill();
  }

  // Act 1 & Outro: Radiant spectrum prism dome blooming from bottom-center (mirrors Antigravity 00:28)
  const introPulse =
    smoothstep(0.05, 0.9, t) * (1 - smoothstep(2.1, 3.6, t)) +
    smoothstep(22.2, 23.2, t) * (1 - smoothstep(23.5, 24.0, t)) * 0.7;

  if (introPulse > 0.01) {
    const domeCx = cw * 0.5;
    const domeCy = ch * 0.96;
    const domeR = Math.min(cw, ch) * (0.48 + introPulse * 0.28);

    const glow = c.createRadialGradient(domeCx, domeCy, domeR * 0.08, domeCx, domeCy, domeR * 1.25);
    glow.addColorStop(0, `rgba(255, 236, 179, ${(0.55 * introPulse).toFixed(3)})`);
    glow.addColorStop(0.28, `rgba(234, 67, 53, ${(0.34 * introPulse).toFixed(3)})`);
    glow.addColorStop(0.55, `rgba(52, 168, 83, ${(0.24 * introPulse).toFixed(3)})`);
    glow.addColorStop(0.8, `rgba(66, 133, 244, ${(0.22 * introPulse).toFixed(3)})`);
    glow.addColorStop(1, 'rgba(66, 133, 244, 0)');
    c.fillStyle = glow;
    c.fillRect(0, 0, cw, ch);

    // Dotted 3D spectral arch mesh rising like Antigravity's iconic intro beam
    const rings = 9;
    const cols = 28;
    const stops: Array<[number, number, number]> = [
      [66, 133, 244],
      [52, 168, 83],
      [251, 188, 4],
      [234, 67, 53]
    ];
    for (let r = 1; r <= rings; r += 1) {
      const fracR = r / rings;
      const radX = cw * (0.09 + fracR * 0.22) * (0.75 + introPulse * 0.35);
      const radY = ch * (0.18 + fracR * 0.56) * (0.7 + introPulse * 0.35);
      const stopIdx = Math.min(stops.length - 1, Math.floor((1 - fracR) * stops.length));
      const rgb = stops[stopIdx];
      for (let k = 0; k <= cols; k += 1) {
        const ang = Math.PI + (k / cols) * Math.PI;
        const x = domeCx + Math.cos(ang) * radX;
        const y = domeCy + Math.sin(ang) * radY;
        const edgeFade = Math.sin((k / cols) * Math.PI);
        const dotAlpha = introPulse * edgeFade * (0.35 + (1 - fracR) * 0.65);
        c.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${dotAlpha.toFixed(3)})`;
        c.beginPath();
        c.arc(x, y, 1.3 + (1 - fracR) * 1.4, 0, Math.PI * 2);
        c.fill();
      }
    }
  }
}

function tick(ts: number): void {
  if (!lastTs) lastTs = ts;
  const dt = Math.min(0.08, (ts - lastTs) * 0.001);
  lastTs = ts;

  const canAdvance = isPlaying.value && (props.isModal || (inViewport && !theaterOpen.value));
  if (canAdvance) {
    playhead.value = (playhead.value + dt) % TOTAL_DURATION;
  }

  if (useMagneticPill.value && hasGlobalPointer && (stageHovered.value || inViewport)) {
    syncPointerToStage();
  }

  if (useMagneticPill.value && pillInitialized) {
    const follow = 1 - Math.exp(-dt * 14);
    pillX.value += (targetPillX - pillX.value) * follow;
    pillY.value += (targetPillY - pillY.value) * follow;
  }

  drawCinemaBackdrop(playhead.value);
  rafId = requestAnimationFrame(tick);
}

function resizeCanvas(): void {
  const el = introCanvas.value;
  if (!el || !canvasCtx) return;
  cw = el.clientWidth;
  ch = el.clientHeight;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  el.width = Math.round(cw * ratio);
  el.height = Math.round(ch * ratio);
  canvasCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawCinemaBackdrop(playhead.value);
}

function togglePlay(): void {
  isPlaying.value = !isPlaying.value;
}

function seekTo(seconds: number): void {
  playhead.value = Math.max(0, Math.min(TOTAL_DURATION - 0.05, seconds));
  drawCinemaBackdrop(playhead.value);
}

function onScrubClick(event: MouseEvent): void {
  const target = event.currentTarget as HTMLElement | null;
  if (!target) return;
  const rect = target.getBoundingClientRect();
  const frac = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
  seekTo(frac * TOTAL_DURATION);
}

const theaterDialogRef = ref<HTMLElement | null>(null);
let lastTriggerEl: HTMLElement | null = null;

function getTheaterFocusables(): HTMLElement[] {
  const root = theaterDialogRef.value;
  if (!root) return [];
  const selector =
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement
  );
}

function openTheaterModal(): void {
  lastTriggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  theaterOpen.value = true;
  void nextTick(() => {
    const focusables = getTheaterFocusables();
    const closeBtn = theaterDialogRef.value?.querySelector<HTMLElement>('.bm-cinema__hud-btn--close');
    (closeBtn ?? focusables[0] ?? theaterDialogRef.value)?.focus();
  });
}

function closeTheaterModal(): void {
  if (!theaterOpen.value) return;
  theaterOpen.value = false;
  void nextTick(() => {
    const fallbackTrigger = stageRoot.value?.querySelector<HTMLElement>('.bm-cinema__play-intro') ?? null;
    const target = lastTriggerEl && lastTriggerEl.isConnected ? lastTriggerEl : fallbackTrigger;
    target?.focus();
    lastTriggerEl = null;
  });
}

function onKeyDown(event: KeyboardEvent): void {
  if (props.isModal) {
    if (event.key === 'Escape') {
      emit('close');
    } else if (event.code === 'Space' && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      togglePlay();
    }
    return;
  }

  if (!theaterOpen.value) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    closeTheaterModal();
    return;
  }

  if (event.key === 'Tab') {
    const focusables = getTheaterFocusables();
    if (focusables.length === 0) {
      event.preventDefault();
      theaterDialogRef.value?.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey) {
      if (!active || active === first || !theaterDialogRef.value?.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !theaterDialogRef.value?.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }
}

function formatTime(sec: number): string {
  const whole = Math.floor(sec);
  return `0:${String(whole).padStart(2, '0')}`;
}

onMounted(() => {
  const el = introCanvas.value;
  canvasCtx = el?.getContext('2d') ?? null;
  resizeCanvas();

  if (el && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(resizeCanvas);
    resizeObserver.observe(el);
  }
  if (!props.isModal && stageRoot.value && typeof IntersectionObserver !== 'undefined') {
    visibilityObserver = new IntersectionObserver(
      ([entry]) => {
        inViewport = entry.isIntersecting;
      },
      { threshold: 0.1 }
    );
    visibilityObserver.observe(stageRoot.value);
  }
  window.addEventListener('keydown', onKeyDown);
  if (!props.isModal) {
    window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
    window.addEventListener('scroll', onWindowScrollOrResize, { passive: true });
    window.addEventListener('resize', onWindowScrollOrResize, { passive: true });
    document.addEventListener('pointerleave', onDocumentPointerLeave, { passive: true });
  }
  rafId = requestAnimationFrame(tick);
});

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId);
  resizeObserver?.disconnect();
  visibilityObserver?.disconnect();
  window.removeEventListener('keydown', onKeyDown);
  if (!props.isModal) {
    window.removeEventListener('pointermove', onWindowPointerMove);
    window.removeEventListener('scroll', onWindowScrollOrResize);
    window.removeEventListener('resize', onWindowScrollOrResize);
    document.removeEventListener('pointerleave', onDocumentPointerLeave);
  }
});
</script>

<style scoped>
.bm-cinema {
  position: relative;
  width: 100%;
  border-radius: 32px;
  overflow: hidden;
  background: #030407;
  border: 1px solid rgba(255, 255, 255, 0.08);
  box-shadow: 0 36px 96px -24px rgba(11, 12, 16, 0.44);
}

.bm-cinema--modal {
  border-radius: 22px;
  border-color: rgba(255, 255, 255, 0.14);
  box-shadow: 0 40px 110px rgba(0, 0, 0, 0.72);
}

.bm-cinema__viewport {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  min-height: clamp(520px, 84svh, 920px);
  max-height: 92svh;
  background: #030407;
  overflow: hidden;
  user-select: none;
}

.bm-cinema--modal .bm-cinema__viewport {
  min-height: 440px;
  max-height: 82svh;
}

.bm-cinema__canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}

/* Act 1 centered logo reveal */
.bm-cinema__logo-reveal {
  position: absolute;
  left: 50%;
  top: 48%;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  will-change: transform, opacity;
}

.bm-cinema__wordmark {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 14px;
}

.bm-cinema__brand-lockup {
  color: #ffffff;
  filter: drop-shadow(0 0 24px rgba(16, 185, 129, 0.22));
}

.bm-cinema__brand-sub {
  font-family: var(--font-display);
  font-size: clamp(0.8rem, 1.25vw, 1rem);
  color: #9aa4b6;
  letter-spacing: -0.01em;
}

/* Acts 2-4 crisp floating light workspace window on pure black */
.bm-demo-win-shell {
  position: absolute;
  left: 50%;
  top: 49%;
  z-index: 3;
  width: min(82%, 1180px);
  height: 78%;
  pointer-events: none;
  will-change: transform, opacity;
}

.bm-demo-win {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 14px;
  background: #ffffff;
  color: #121316;
  border: 1px solid rgba(255, 255, 255, 0.35);
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.65);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  font-family: var(--font-display);
}

.bm-demo-win__chrome {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 14px;
  background: #f5f7fa;
  border-bottom: 1px solid #e6e9ef;
  flex-shrink: 0;
}

.bm-demo-win__lights {
  display: inline-flex;
  gap: 6px;
}

.bm-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
}

.bm-dot--red { background: #ff5f57; }
.bm-dot--yellow { background: #febc2e; }
.bm-dot--green { background: #28c840; }

.bm-demo-win__url {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 12px;
  border-radius: 9999px;
  background: #ffffff;
  border: 1px solid #e5e8ef;
  font-family: var(--font-mono);
  font-size: 11px;
  color: #555e6d;
}

.bm-demo-win__lock {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #34a853;
}

.bm-demo-win__edge-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  color: #166534;
  background: #eaf8ee;
  padding: 3px 9px;
  border-radius: 9999px;
}

.bm-demo-win__pulse {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #34a853;
}

.bm-demo-win__body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 170px minmax(0, 1fr);
}

.bm-demo-rail {
  background: #f8f9fc;
  border-right: 1px solid #eaedf3;
  padding: 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bm-demo-rail__brand {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px 10px;
  font-size: 12.5px;
  font-weight: 600;
  color: #121316;
}

.bm-demo-rail__item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 500;
  color: #586272;
  transition: background-color 180ms ease, color 180ms ease;
}

.bm-demo-rail__item--active {
  background: #e9f0fe;
  color: #1967d2;
  font-weight: 600;
}

.bm-rail-ico {
  width: 7px;
  height: 7px;
  border-radius: 2px;
}

.bm-rail-ico--blue { background: #4285f4; }
.bm-rail-ico--green { background: #34a853; }
.bm-rail-ico--amber { background: #f4b400; }
.bm-rail-ico--slate { background: #9ca5b5; }

.bm-demo-rail__footer {
  margin-top: auto;
  padding: 8px;
  border-radius: 8px;
  background: #ffffff;
  border: 1px solid #e7eaf0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.bm-demo-rail__plan {
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: #1a73e8;
}

.bm-demo-rail__channels {
  font-size: 11px;
  color: #5b6474;
}

.bm-demo-main {
  padding: 14px 18px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: #ffffff;
}

.bm-demo-pane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bm-demo-pane__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.bm-demo-pane__kicker {
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  color: #4b5563;
}

.bm-demo-pane__title {
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: #121316;
}

.bm-demo-range-pills {
  display: inline-flex;
  padding: 3px;
  border-radius: 9999px;
  background: #f1f3f7;
  gap: 2px;
}

.bm-demo-range-pills span {
  padding: 4px 11px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
  color: #5f6878;
}

.bm-demo-range-pills span.is-on {
  background: #121316;
  color: #ffffff;
}

/* KPI strip */
.bm-demo-kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.bm-demo-kpi {
  padding: 10px 12px;
  border-radius: 10px;
  background: #f8f9fc;
  border: 1px solid #eaedf3;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.bm-demo-kpi__label {
  font-size: 11px;
  color: #4b5563;
}

.bm-demo-kpi__val {
  font-size: clamp(1rem, 1.9vw, 1.38rem);
  font-weight: 600;
  letter-spacing: -0.03em;
  color: #121316;
}

.bm-demo-kpi__delta {
  font-size: 11px;
  font-weight: 600;
  color: #137333;
}

/* Analytics Bar Chart */
.bm-demo-chart-card {
  position: relative;
  flex: 1;
  min-height: 120px;
  padding: 16px 14px 10px;
  border-radius: 12px;
  background: #f9fafc;
  border: 1px solid #eaedf3;
  display: flex;
  flex-direction: column;
}

.bm-demo-chart-bars {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(10, minmax(0, 1fr));
  align-items: end;
  gap: 8px;
}

.bm-demo-bar-col {
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  align-items: center;
  gap: 5px;
}

.bm-demo-bar {
  width: 68%;
  max-width: 28px;
  border-radius: 6px 6px 2px 2px;
  opacity: 0.85;
  transition: opacity 150ms ease, transform 150ms ease;
}

.bm-demo-bar-col.is-hovered .bm-demo-bar {
  opacity: 1;
  transform: scaleX(1.12);
}

.bm-demo-bar-lbl {
  font-family: var(--font-mono);
  font-size: 10px;
  color: #4b5563;
}

.bm-demo-tooltip {
  position: absolute;
  top: 10px;
  padding: 7px 11px;
  border-radius: 9px;
  background: #121316;
  color: #ffffff;
  display: flex;
  flex-direction: column;
  gap: 1px;
  font-size: 11px;
  box-shadow: 0 10px 24px rgba(18, 19, 22, 0.25);
  transition: left 240ms ease;
}

.bm-demo-tooltip__sub {
  color: #8ab4f8;
  font-size: 10.5px;
}

/* Act 3: Planner & AI Composer */
.bm-demo-chip {
  padding: 4px 10px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
  background: #eef2ff;
  color: #3730a3;
}

.bm-demo-chip--green {
  background: #e6f4ea;
  color: #137333;
}

.bm-demo-planner-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 1.15fr 1fr;
  gap: 12px;
}

.bm-demo-ai-box {
  padding: 12px;
  border-radius: 12px;
  background: #f8f9fc;
  border: 1px solid #eaedf3;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bm-demo-ai-box__label {
  font-size: 11px;
  font-weight: 600;
  color: #5b6474;
}

.bm-demo-ai-input {
  min-height: 36px;
  padding: 8px 10px;
  border-radius: 8px;
  background: #ffffff;
  border: 1px solid #d7dce5;
  font-size: 12px;
  color: #121316;
  display: flex;
  align-items: center;
}

.bm-demo-caret {
  display: inline-block;
  width: 2px;
  height: 14px;
  margin-left: 2px;
  background: #1a73e8;
}

.bm-demo-ai-btn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bm-demo-btn {
  display: inline-flex;
  align-items: center;
  padding: 5px 10px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
  background: #e8f0fe;
  color: #1967d2;
}

.bm-demo-btn--dark {
  background: #121316;
  color: #ffffff;
}

.bm-demo-btn--active,
.bm-demo-btn--green {
  background: #188038;
  color: #ffffff;
}

.bm-demo-ai-result {
  flex: 1;
  padding: 9px 10px;
  border-radius: 8px;
  background: #ffffff;
  border: 1px dashed #d6dce6;
  font-size: 11.5px;
  line-height: 1.45;
  color: #4b5563;
}

.bm-demo-ai-result.is-ready {
  border-style: solid;
  border-color: #c6dafc;
  background: #f4f8ff;
  color: #121316;
}

.bm-demo-ai-result p {
  margin: 3px 0 0;
}

.bm-demo-ai-placeholder {
  color: #4b5563;
}

.bm-demo-cal {
  padding: 12px;
  border-radius: 12px;
  background: #f8f9fc;
  border: 1px solid #eaedf3;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bm-demo-cal__head {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  text-align: center;
  font-size: 10.5px;
  font-weight: 600;
  color: #4b5563;
}

.bm-demo-cal__slots {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bm-cal-card {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 11.5px;
  font-weight: 600;
}

.bm-cal-card--blue { background: #e8f0fe; color: #1967d2; }
.bm-cal-card--amber { background: #fef7e0; color: #8c4d00; }

.bm-cal-card--new {
  background: #eef2ff;
  color: #3730a3;
  opacity: 0;
  transform: translateY(8px) scale(0.96);
  transition: opacity 280ms ease, transform 300ms ease;
}

.bm-cal-card--green { background: #e6f4ea; color: #137333; }
.bm-cal-card--coral { background: #fce8e6; color: #c5221f; }

.bm-cal-card--new.is-placed {
  opacity: 1;
  transform: translateY(0) scale(1);
}

/* Act 4: Real-Time Web Tracker */
.bm-demo-tracker-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 1.1fr 1fr;
  gap: 12px;
}

.bm-demo-map {
  position: relative;
  padding: 12px;
  border-radius: 12px;
  background: #0f131c;
  color: #f5f7fa;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  background-image: radial-gradient(rgba(138, 180, 248, 0.18) 1px, transparent 1px);
  background-size: 14px 14px;
}

.bm-demo-map__label {
  font-size: 11px;
  font-weight: 600;
  color: #8ab4f8;
}

.bm-demo-map__grid {
  position: relative;
  flex: 1;
  min-height: 92px;
}

.bm-map-node {
  position: absolute;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  color: #e6ebf5;
}

.bm-map-node i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #34a853;
  box-shadow: 0 0 0 4px rgba(52, 168, 83, 0.28);
}

.bm-map-node--id { left: 58%; top: 62%; }
.bm-map-node--sg { left: 48%; top: 44%; }
.bm-map-node--eu { left: 32%; top: 20%; }
.bm-map-node--us { left: 10%; top: 34%; }

.bm-demo-map__stat {
  font-size: 11.5px;
  color: #b7c1d4;
}

.bm-demo-map__stat strong {
  color: #ffffff;
}

.bm-demo-log {
  padding: 12px;
  border-radius: 12px;
  background: #f8f9fc;
  border: 1px solid #eaedf3;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bm-demo-log__head {
  font-size: 11px;
  font-weight: 600;
  color: #5b6474;
}

.bm-demo-log__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 7px;
  background: #ffffff;
  border: 1px solid #e7eaf0;
  font-size: 11px;
  transition: opacity 220ms ease;
}

.bm-log-tag {
  padding: 2px 6px;
  border-radius: 4px;
  background: #e8f0fe;
  color: #1967d2;
  font-weight: 700;
  font-size: 10px;
}

.bm-demo-log__row code {
  flex: 1;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: #121316;
}

.bm-demo-log__row small {
  color: #4b5563;
  font-size: 10px;
}

.bm-demo-toast {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 10px;
  background: #e6f4ea;
  border: 1px solid #b7e1c4;
  color: #137333;
  font-size: 11.5px;
  font-weight: 600;
  opacity: 0;
  transform: translateY(6px);
  transition: opacity 260ms ease, transform 260ms ease;
}

.bm-demo-toast.is-shown {
  opacity: 1;
  transform: translateY(0);
}

.bm-demo-toast__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #188038;
}

/* Precision demo cursor */
.bm-demo-cursor {
  position: absolute;
  z-index: 8;
  pointer-events: none;
  transform: translate(-3px, -3px);
  transition: opacity 200ms ease;
}

.bm-demo-cursor__ring {
  position: absolute;
  left: -8px;
  top: -8px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 2px solid #4285f4;
  background: rgba(66, 133, 244, 0.18);
  animation: bm-click-ping 320ms ease-out;
}

@keyframes bm-click-ping {
  0% { transform: scale(0.45); opacity: 0.9; }
  100% { transform: scale(1.7); opacity: 0; }
}

.bm-cinema__viewport--interactive {
  cursor: pointer;
}

.bm-cinema__viewport--hide-cursor,
.bm-cinema__viewport--hide-cursor .bm-cinema__canvas,
.bm-cinema__viewport--hide-cursor .bm-cinema__play-intro {
  cursor: none;
}

/* Antigravity-signature floating white pill CTA ("Play intro") */
.bm-cinema__play-intro {
  position: absolute;
  right: clamp(18px, 3vw, 38px);
  top: 52%;
  transform: translateY(-50%);
  z-index: 6;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  min-height: 46px;
  padding: 0 22px;
  border: 0;
  border-radius: 9999px;
  background: #ffffff;
  color: #121316;
  font-family: var(--font-display);
  font-size: 14.5px;
  font-weight: 500;
  letter-spacing: -0.01em;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.36);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  will-change: transform, opacity;
  transition: opacity 220ms ease, box-shadow 180ms ease, background-color 160ms ease;
}

.bm-cinema__play-intro--visible {
  opacity: 1;
  pointer-events: auto;
}

.bm-cinema__play-intro--magnetic:not(:focus-visible) {
  pointer-events: none;
}

.bm-cinema__play-intro:hover {
  background: #f5f7fa;
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
}

/* Minimal bottom-right corner controls on inline stage */
.bm-cinema__corner-dock {
  position: absolute;
  right: clamp(14px, 2vw, 24px);
  bottom: clamp(14px, 2vw, 22px);
  z-index: 7;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  transition: opacity 220ms ease;
}

.bm-cinema__corner-dock--dim {
  opacity: 0.42;
}

.bm-cinema__corner-dock:hover,
.bm-cinema__corner-dock:focus-within {
  opacity: 1;
}

.bm-cinema__corner-circle {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: #ffffff;
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 160ms ease, transform 180ms ease, border-color 160ms ease;
}

.bm-cinema__corner-circle:hover {
  background: rgba(255, 255, 255, 0.24);
  border-color: rgba(255, 255, 255, 0.34);
  transform: scale(1.05);
}

.bm-cinema__corner-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 15px;
  border-radius: 9999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(14, 16, 22, 0.68);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: #e6ebf5;
  font-family: var(--font-display);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 160ms ease, border-color 160ms ease, color 160ms ease;
}

.bm-cinema__corner-pill:hover {
  background: rgba(255, 255, 255, 0.18);
  border-color: rgba(255, 255, 255, 0.3);
  color: #ffffff;
}

/* Subtle bottom HUD */
.bm-cinema__hud {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 10px;
  z-index: 6;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  padding: 0 clamp(12px, 2vw, 22px);
}

.bm-cinema__hud-left,
.bm-cinema__hud-right,
.bm-cinema__chapters {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.bm-cinema__hud-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 14px;
  border-radius: 9999px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(14, 16, 22, 0.78);
  backdrop-filter: blur(10px);
  color: #f3f5f9;
  font-family: var(--font-display);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 160ms ease, border-color 160ms ease;
}

.bm-cinema__hud-btn:hover {
  background: rgba(28, 32, 44, 0.94);
  border-color: rgba(255, 255, 255, 0.3);
}

.bm-cinema__hud-btn--close {
  background: #ffffff;
  color: #121316;
  border-color: #ffffff;
}

.bm-cinema__hud-btn--close:hover {
  background: #e9ecf2;
}

.bm-cinema__chapter-badge,
.bm-cinema__time {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: #b4bece;
  background: rgba(14, 16, 22, 0.68);
  padding: 6px 11px;
  border-radius: 9999px;
}

.bm-cinema__ch-pill {
  min-height: 44px;
  padding: 0 14px;
  border-radius: 9999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: #cbd3e1;
  font-family: var(--font-display);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.bm-cinema__ch-pill.is-active {
  background: #ffffff;
  color: #121316;
  border-color: #ffffff;
}

/* Bottom hairline timeline scrubber */
.bm-cinema__scrubber {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 7;
  height: 14px;
  padding: 10px 0 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  display: flex;
  align-items: flex-end;
}

.bm-cinema__scrubber-track {
  width: 100%;
  height: 3px;
  background: rgba(255, 255, 255, 0.14);
  overflow: hidden;
}

.bm-cinema__scrubber-fill {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, #4285f4 0%, #34a853 45%, #fbbc04 75%, #ea4335 100%);
}

/* Fullscreen Theater Modal */
.bm-theater-backdrop {
  position: fixed;
  inset: 0;
  z-index: 200;
  background: rgba(4, 5, 9, 0.88);
  backdrop-filter: blur(16px);
  display: grid;
  place-items: center;
  padding: clamp(14px, 3vw, 40px);
}

.bm-theater-shell {
  width: min(1220px, 100%);
}

@media (max-width: 820px) {
  .bm-cinema__viewport {
    aspect-ratio: auto;
    min-height: 460px;
  }

  .bm-demo-win-shell {
    width: 92%;
    height: 70%;
    top: 43%;
  }

  .bm-demo-win__body {
    grid-template-columns: minmax(0, 1fr);
  }

  .bm-demo-rail {
    display: none;
  }

  .bm-demo-planner-grid,
  .bm-demo-tracker-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .bm-demo-cal,
  .bm-demo-log {
    display: none;
  }

  .bm-cinema__play-intro {
    top: auto;
    bottom: 66px;
    right: 16px;
    transform: none;
  }

  .bm-cinema__play-intro:hover {
    transform: scale(1.03);
  }

  .bm-cinema__chapter-badge,
  .bm-cinema__time {
    display: none;
  }
}
</style>
