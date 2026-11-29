<template>
  <div ref="landing" class="bm-public-page bm-ag-landing">
    <a href="#landing-main" class="bm-skip-link">Skip to content</a>
    <BrandHeaderPublic :show-announcement="true" />

    <main id="landing-main" tabindex="-1">
      <!-- 1. Centered Weightless Liftoff Hero (Antigravity Signature) -->
      <section ref="heroSection" class="bm-ag-hero" aria-labelledby="landing-title">
        <HeroSignalField :dark="store.theme === 'dark'" :scroll-progress="heroScroll" variant="hero" />

        <div class="bm-ag-hero__content" :style="heroLiftStyle">
          <div class="bm-ag-hero__lockup bm-enter-1">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <defs>
                <linearGradient id="bm-hero-prism" x1="3" y1="20" x2="21" y2="4" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stop-color="#4285f4" />
                  <stop offset="52%" stop-color="#34a853" />
                  <stop offset="100%" stop-color="#fbbc04" />
                </linearGradient>
              </defs>
              <path
                d="M4.2 19.2L10.9 4.5C11.35 3.55 12.65 3.55 13.1 4.5L19.8 19.2C20.22 20.12 19.22 21.02 18.36 20.48L13.15 17.22C12.44 16.78 11.56 16.78 10.85 17.22L5.64 20.48C4.78 21.02 3.78 20.12 4.2 19.2Z"
                fill="url(#bm-hero-prism)"
              />
            </svg>
            <span>BeeloftMetric</span>
          </div>

          <h1 id="landing-title" class="bm-ag-hero__title">
            <span class="bm-line-mask"><span class="bm-line-inner bm-enter-2">Experience clarity across</span></span>
            <span class="bm-line-mask"><span class="bm-line-inner bm-enter-3">every brand you publish</span></span>
          </h1>

          <p class="bm-ag-hero__sub bm-enter-4">
            Real-time social analytics, multi-brand scheduling, and 3D visitor tracking on Cloudflare Edge.
          </p>

          <div class="bm-ag-hero__actions bm-enter-5">
            <a href="#showcase" class="bm-public-button">
              Try live demo
            </a>
            <router-link
              :to="store.isAuthenticated ? '/evolution/brandSummary' : '/register'"
              class="bm-public-button bm-public-button--primary"
            >
              <span>{{ store.isAuthenticated ? 'Open workspace' : 'Start 7-day free trial' }}</span>
              <span aria-hidden="true">↗</span>
            </router-link>
          </div>
        </div>

        <a
          href="#showcase"
          class="bm-scroll-cue"
          :style="{ opacity: Math.max(0, 1 - heroScroll * 3.2) }"
        >
          <span>Scroll to explore</span>
          <span aria-hidden="true">↓</span>
        </a>
      </section>

      <!-- 2. Scroll-Scrubbed Obsidian Live Product Stage -->
      <section id="showcase" ref="showcaseSection" class="bm-ag-container bm-ag-stage-section" aria-label="Interactive product stage">
        <div class="bm-ag-stage" :style="stageStyle">
          <div class="bm-ag-stage__bar">
            <div class="bm-ag-stage__brand">
              <span class="bm-stage-dot" aria-hidden="true"></span>
              <span>BeeloftMetric Live Workspace Preview</span>
            </div>
            <div class="bm-stage-tabs" role="tablist" aria-label="Interactive preview modes">
              <button
                type="button"
                role="tab"
                class="bm-stage-tab"
                :class="{ 'bm-stage-tab--active': stageTab === 'analytics' }"
                :aria-selected="stageTab === 'analytics'"
                @click="stageTab = 'analytics'"
              >
                Analytics Chart
              </button>
              <button
                type="button"
                role="tab"
                class="bm-stage-tab"
                :class="{ 'bm-stage-tab--active': stageTab === 'ai' }"
                :aria-selected="stageTab === 'ai'"
                @click="stageTab = 'ai'"
              >
                AI Caption Composer
              </button>
              <button
                type="button"
                role="tab"
                class="bm-stage-tab"
                :class="{ 'bm-stage-tab--active': stageTab === 'tracker' }"
                :aria-selected="stageTab === 'tracker'"
                @click="stageTab = 'tracker'"
              >
                Live Web Tracker
              </button>
            </div>
          </div>

          <div class="bm-ag-stage__body">
            <!-- Stage Tab 1: Interactive Analytics Demo -->
            <section
              v-if="stageTab === 'analytics'"
              id="analytics-demo"
              class="bm-stage-pane"
              aria-labelledby="analytics-demo-title"
              tabindex="-1"
            >
              <div class="bm-stage-pane__head">
                <div>
                  <span class="bm-stage-kicker">Sample data</span>
                  <h2 id="analytics-demo-title">Brand Summary trend</h2>
                </div>
                <div class="bm-stage-controls">
                  <label for="stage-days" class="sr-only">Demo date range</label>
                  <select id="stage-days" v-model.number="demoDays" class="bm-stage-select">
                    <option v-for="days in [7, 14, 30]" :key="days" :value="days">Last {{ days }} days</option>
                  </select>
                </div>
              </div>

              <dl class="bm-stage-kpis" aria-live="polite">
                <div class="bm-stage-kpi">
                  <dt>Total impressions</dt>
                  <dd class="tabular-nums">{{ demoImpressions.toLocaleString() }}</dd>
                </div>
                <div class="bm-stage-kpi">
                  <dt>Average daily reach</dt>
                  <dd class="tabular-nums">{{ demoAverageReach.toLocaleString() }}</dd>
                </div>
                <div class="bm-stage-kpi">
                  <dt>Estimated clicks</dt>
                  <dd class="tabular-nums">{{ demoTotalClicks.toLocaleString() }}</dd>
                </div>
              </dl>

              <InteractiveMetricChart :key="demoDays" :series="demoSeries" />
            </section>

            <!-- Stage Tab 2: Live Workers AI Caption Composer -->
            <section v-else-if="stageTab === 'ai'" class="bm-stage-pane" aria-label="Live caption composer">
              <div class="bm-stage-pane__head">
                <div>
                  <span class="bm-stage-kicker">Live Workers AI endpoint</span>
                  <h2>Draft a LinkedIn post in Indonesian</h2>
                </div>
                <code class="bm-stage-endpoint">POST /api/v2/integrations/ai/natural-language-scheduling</code>
              </div>

              <form class="bm-stage-ai-form" @submit.prevent="runAiComposer">
                <label for="hero-ai-input" class="sr-only">Post topic</label>
                <input
                  id="hero-ai-input"
                  v-model="aiPrompt"
                  type="text"
                  class="bm-stage-input"
                  placeholder="Describe what you are announcing..."
                  required
                />
                <button type="submit" class="bm-stage-submit" :disabled="aiLoading">
                  {{ aiLoading ? 'Drafting...' : 'Generate draft' }}
                </button>
              </form>

              <div class="bm-stage-ai-actions">
                <button
                  type="button"
                  class="bm-stage-text-btn"
                  @click="aiPrompt = 'Tulis pengumuman peluncuran koleksi akhir tahun untuk LinkedIn'"
                >
                  Insert sample Indonesian prompt
                </button>
              </div>

              <p v-if="aiError" class="bm-stage-alert" role="alert">{{ aiError }}</p>
              <div v-if="aiResult" class="bm-stage-output" role="status">{{ aiResult }}</div>
            </section>

            <!-- Stage Tab 3: Live First-Party Web Tracker -->
            <section v-else class="bm-stage-pane" aria-label="Live web attribution tracker">
              <div class="bm-stage-pane__head">
                <div>
                  <span class="bm-stage-kicker">First-party telemetry</span>
                  <h2>Live Cloudflare Edge attribution log</h2>
                </div>
                <button type="button" class="bm-stage-outline-btn" @click="loadTelemetry">
                  Refresh session log
                </button>
              </div>

              <p class="bm-stage-desc">
                Your current browser session is captured directly via <code>/tracker.js</code> and persisted in Cloudflare D1.
              </p>

              <dl class="bm-stage-telemetry">
                <div>
                  <dt>Visitor ID</dt>
                  <dd>{{ snapshot.visitorId || 'Initializing...' }}</dd>
                </div>
                <div>
                  <dt>Session cookie</dt>
                  <dd>{{ snapshot.cookie || 'Pending session' }}</dd>
                </div>
                <div>
                  <dt>Latest event</dt>
                  <dd v-if="recentEvents.length">
                    {{ recentEvents[0].eventName }} on {{ recentEvents[0].path }} ({{ recentEvents[0].timestamp.slice(11, 19) }})
                  </dd>
                  <dd v-else>Waiting for a session event.</dd>
                </div>
                <div>
                  <dt>Edge API status</dt>
                  <dd>{{ readiness || 'Checking...' }}</dd>
                </div>
              </dl>
            </section>
          </div>
        </div>
      </section>

      <!-- 3. Sticky Split Narrative Chapters (Antigravity Scroll Storytelling) -->
      <section id="capabilities" class="bm-ag-container bm-ag-sticky-section" aria-labelledby="cap-heading">
        <div class="bm-ag-sticky-rail">
          <p class="bm-ag-eyebrow">Platform architecture</p>
          <h2 id="cap-heading">From live signal to scheduled post.</h2>
          <p class="bm-ag-sticky-sub">
            Every workflow lives in one isolated multi-brand workspace with zero spreadsheet copy-pasting.
          </p>

          <ol class="bm-chapter-nav" aria-label="Platform capabilities">
            <li v-for="(chapter, idx) in chapters" :key="chapter.id">
              <button
                type="button"
                class="bm-chapter-btn"
                :class="{ 'bm-chapter-btn--active': activeChapter === idx }"
                @click="scrollToChapter(chapter.id)"
              >
                <span class="bm-chapter-num tabular-nums">0{{ idx + 1 }}</span>
                <span>{{ chapter.shortTitle }}</span>
              </button>
            </li>
          </ol>
        </div>

        <div class="bm-ag-chapters">
          <article
            v-for="(chapter, idx) in chapters"
            :id="chapter.id"
            :key="chapter.id"
            :data-chapter-index="idx"
            data-scroll-reveal
            class="bm-chapter-card"
            :class="{ 'bm-chapter-card--active': activeChapter === idx }"
          >
            <div class="bm-chapter-card__meta">
              <span class="bm-chapter-index tabular-nums">0{{ idx + 1 }}</span>
              <span class="bm-chapter-tag">{{ chapter.tag }}</span>
            </div>
            <h3>{{ chapter.title }}</h3>
            <p class="bm-chapter-body">{{ chapter.description }}</p>

            <ul class="bm-chapter-list">
              <li v-for="point in chapter.points" :key="point">{{ point }}</li>
            </ul>

            <router-link :to="workspaceLink(chapter.to)" class="bm-chapter-link">
              <span>{{ chapter.cta }}</span>
              <span aria-hidden="true">↗</span>
            </router-link>
          </article>
        </div>
      </section>

      <!-- 4. Asymmetric Use Cases Band -->
      <section id="use-cases" class="bm-ag-container bm-ag-usecases" aria-labelledby="usecases-heading">
        <div class="bm-ag-section-head" data-scroll-reveal>
          <p class="bm-ag-eyebrow">Built for real teams</p>
          <h2 id="usecases-heading">One workspace across every workflow.</h2>
        </div>

        <div class="bm-usecase-row">
          <article class="bm-usecase-card bm-usecase-card--lead" data-scroll-reveal>
            <span class="bm-usecase-kicker">Agencies &amp; Studios</span>
            <h3>Manage every client brand in isolated workspaces.</h3>
            <p>
              Switch brands with Ctrl+K, assign team approval tasks, share public Reporting Studio decks, and export white-label PDF 1.4 or CSV summaries in one click.
            </p>
            <router-link :to="workspaceLink('/reporting')" class="bm-usecase-link">
              Explore Reporting &amp; Studio ↗
            </router-link>
          </article>

          <article class="bm-usecase-card" data-scroll-reveal>
            <span class="bm-usecase-kicker">Creators &amp; Founders</span>
            <h3>Turn bio clicks into measurable growth.</h3>
            <p>
              Publish custom SmartLinks at <code>/bio/:slug</code>, monitor every outbound tap, and reply to comments automatically with Comment-to-DM flows.
            </p>
            <router-link :to="workspaceLink('/smartlink')" class="bm-usecase-link">
              Open SmartLinks Studio ↗
            </router-link>
          </article>
        </div>

        <article class="bm-usecase-wide" data-scroll-reveal>
          <div>
            <span class="bm-usecase-kicker">Paid Media &amp; Growth Operators</span>
            <h3>Compare ad ROAS next to organic reach and live site visits.</h3>
          </div>
          <div class="bm-usecase-wide__right">
            <p>
              Connect Meta Ads, Google Ads, and TikTok Ads alongside your first-party <code>tracker.js</code> web events to evaluate real campaign return in one view.
            </p>
            <router-link :to="workspaceLink('/advertising/campaigns')" class="bm-usecase-link">
              Open Advertising Suite ↗
            </router-link>
          </div>
        </article>
      </section>

      <!-- 5. Expandable Channel Compatibility Specification -->
      <section id="channels" class="bm-ag-container bm-ag-channels" aria-label="Supported channels">
        <details class="bm-ag-details" data-scroll-reveal>
          <summary>Supported channels and sync architecture (15 integrations)</summary>
          <div class="bm-table-scroll">
            <table class="bm-channel-table">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Authentication</th>
                  <th>Capabilities</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in channelCapabilityRows" :key="row.name">
                  <th scope="row">{{ row.name }}</th>
                  <td>{{ row.auth }}</td>
                  <td>{{ row.sync }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </details>
      </section>

      <!-- 6. Full-Bleed Weightless Closing Liftoff Band -->
      <section class="bm-ag-closing" aria-labelledby="closing-title">
        <HeroSignalField :dark="store.theme === 'dark'" variant="closing" :show-controls="false" />
        <div class="bm-ag-closing__content" data-scroll-reveal>
          <h2 id="closing-title">Ready for liftoff?</h2>
          <p>
            Every new workspace starts with a 7-day Starter free trial: up to 5 brands, 2,000 monthly posts, and real-time analytics.
          </p>
          <div class="bm-ag-hero__actions">
            <router-link to="/pricing" class="bm-public-button">Compare plans</router-link>
            <router-link
              :to="store.isAuthenticated ? '/evolution/brandSummary' : '/register'"
              class="bm-public-button bm-public-button--primary"
            >
              <span>{{ store.isAuthenticated ? 'Open workspace' : 'Start 7-day free trial' }}</span>
              <span aria-hidden="true">↗</span>
            </router-link>
          </div>
        </div>
      </section>
    </main>

    <footer class="bm-ag-footer">
      <div class="bm-ag-container bm-ag-footer__inner">
        <router-link to="/" class="bm-footer-brand">BeeloftMetric</router-link>
        <nav aria-label="Footer navigation">
          <a href="#showcase" class="bm-footer-link">Live Demo</a>
          <a href="#capabilities" class="bm-footer-link">Capabilities</a>
          <router-link to="/pricing" class="bm-footer-link">Pricing</router-link>
          <router-link to="/login" class="bm-footer-link">Sign in</router-link>
          <router-link to="/register" class="bm-footer-link">Create account</router-link>
          <router-link to="/legal" class="bm-footer-link">Security &amp; Legal</router-link>
        </nav>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import BrandHeaderPublic from '@/components/common/BrandHeaderPublic.vue';
import HeroSignalField from '@/components/common/motion/HeroSignalField.vue';
import InteractiveMetricChart from '@/components/common/motion/InteractiveMetricChart.vue';
import { apiRequest } from '@/services/api';
import { getAttributionSnapshot } from '@/services/attribution';
import { useAppStore } from '@/stores/appStore';
import type { AttributionEvent, DailyMetricPoint } from '@/types/api';

const store = useAppStore();
const landing = ref<HTMLElement | null>(null);
const heroSection = ref<HTMLElement | null>(null);
const showcaseSection = ref<HTMLElement | null>(null);

const heroScroll = ref(0);
const stageReveal = ref(0);
const stageTab = ref<'analytics' | 'ai' | 'tracker'>('analytics');
const activeChapter = ref(0);

const reducedMotion =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const heroLiftStyle = computed(() => {
  if (reducedMotion) return {};
  const p = heroScroll.value;
  return {
    transform: `translate3d(0, ${Math.round(-p * 34)}px, 0) scale(${(1 - p * 0.03).toFixed(4)})`,
    opacity: String(Math.max(0.25, 1 - p * 0.9))
  };
});

const stageStyle = computed(() => {
  if (reducedMotion) return {};
  const r = stageReveal.value;
  const scale = 0.955 + r * 0.045;
  const y = Math.round((1 - r) * 32);
  return {
    transform: `translate3d(0, ${y}px, 0) scale(${scale.toFixed(4)})`
  };
});

const chapters = [
  {
    id: 'chapter-analytics',
    shortTitle: 'Analytics & 3D Globe',
    tag: 'Real-Time Telemetry',
    title: 'Measure what moved impressions, reach, and live site traffic.',
    description:
      'Compare channel trends across 7, 14, or 30 days, benchmark competitor handles, and inspect active website visitors on an interactive 3D globe backed by Cloudflare country headers.',
    points: [
      'First-party /tracker.js script with live 5-second visitor refresh',
      'Per-channel breakdown across organic social, web, and paid ads',
      'Instant RFC 4180 CSV export for any selected period'
    ],
    cta: 'Open Real-Time Analytics',
    to: '/evolution/web/real-time'
  },
  {
    id: 'chapter-publishing',
    shortTitle: 'Planner & Comment-to-DM',
    tag: 'Publishing Automation',
    title: 'Schedule weeks of content from one visual calendar.',
    description:
      'Draft posts with Workers AI, recycle evergreen queues in AutoLists, inspect best-time engagement heatmaps, and trigger automated DMs whenever viewers comment your keywords.',
    points: [
      'Cloudflare Cron dispatcher executes due scheduled posts every 5 minutes',
      'Signed HMAC webhook ingestion for Instagram, Facebook, and TikTok events',
      'Built-in review approval tasks and trash recovery'
    ],
    cta: 'Open Planning Calendar',
    to: '/planner'
  },
  {
    id: 'chapter-client',
    shortTitle: 'SmartLinks & PDF Studio',
    tag: 'Client Delivery',
    title: 'Ship branded bio hubs and executive PDF reports.',
    description:
      'Build custom SmartLink bio pages at /bio/:slug with live click tracking, assemble modular Reporting Studio decks, and download binary PDF 1.4 client reports.',
    points: [
      'Real-time outbound click attribution per bio button',
      'Public shareable Reporting Studio decks with custom commentary',
      'Unified Inbox triaging DMs, comments, and reviews in one stream'
    ],
    cta: 'Open SmartLinks Studio',
    to: '/smartlink'
  }
];

const demoDays = ref(14);
const demoSample: DailyMetricPoint[] = [
  3400, 4200, 5700, 5300, 4600, 2800, 3100, 3800, 5100, 6600,
  5800, 6000, 3500, 3700, 4500, 6100, 7200, 8600, 6400, 3800,
  4100, 5900, 7500, 6300, 8400, 9600, 5100, 4300, 6700, 8100
].map((impressions, index) => {
  const reach = Math.round(impressions * (0.62 + (index % 4) * 0.035));
  return {
    date: `2026-09-${String(index + 1).padStart(2, '0')}`,
    impressions,
    reach,
    followers: 8360 + index * 21,
    interactions: Math.round(reach * 0.048),
    clicks: Math.round(reach * 0.019)
  };
});

const demoSeries = computed(() => demoSample.slice(-demoDays.value));
const demoImpressions = computed(() =>
  demoSeries.value.reduce((total, day) => total + day.impressions, 0)
);
const demoAverageReach = computed(() => {
  const total = demoSeries.value.reduce((sum, day) => sum + day.reach, 0);
  return Math.round(total / demoSeries.value.length);
});
const demoTotalClicks = computed(() =>
  demoSeries.value.reduce((total, day) => total + day.clicks, 0)
);

const recentEvents = ref<AttributionEvent[]>([]);
const snapshot = ref(getAttributionSnapshot());
const readiness = ref('');

const aiPrompt = ref('');
const aiLoading = ref(false);
const aiResult = ref('');
const aiError = ref('');

const channelCapabilityRows = [
  { name: 'Website & Blog', auth: 'First-party tracker.js', sync: 'Real-time visits, countries, UTMs, 3D globe' },
  { name: 'Instagram, Facebook & Threads', auth: 'Meta OAuth2 + HMAC Webhooks', sync: 'Metrics, publishing, Comment-to-DM' },
  { name: 'TikTok & YouTube', auth: 'OAuth2 with auto-refresh', sync: 'Channel followers, video stats, publishing' },
  { name: 'X (Twitter) & LinkedIn', auth: 'OAuth2 PKCE', sync: 'Direct scheduled publishing and profile sync' },
  { name: 'Meta, Google & TikTok Ads', auth: 'OAuth2', sync: 'Campaign spend, CPC, conversions, and ROAS' },
  { name: 'SmartLinks Bio', auth: 'Built in (/bio/:slug)', sync: 'Public bio rendering and button click logs' }
];

function workspaceLink(path: string): string {
  return store.isAuthenticated ? path : '/register';
}

function scrollToChapter(id: string): void {
  const el = document.getElementById(id);
  if (el) {
    el.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
  }
}

async function runAiComposer(): Promise<void> {
  if (!aiPrompt.value.trim() || aiLoading.value) return;
  aiLoading.value = true;
  aiError.value = '';
  aiResult.value = '';
  try {
    const res = await apiRequest<{ data: { generatedCopy: string; suggestedHashtags: string[] } }>(
      '/api/v2/integrations/ai/natural-language-scheduling',
      {
        method: 'POST',
        body: JSON.stringify({
          prompt: aiPrompt.value.trim(),
          network: 'linkedin',
          language: 'id'
        })
      }
    );
    aiResult.value = `${res.data.generatedCopy} ${res.data.suggestedHashtags.join(' ')}`;
  } catch (err) {
    aiError.value = err instanceof Error ? err.message : 'Could not generate a draft. Try again.';
  } finally {
    aiLoading.value = false;
  }
}

async function loadTelemetry(): Promise<void> {
  snapshot.value = getAttributionSnapshot();
  const vidQuery = snapshot.value.visitorId ? `?visitorId=${encodeURIComponent(snapshot.value.visitorId)}` : '';
  const [attRes, readyRes] = await Promise.all([
    apiRequest<{ data: AttributionEvent[] }>(`/api/v2/attribution/recent${vidQuery}`).catch(() => ({ data: [] })),
    apiRequest<{ ok: boolean; storageDriver: string; d1Bound: boolean }>('/api/v2/system/readiness').catch(() => null)
  ]);
  recentEvents.value = attRes.data;
  if (readyRes?.ok) readiness.value = `Online (${readyRes.storageDriver.toUpperCase()})`;
}

let revealObserver: IntersectionObserver | undefined;
let chapterObserver: IntersectionObserver | undefined;
let rafScroll = 0;

function updateScrollDynamics(): void {
  rafScroll = 0;
  if (heroSection.value) {
    const rect = heroSection.value.getBoundingClientRect();
    const h = Math.max(1, rect.height);
    heroScroll.value = Math.min(1, Math.max(0, -rect.top / (h * 0.85)));
  }
  if (showcaseSection.value) {
    const rect = showcaseSection.value.getBoundingClientRect();
    const vh = Math.max(1, window.innerHeight);
    const progress = (vh - rect.top) / (vh * 0.72);
    stageReveal.value = Math.min(1, Math.max(0, progress));
  }
}

function onScroll(): void {
  if (reducedMotion || rafScroll) return;
  rafScroll = requestAnimationFrame(updateScrollDynamics);
}

onMounted(() => {
  setTimeout(loadTelemetry, 220);
  updateScrollDynamics();
  window.addEventListener('scroll', onScroll, { passive: true });

  if (typeof IntersectionObserver === 'undefined') return;

  revealObserver = new IntersectionObserver(
    (entries, observer) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('bm-revealed');
        observer.unobserve(entry.target);
      }
    },
    { threshold: 0.12, rootMargin: '0px 0px -40px 0px' }
  );

  landing.value?.querySelectorAll('[data-scroll-reveal]').forEach((el) => {
    if (el.getBoundingClientRect().top < window.innerHeight * 0.95) {
      el.classList.add('bm-revealed');
    } else {
      revealObserver?.observe(el);
    }
  });

  chapterObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const idx = Number((entry.target as HTMLElement).dataset.chapterIndex || 0);
          activeChapter.value = idx;
        }
      }
    },
    { rootMargin: '-35% 0px -45% 0px', threshold: 0.05 }
  );

  landing.value?.querySelectorAll('[data-chapter-index]').forEach((el) => {
    chapterObserver?.observe(el);
  });
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll);
  if (rafScroll) cancelAnimationFrame(rafScroll);
  revealObserver?.disconnect();
  chapterObserver?.disconnect();
});
</script>

