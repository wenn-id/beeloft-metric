<template>
  <div
    ref="headerWrap"
    class="bm-ag-nav-shell"
    :class="{ 'bm-ag-nav-shell--hidden': navHidden }"
    @focusin="navHidden = false"
  >
    <div class="bm-scroll-progress" aria-hidden="true">
      <div class="bm-scroll-progress__bar" :style="{ transform: `scaleX(${scrollRatio})` }"></div>
    </div>

    <header class="bm-pub-header" :class="{ 'bm-pub-header--scrolled': scrolled }">
      <div class="bm-pub-header__inner">
        <div class="bm-pub-left">
          <router-link to="/" class="bm-pub-brand" aria-label="Voution home" @click="closeAll">
            <VoutionLogo variant="lockup" :height="25" decorative />
          </router-link>

          <nav class="bm-pub-nav" aria-label="Primary navigation">
            <div class="bm-nav-dd">
              <button
                type="button"
                class="bm-pub-link bm-pub-link--btn"
                :aria-expanded="openDropdown === 'products'"
                aria-haspopup="menu"
                @click="toggleDropdown('products')"
              >
                <span>Products</span>
                <svg class="bm-chevron" :class="{ 'bm-chevron--open': openDropdown === 'products' }" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                  <path d="M2.5 4.5L6 8L9.5 4.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </button>
              <div v-if="openDropdown === 'products'" class="bm-dd-menu" role="menu">
                <router-link to="/#showcase" class="bm-dd-item" role="menuitem" @click="closeAll">
                  <strong>Interactive Analytics Stage</strong>
                  <span>Compare impressions, reach, and live 3D visitor tracking</span>
                </router-link>
                <router-link to="/#capabilities" class="bm-dd-item" role="menuitem" @click="closeAll">
                  <strong>Planning Calendar &amp; Flows</strong>
                  <span>Schedule posts, AutoLists, and Comment-to-DM automation</span>
                </router-link>
                <router-link to="/#channels" class="bm-dd-item" role="menuitem" @click="closeAll">
                  <strong>15 Connected Channels</strong>
                  <span>First-party web tracker, Meta, TikTok, YouTube, X, LinkedIn</span>
                </router-link>
              </div>
            </div>

            <div class="bm-nav-dd">
              <button
                type="button"
                class="bm-pub-link bm-pub-link--btn"
                :aria-expanded="openDropdown === 'usecases'"
                aria-haspopup="menu"
                @click="toggleDropdown('usecases')"
              >
                <span>Use Cases</span>
                <svg class="bm-chevron" :class="{ 'bm-chevron--open': openDropdown === 'usecases' }" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                  <path d="M2.5 4.5L6 8L9.5 4.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </button>
              <div v-if="openDropdown === 'usecases'" class="bm-dd-menu" role="menu">
                <router-link to="/#use-cases" class="bm-dd-item" role="menuitem" @click="closeAll">
                  <strong>Multi-Brand Agencies</strong>
                  <span>Isolated client workspaces, approval tasks, and PDF decks</span>
                </router-link>
                <router-link to="/#use-cases" class="bm-dd-item" role="menuitem" @click="closeAll">
                  <strong>Creators &amp; Growth Teams</strong>
                  <span>Trackable SmartLinks, AI drafting, and Unified Inbox</span>
                </router-link>
                <router-link to="/#use-cases" class="bm-dd-item" role="menuitem" @click="closeAll">
                  <strong>Paid Media Operators</strong>
                  <span>Cross-network ROAS alongside organic reach trends</span>
                </router-link>
              </div>
            </div>

            <router-link to="/pricing" class="bm-pub-link" @click="closeAll">Pricing</router-link>
            <router-link to="/docs" class="bm-pub-link" @click="closeAll">Docs &amp; MCP</router-link>
            <router-link to="/changelog" class="bm-pub-link" @click="closeAll">Changelog</router-link>
            <router-link to="/legal" class="bm-pub-link" @click="closeAll">Security &amp; Legal</router-link>
          </nav>
        </div>

        <div class="bm-pub-actions">
          <button
            type="button"
            class="bm-theme-pill"
            :aria-label="`Switch to ${store.theme === 'light' ? 'dark' : 'light'} theme`"
            @click="store.toggleTheme()"
          >
            {{ store.theme === 'light' ? 'Dark' : 'Light' }}
          </button>

          <template v-if="store.isAuthenticated">
            <router-link to="/pricing" class="bm-pill-soft" @click="closeAll">
              Plans
            </router-link>
            <router-link to="/evolution/brandSummary" class="bm-pill-dark" @click="closeAll">
              <span>Open workspace</span>
              <span aria-hidden="true">↗</span>
            </router-link>
          </template>
          <template v-else>
            <router-link to="/login" class="bm-pill-soft" @click="closeAll">
              <span>Open web app</span>
              <span aria-hidden="true">↗</span>
            </router-link>
            <router-link to="/register" class="bm-pill-dark" @click="closeAll">
              Start free trial
            </router-link>
          </template>

          <div v-if="lang" class="bm-header-lang" role="group" aria-label="Language">
            <button
              type="button"
              :class="['bm-header-lang__btn', { 'bm-header-lang__btn--active': lang === 'en' }]"
              :aria-pressed="lang === 'en'"
              @click="emit('update:lang', 'en')"
            >
              EN
            </button>
            <button
              type="button"
              :class="['bm-header-lang__btn', { 'bm-header-lang__btn--active': lang === 'id' }]"
              :aria-pressed="lang === 'id'"
              @click="emit('update:lang', 'id')"
            >
              ID
            </button>
          </div>
        </div>

        <button
          type="button"
          class="bm-pub-menu-btn"
          :aria-expanded="mobileOpen"
          aria-controls="mobile-public-nav"
          @click="mobileOpen = !mobileOpen"
        >
          {{ mobileOpen ? 'Close' : 'Menu' }}
        </button>
      </div>

      <div v-if="mobileOpen" id="mobile-public-nav" class="bm-mobile-panel">
        <nav class="bm-mobile-links" aria-label="Mobile navigation">
          <router-link to="/#showcase" class="bm-mobile-link" @click="closeAll">Interactive Analytics Stage</router-link>
          <router-link to="/#capabilities" class="bm-mobile-link" @click="closeAll">Capabilities</router-link>
          <router-link to="/#use-cases" class="bm-mobile-link" @click="closeAll">Use Cases</router-link>
          <router-link to="/pricing" class="bm-mobile-link" @click="closeAll">Pricing</router-link>
          <router-link to="/docs" class="bm-mobile-link" @click="closeAll">Docs &amp; MCP</router-link>
          <router-link to="/changelog" class="bm-mobile-link" @click="closeAll">Changelog</router-link>
          <router-link to="/legal" class="bm-mobile-link" @click="closeAll">Security &amp; Legal</router-link>
        </nav>
        <div class="bm-mobile-actions">
          <button type="button" class="bm-pill-soft" @click="store.toggleTheme()">
            Theme: {{ store.theme === 'light' ? 'Light' : 'Dark' }}
          </button>
          <router-link v-if="store.isAuthenticated" to="/evolution/brandSummary" class="bm-pill-dark" @click="closeAll">
            Open workspace ↗
          </router-link>
          <template v-else>
            <router-link to="/login" class="bm-pill-soft" @click="closeAll">Open web app ↗</router-link>
            <router-link to="/register" class="bm-pill-dark" @click="closeAll">Start 14-day free trial</router-link>
          </template>
          <div v-if="lang" class="bm-header-lang bm-header-lang--mobile" role="group" aria-label="Language">
            <button
              type="button"
              :class="['bm-header-lang__btn', { 'bm-header-lang__btn--active': lang === 'en' }]"
              :aria-pressed="lang === 'en'"
              @click="emit('update:lang', 'en')"
            >
              EN
            </button>
            <button
              type="button"
              :class="['bm-header-lang__btn', { 'bm-header-lang__btn--active': lang === 'id' }]"
              :aria-pressed="lang === 'id'"
              @click="emit('update:lang', 'id')"
            >
              ID
            </button>
          </div>
        </div>
      </div>
    </header>

    <div
      v-if="showAnnouncement && !announcementDismissed"
      class="bm-announce-bar"
      role="region"
      aria-label="Release update"
    >
      <div class="bm-announce-bar__inner">
        <span class="bm-announce-pill">NEW</span>
        <p class="bm-announce-text">
          BeeloftMetric is now Voution: Remote MCP + 6-gate human approval live, Creator plans from $5/mo (Rp49k)
        </p>
        <span class="bm-announce-sep" aria-hidden="true">|</span>
        <router-link to="/docs" class="bm-announce-link">
          Connect AI Agent <span aria-hidden="true">-&gt;</span>
        </router-link>
      </div>
      <button
        type="button"
        class="bm-announce-close"
        aria-label="Dismiss announcement"
        @click="announcementDismissed = true"
      >
        ×
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useAppStore } from '@/stores/appStore';
import VoutionLogo from '@/components/common/VoutionLogo.vue';