<style scoped>
.bm-ag-container {
  width: 100%;
  max-width: 1240px;
  margin-inline: auto;
  padding-inline: clamp(18px, 3vw, 40px);
}

/* 1. Antigravity Full-Viewport Centered Hero */
.bm-ag-hero {
  position: relative;
  min-height: calc(100svh - 104px);
  display: grid;
  place-items: center;
  padding: clamp(56px, 8vw, 110px) clamp(18px, 4vw, 40px) clamp(76px, 10vw, 118px);
  background: var(--bm-bg);
  overflow: clip;
}

.bm-ag-hero__content {
  position: relative;
  z-index: 2;
  max-width: 960px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  will-change: transform, opacity;
}

.bm-ag-hero__lockup {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 22px;
  font-family: var(--font-display);
  font-size: clamp(1.05rem, 1.8vw, 1.3rem);
  font-weight: 500;
  letter-spacing: -0.02em;
  color: var(--bm-text);
}

.bm-ag-hero__title {
  font-family: var(--font-display);
  font-size: clamp(2.65rem, 6.2vw, 5.25rem);
  font-weight: 400;
  line-height: 1.07;
  letter-spacing: -0.045em;
  color: var(--bm-text);
  text-wrap: balance;
}

.bm-line-mask {
  display: block;
  overflow: hidden;
  padding-bottom: 0.08em;
}