withDefaults(
  defineProps<{
    showAnnouncement?: boolean;
    lang?: 'en' | 'id';
  }>(),
  {
    showAnnouncement: false,
    lang: undefined
  }
);

const emit = defineEmits<{
  'update:lang': [value: 'en' | 'id'];
}>();

const store = useAppStore();
const headerWrap = ref<HTMLElement | null>(null);
const mobileOpen = ref(false);
const openDropdown = ref<'products' | 'usecases' | null>(null);
const announcementDismissed = ref(false);
const scrolled = ref(false);
const navHidden = ref(false);
const scrollRatio = ref(0);
let lastScrollY = 0;

function toggleDropdown(name: 'products' | 'usecases'): void {
  openDropdown.value = openDropdown.value === name ? null : name;
  if (openDropdown.value) {
    navHidden.value = false;
  }
}

function closeAll(): void {
  openDropdown.value = null;
  mobileOpen.value = false;
}

function onDocumentClick(event: MouseEvent): void {
  if (!headerWrap.value) return;
  if (!headerWrap.value.contains(event.target as Node)) {
    openDropdown.value = null;
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    closeAll();
  }
}

function onScroll(): void {
  const y = Math.max(0, window.scrollY);
  const delta = y - lastScrollY;
  scrolled.value = y > 12;

  if (openDropdown.value || mobileOpen.value || y <= 32) {
    navHidden.value = false;
  } else if (delta > 5 && y > 56) {
    navHidden.value = true;
  } else if (delta < -6) {
    navHidden.value = false;
  }

  lastScrollY = y;
  const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  scrollRatio.value = Math.min(1, Math.max(0, y / maxScroll));
}