.bm-line-inner {
  display: block;
}

.bm-ag-hero__sub {
  max-width: 54ch;
  margin-top: 22px;
  color: var(--bm-text-muted);
  font-size: clamp(1rem, 1.7vw, 1.15rem);
  line-height: 1.55;
}

.bm-ag-hero__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 12px;
  margin-top: 34px;
}

.bm-ag-hero__actions .bm-public-button {
  min-height: 48px;
  padding: 0 26px;
  font-size: 15px;
}

.bm-scroll-cue {
  position: absolute;
  bottom: 22px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 12px;
  color: var(--bm-text-muted);
  font-family: var(--font-display);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  transition: color 160ms ease;
}

.bm-scroll-cue:hover {
  color: var(--bm-text);
}

/* Choreographed Page Entrance Keyframes */
@media (prefers-reduced-motion: no-preference) {
  .bm-enter-1 {
    animation: bm-liftoff-fade 720ms var(--ease-liftoff) 60ms both;
  }

  .bm-enter-2 {
    animation: bm-line-rise 820ms var(--ease-liftoff) 140ms both;
  }

  .bm-enter-3 {
    animation: bm-line-rise 820ms var(--ease-liftoff) 230ms both;
  }

  .bm-enter-4 {
    animation: bm-liftoff-fade 760ms var(--ease-liftoff) 340ms both;
  }

  .bm-enter-5 {
    animation: bm-liftoff-fade 760ms var(--ease-liftoff) 420ms both;
  }

  [data-scroll-reveal] {
    opacity: 0;
    transform: translateY(34px) scale(0.988);
    transition: opacity 720ms var(--ease-liftoff), transform 780ms var(--ease-liftoff);
  }

  [data-scroll-reveal].bm-revealed {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes bm-liftoff-fade {
  from {
    opacity: 0;
    transform: translateY(18px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes bm-line-rise {
  from {
    opacity: 0;
    transform: translateY(105%);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* 2. Scroll-Scrubbed Obsidian Live Stage */
.bm-ag-stage-section {
  padding-top: 8px;
  padding-bottom: clamp(64px, 8vw, 120px);
  scroll-margin-top: 88px;
}

.bm-ag-stage {
  --bm-elevated: #141720;
  --bm-surface: #1d212e;
  --bm-subtle: #11131b;
  --bm-text: #f5f7fa;
  --bm-text-muted: #9ca5b5;
  --bm-divider: #262b3a;
  --bm-border-soft: #262b3a;
  --bm-accent: #8ab4f8;
  --bm-chart-bar: #8ab4f8;
  --bm-chart-bar-muted: rgba(138, 180, 248, 0.25);
  --bm-chart-line: #5eead4;

  border-radius: 28px;
  border: 1px solid #262b3a;
  background: #0f1118;
  color: #f5f7fa;
  box-shadow: 0 24px 68px -20px rgba(11, 12, 16, 0.28);
  overflow: hidden;
  will-change: transform;
  color-scheme: dark;
}

.bm-ag-stage__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  padding: 14px clamp(16px, 2.5vw, 28px);
  border-bottom: 1px solid #232836;
  background: #141720;
}

.bm-ag-stage__brand {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  font-family: var(--font-display);
  font-size: 13px;
  font-weight: 500;
  color: #cbd2df;
}

.bm-stage-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #34a853;
}

.bm-stage-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bm-stage-tab {
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid transparent;
  border-radius: 9999px;
  background: transparent;
  color: #9ca5b5;
  font-family: var(--font-display);
  font-size: 13px;
  font-weight: 500;
  transition: background-color 160ms ease, color 160ms ease;
}

.bm-stage-tab:hover {
  color: #ffffff;
  background: rgba(255, 255, 255, 0.06);
}

.bm-stage-tab--active {
  background: #ffffff;
  color: #111215;
}

.bm-stage-tab--active:hover {
  background: #f1f3f4;
  color: #111215;
}

.bm-ag-stage__body {
  padding: clamp(20px, 3.2vw, 38px);
}

.bm-stage-pane {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.bm-stage-pane__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px 20px;
}

.bm-stage-pane__head h2 {
  color: #f5f7fa;
  font-size: clamp(1.45rem, 2.6vw, 2rem);
  font-weight: 500;
  letter-spacing: -0.03em;
  margin-top: 4px;
}

.bm-stage-kicker {
  display: inline-block;
  font-family: var(--font-data);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #8ab4f8;
}

.bm-stage-select {
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid #30374b;
  border-radius: 9999px;
  background: #171b26;
  color: #f5f7fa;
  font-size: 13px;
  font-weight: 500;
}

.bm-stage-kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin: 0;
}

.bm-stage-kpi {
  padding: 16px 18px;
  border: 1px solid #232836;
  border-radius: 16px;
  background: #151822;
}

.bm-stage-kpi dt {
  color: #9ca5b5;
  font-size: 12.5px;
}

.bm-stage-kpi dd {
  margin: 6px 0 0;
  font-family: var(--font-display);
  font-size: clamp(1.35rem, 2.5vw, 1.9rem);
  font-weight: 500;
  color: #ffffff;
  letter-spacing: -0.03em;
}

.bm-stage-endpoint {
  font-family: var(--font-data);
  font-size: 12px;
  color: #9ca5b5;
  padding: 6px 10px;
  border-radius: 8px;
  background: #171b26;
  border: 1px solid #262b3a;
  overflow-wrap: anywhere;
}

.bm-stage-ai-form {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.bm-stage-input {
  flex: 1 1 260px;
  min-height: 48px;
  padding: 0 16px;
  border: 1px solid #30374b;
  border-radius: 9999px;
  background: #171b26;
  color: #ffffff;
  font-size: 15px;
}

.bm-stage-input::placeholder {
  color: #8f98a8;
}

.bm-stage-submit,
.bm-stage-outline-btn {
  min-height: 48px;
  padding: 0 24px;
  border-radius: 9999px;
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 500;
}

.bm-stage-submit {
  border: 1px solid #ffffff;
  background: #ffffff;
  color: #111215;
}

.bm-stage-submit:hover:not(:disabled) {
  background: #e8eaed;
}

.bm-stage-outline-btn {
  min-height: 44px;
  border: 1px solid #343b50;
  background: transparent;
  color: #f5f7fa;
}

.bm-stage-outline-btn:hover {
  background: rgba(255, 255, 255, 0.08);
}

.bm-stage-text-btn {
  min-height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  color: #8ab4f8;
  font-size: 14px;
  font-weight: 500;
  text-decoration: underline;
  text-underline-offset: 4px;
}

.bm-stage-output {
  padding: 18px 20px;
  border: 1px solid #2a3347;
  border-radius: 16px;
  background: #151924;
  color: #eef2f8;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.bm-stage-alert {
  padding: 12px 16px;
  border: 1px solid #ea4335;
  border-radius: 12px;
  background: rgba(234, 67, 53, 0.14);
  color: #f6aea9;
  font-size: 14px;
}

.bm-stage-desc {
  color: #a3abb8;
  font-size: 14.5px;
}

.bm-stage-telemetry {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
  gap: 12px;
  margin: 0;
}

.bm-stage-telemetry div {
  padding: 14px 16px;
  border: 1px solid #232836;
  border-radius: 14px;
  background: #151822;
}

.bm-stage-telemetry dt {
  font-family: var(--font-data);
  font-size: 11px;
  text-transform: uppercase;
  color: #8f98a8;
}

.bm-stage-telemetry dd {
  margin: 6px 0 0;
  font-size: 13.5px;
  color: #f5f7fa;
  overflow-wrap: anywhere;
}

/* 3. Sticky Split Narrative Section */
.bm-ag-sticky-section {
  display: grid;
  grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr);
  gap: clamp(32px, 5vw, 72px);
  align-items: start;
  padding-block: clamp(56px, 8vw, 112px);
  border-top: 1px solid var(--bm-divider);
  scroll-margin-top: 88px;
}

.bm-ag-sticky-rail {
  position: sticky;
  top: 116px;
}

.bm-ag-eyebrow {
  font-family: var(--font-data);
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--bm-accent);
  margin-bottom: 12px;
}

.bm-ag-sticky-rail h2,
.bm-ag-section-head h2 {
  font-family: var(--font-display);
  font-size: clamp(2.1rem, 4.2vw, 3.5rem);
  font-weight: 400;
  line-height: 1.08;
  letter-spacing: -0.04em;
}

.bm-ag-sticky-sub {
  margin-top: 16px;
  max-width: 38ch;
  color: var(--bm-text-muted);
  font-size: 16px;
  line-height: 1.6;
}

.bm-chapter-nav {
  list-style: none;
  margin: 32px 0 0;
  padding: 0;
  display: grid;
  gap: 6px;
}

.bm-chapter-btn {
  width: 100%;
  min-height: 48px;
  padding: 0 14px;
  border: 1px solid transparent;
  border-radius: 14px;
  background: transparent;
  display: flex;
  align-items: center;
  gap: 12px;
  text-align: left;
  color: var(--bm-text-muted);
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 500;
  transition: background-color 180ms ease, color 180ms ease, border-color 180ms ease;
}

.bm-chapter-btn:hover {
  background: var(--bm-subtle);
  color: var(--bm-text);
}

.bm-chapter-btn--active {
  background: var(--bm-surface);
  border-color: var(--bm-divider);
  color: var(--bm-text);
}

.bm-chapter-num {
  font-family: var(--font-data);
  font-size: 12px;
  color: var(--bm-accent);
}

.bm-ag-chapters {
  display: grid;
  gap: 24px;
}

.bm-chapter-card {
  padding: clamp(26px, 3.5vw, 44px);
  border: 1px solid var(--bm-divider);
  border-radius: 28px;
  background: var(--bm-subtle);
  transition: border-color 240ms var(--ease-liftoff), background-color 240ms var(--ease-liftoff);
}

.bm-chapter-card--active {
  background: var(--bm-elevated);
  border-color: var(--bm-control-border);
  box-shadow: var(--shadow-subtle);
}

.bm-chapter-card__meta {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}

.bm-chapter-index {
  font-family: var(--font-data);
  font-size: 12px;
  color: var(--bm-accent);
}

.bm-chapter-tag {
  font-family: var(--font-display);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bm-text-muted);
}

.bm-chapter-card h3 {
  font-size: clamp(1.5rem, 2.7vw, 2.15rem);
  font-weight: 500;
  line-height: 1.15;
  letter-spacing: -0.03em;
}

.bm-chapter-body {
  margin-top: 12px;
  color: var(--bm-text-muted);
  font-size: 15.5px;
  line-height: 1.62;
}

.bm-chapter-list {
  margin: 20px 0 0;
  padding: 18px 0 0 18px;
  border-top: 1px solid var(--bm-divider);
  display: grid;
  gap: 8px;
  color: var(--bm-text);
  font-size: 14.5px;
}

.bm-chapter-link,
.bm-usecase-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  margin-top: 18px;
  color: var(--bm-accent);
  font-family: var(--font-display);
  font-size: 14.5px;
  font-weight: 600;
  text-decoration: none;
}

.bm-chapter-link:hover,
.bm-usecase-link:hover {
  text-decoration: underline;
  text-underline-offset: 4px;
}

/* 4. Asymmetric Use Cases Band */
.bm-ag-usecases {
  padding-block: clamp(48px, 7vw, 100px);
  border-top: 1px solid var(--bm-divider);
  display: grid;
  gap: 20px;
  scroll-margin-top: 88px;
}

.bm-ag-section-head {
  margin-bottom: 12px;
}

.bm-usecase-row {
  display: grid;
  grid-template-columns: minmax(0, 1.22fr) minmax(0, 0.78fr);
  gap: 20px;
}

.bm-usecase-card,
.bm-usecase-wide {
  padding: clamp(26px, 3.4vw, 42px);
  border: 1px solid var(--bm-divider);
  border-radius: 28px;
  background: var(--bm-subtle);
}

.bm-usecase-card--lead {
  background: var(--bm-category-bg);
  border-color: transparent;
  color: var(--bm-category-text);
}

.bm-usecase-card--lead p {
  color: var(--bm-category-muted);
}

.bm-usecase-kicker {
  display: inline-block;
  font-family: var(--font-data);
  font-size: 11.5px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--bm-text-muted);
  margin-bottom: 12px;
}