onMounted(() => {
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('click', onDocumentClick);
  window.addEventListener('keydown', onKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll);
  document.removeEventListener('click', onDocumentClick);
  window.removeEventListener('keydown', onKeydown);
});
</script>

<style scoped>
.bm-ag-nav-shell {
  position: sticky;
  top: 0;
  z-index: 50;
  background: var(--bm-bg);
  transition: transform 340ms cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
}

.bm-ag-nav-shell--hidden {
  transform: translate3d(0, -100%, 0);
  pointer-events: none;
}

.bm-scroll-progress {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  z-index: 60;
  pointer-events: none;
  background: transparent;
}

.bm-scroll-progress__bar {
  width: 100%;
  height: 100%;
  transform-origin: left center;
  background: linear-gradient(90deg, #4285f4, #34a853 60%, #fbbc04);
  transition: transform 60ms linear;
}

.bm-pub-header {
  background: color-mix(in srgb, var(--bm-bg) 90%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-bottom: 1px solid transparent;
  transition: border-color 200ms ease, background-color 200ms ease;
}

.bm-pub-header--scrolled {
  border-bottom-color: var(--bm-divider);
}

.bm-pub-header__inner {
  max-width: 1360px;
  margin: 0 auto;
  min-height: 64px;
  padding: 8px clamp(16px, 3vw, 36px);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.bm-pub-left {
  display: flex;
  align-items: center;
  gap: clamp(16px, 2.8vw, 38px);
  min-width: 0;
}

.bm-pub-brand {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--bm-text);
  text-decoration: none;
  flex-shrink: 0;
}

.bm-pub-nav {
  display: flex;
  align-items: center;
  gap: 6px;
}

.bm-nav-dd {
  position: relative;
}

.bm-pub-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 44px;
  padding: 0 12px;
  border-radius: 9999px;
  border: 0;
  background: transparent;
  color: var(--bm-text-muted);
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
  transition: color 160ms ease, background-color 160ms ease;
}

.bm-pub-link:hover,
.bm-pub-link[aria-expanded='true'] {
  color: var(--bm-text);
  background: var(--bm-surface);
}

.bm-chevron {
  transition: transform 200ms var(--ease-liftoff);
}

.bm-chevron--open {
  transform: rotate(180deg);
}

.bm-dd-menu {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  width: 310px;
  padding: 8px;
  border: 1px solid var(--bm-divider);
  border-radius: 20px;
  background: var(--bm-elevated);
  box-shadow: var(--shadow-subtle-2);
  display: grid;
  gap: 4px;
  z-index: 70;
  animation: bm-dd-in 200ms var(--ease-liftoff);
}

@keyframes bm-dd-in {
  from {
    opacity: 0;
    transform: translateY(-6px) scale(0.98);
  }
}

.bm-dd-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 12px;
  border-radius: 12px;
  text-decoration: none;
  transition: background-color 140ms ease;
}

.bm-dd-item:hover {
  background: var(--bm-surface);
}

.bm-dd-item strong {
  color: var(--bm-text);
  font-family: var(--font-display);
  font-size: 13.5px;
  font-weight: 600;
}

.bm-dd-item span {
  color: var(--bm-text-muted);
  font-size: 12.5px;
  line-height: 1.4;
}