.bm-usecase-card h3,
.bm-usecase-wide h3 {
  font-size: clamp(1.45rem, 2.6vw, 2.05rem);
  font-weight: 500;
  line-height: 1.15;
  letter-spacing: -0.03em;
}

.bm-usecase-card p,
.bm-usecase-wide p {
  margin-top: 12px;
  color: var(--bm-text-muted);
  font-size: 15px;
  line-height: 1.6;
}

.bm-usecase-wide {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: clamp(20px, 4vw, 48px);
  align-items: center;
  background: var(--bm-elevated);
}

/* 5. Expandable Channel Spec */
.bm-ag-channels {
  padding-bottom: clamp(56px, 7vw, 96px);
  scroll-margin-top: 88px;
}

.bm-ag-details {
  padding: 0 22px;
  border: 1px solid var(--bm-divider);
  border-radius: 20px;
  background: var(--bm-subtle);
}

.bm-ag-details summary {
  min-height: 54px;
  padding-block: 16px;
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 500;
  color: var(--bm-text);
}

.bm-table-scroll {
  overflow-x: auto;
}

.bm-channel-table {
  width: 100%;
  min-width: 540px;
  margin-bottom: 18px;
  border-collapse: collapse;
  font-size: 14px;
}

.bm-channel-table th,
.bm-channel-table td {
  padding: 12px 10px 12px 0;
  border-top: 1px solid var(--bm-divider);
  text-align: left;
}