.bm-pub-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.bm-theme-pill,
.bm-pill-soft,
.bm-pill-dark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 44px;
  padding: 0 18px;
  border-radius: 9999px;
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
  transition: background-color 160ms ease, transform 180ms var(--ease-liftoff);
}

.bm-theme-pill {
  padding: 0 14px;
  border: 1px solid var(--bm-divider);
  background: transparent;
  color: var(--bm-text-muted);
  font-size: 13px;
}

.bm-theme-pill:hover {
  background: var(--bm-surface);
  color: var(--bm-text);
}

.bm-pill-soft {
  border: 1px solid var(--bm-divider);
  background: var(--bm-surface);
  color: var(--bm-text);
}

.bm-pill-soft:hover {
  background: color-mix(in srgb, var(--bm-surface) 82%, var(--bm-text) 8%);
  transform: translateY(-1px);
}

.bm-pill-dark {
  border: 1px solid var(--bm-brand);
  background: var(--bm-brand);
  color: var(--bm-brand-text);
}

.bm-pill-dark:hover {
  background: var(--bm-brand-hover);
  transform: translateY(-1px);
}

.bm-header-lang {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 4px;
  border-radius: 9999px;
  border: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
  gap: 2px;
}

.bm-header-lang--mobile {
  justify-content: center;
  width: 100%;
}

.bm-header-lang__btn {
  min-width: 36px;
  height: 34px;
  padding: 0 10px;
  border-radius: 9999px;
  border: 0;
  background: transparent;
  color: var(--bm-text-muted);
  font-family: var(--font-display);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.02em;
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease;
}

.bm-header-lang--mobile .bm-header-lang__btn {
  flex: 1;
}

.bm-header-lang__btn:hover:not(.bm-header-lang__btn--active) {
  color: var(--bm-text);
}

.bm-header-lang__btn--active {
  background: var(--bm-brand);
  color: var(--bm-brand-text);
}

.bm-pub-menu-btn {
  display: none;
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--bm-divider);
  border-radius: 9999px;
  background: var(--bm-surface);
  color: var(--bm-text);
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 500;
}

.bm-mobile-panel {
  border-top: 1px solid var(--bm-divider);
  background: var(--bm-bg);
  padding: 16px clamp(16px, 4vw, 28px) 22px;
  display: grid;
  gap: 16px;
}

.bm-mobile-links {
  display: grid;
  gap: 4px;
}

.bm-mobile-link {
  display: flex;
  align-items: center;
  min-height: 44px;
  padding: 0 12px;
  border-radius: 12px;
  text-decoration: none;
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 500;
  color: var(--bm-text);
}

.bm-mobile-link:hover {
  background: var(--bm-surface);
}

.bm-mobile-actions {
  display: grid;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--bm-divider);
}

/* Antigravity Announcement Strip */
.bm-announce-bar {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 6px 48px 6px 16px;
  border-top: 1px solid var(--bm-divider);
  border-bottom: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
}

.bm-announce-bar__inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px 10px;
  font-size: 13px;
  color: var(--bm-text);
}

.bm-announce-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 9999px;
  background: var(--bm-brand);
  color: var(--bm-brand-text);
  font-family: var(--font-display);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.bm-announce-text {
  color: var(--bm-text);
  font-size: 13px;
}

.bm-announce-sep {
  color: var(--bm-control-border);
}

.bm-announce-link {
  color: var(--bm-accent);
  font-family: var(--font-display);
  font-weight: 600;
  font-size: 13px;
  text-decoration: none;
  white-space: nowrap;
}

.bm-announce-link:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.bm-announce-close {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: 9999px;
  background: transparent;
  color: var(--bm-text-muted);
  font-size: 18px;
  line-height: 1;
}

.bm-announce-close:hover {
  background: var(--bm-surface);
  color: var(--bm-text);
}

@media (max-width: 1180px) {
  .bm-pub-left {
    gap: 14px;
  }

  .bm-pub-link {
    padding: 0 9px;
    font-size: 13.5px;
  }

  .bm-pill-soft,
  .bm-pill-dark {
    padding: 0 14px;
    font-size: 13.5px;
  }
}

@media (max-width: 1040px) {
  .bm-pub-nav,
  .bm-pub-actions {
    display: none;
  }

  .bm-pub-menu-btn {
    display: inline-flex;
    align-items: center;
  }
}

@media (max-width: 600px) {
  .bm-announce-sep {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .bm-ag-nav-shell,
  .bm-scroll-progress__bar,
  .bm-dd-menu,
  .bm-chevron,
  .bm-pill-soft,
  .bm-pill-dark {
    transition: none;
    animation: none;
  }
}
</style>