.bm-channel-table td {
  color: var(--bm-text-muted);
}

/* 6. Weightless Closing Liftoff Band */
.bm-ag-closing {
  position: relative;
  padding: clamp(80px, 11vw, 148px) clamp(18px, 4vw, 40px);
  border-top: 1px solid var(--bm-divider);
  background: var(--bm-bg);
  text-align: center;
  overflow: clip;
}

.bm-ag-closing__content {
  position: relative;
  z-index: 2;
  max-width: 680px;
  margin-inline: auto;
}

.bm-ag-closing__content h2 {
  font-family: var(--font-display);
  font-size: clamp(2.4rem, 5.4vw, 4.4rem);
  font-weight: 400;
  line-height: 1.06;
  letter-spacing: -0.045em;
}

.bm-ag-closing__content p {
  margin: 18px auto 0;
  max-width: 48ch;
  color: var(--bm-text-muted);
  font-size: 16.5px;
  line-height: 1.6;
}

/* Footer */
.bm-ag-footer {
  padding-block: 28px;
  border-top: 1px solid var(--bm-divider);
  background: var(--bm-bg);
}

.bm-ag-footer__inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 24px;
}

.bm-ag-footer__inner nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 20px;
}

.bm-footer-brand {
  font-family: var(--font-display);
  font-weight: 600;
  font-size: 16px;
  letter-spacing: -0.025em;
  text-decoration: none;
}

.bm-footer-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--bm-text-muted);
  font-size: 14px;
  text-decoration: none;
}

.bm-footer-link:hover {
  color: var(--bm-text);
  text-decoration: underline;
  text-underline-offset: 4px;
}

@media (max-width: 960px) {
  .bm-ag-sticky-section,
  .bm-usecase-row,
  .bm-usecase-wide {
    grid-template-columns: minmax(0, 1fr);
  }

  .bm-ag-sticky-rail {
    position: static;
  }

  .bm-chapter-nav {
    display: none;
  }
}

@media (max-width: 680px) {
  .bm-stage-kpis {
    grid-template-columns: minmax(0, 1fr);
  }

  .bm-ag-hero {
    min-height: calc(92svh - 100px);
  }

  .bm-ag-hero__actions .bm-public-button {
    width: 100%;
  }
}
</style>
