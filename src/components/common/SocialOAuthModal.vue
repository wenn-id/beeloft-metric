<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="bm-oa-backdrop"
      role="dialog"
      aria-modal="true"
      :aria-label="modalHeading"
      @click.self="close"
    >
      <div class="bm-oa-dialog" :class="{ 'bm-oa-dialog--wide': viewMode === 'instagram-picker' }">
        <button
          type="button"
          class="bm-oa-close"
          aria-label="Close modal"
          @click="close"
        >
          ✕
        </button>

        <!-- MODE 1: Metricool-style 2-card Instagram picker -->
        <div v-if="viewMode === 'instagram-picker'" class="bm-oa-ig">
          <div class="bm-oa-hero-badge">
            <NetworkBadge network="instagram" />
          </div>
          <h2>Connect Instagram account</h2>
          <p class="bm-oa-sub">Select how you would like to connect your account</p>

          <p v-if="errorMsg" class="bm-oa-alert" role="alert">{{ errorMsg }}</p>

          <div class="bm-oa-ig-grid">
            <!-- Left card: Connect via Instagram (Meta Unified Login / Direct IG) -->
            <div class="bm-oa-ig-card">
              <div class="bm-oa-ig-card__top-icons">
                <NetworkBadge network="instagram" />
              </div>
              <div class="bm-oa-ig-card__body">
                <h3>Connect via Instagram</h3>
                <p class="bm-oa-ig-tier">Direct / Meta Unified Login</p>
                <ul class="bm-oa-ig-list">
                  <li class="is-yes">No Facebook Page required</li>
                  <li class="is-yes">Metrics, insights, publishing &amp; comments</li>
                  <li class="is-yes">Uses Meta Unified Login (non-expiring SUAT)</li>
                </ul>
              </div>
              <button
                type="button"
                class="bm-oa-ig-btn"
                :disabled="busy"
                @click="triggerInstagramChoice('instagram')"
              >
                {{ busy ? 'Opening Instagram...' : 'Connect' }}
              </button>
            </div>

            <!-- Right card: Connect via Facebook (Recommended Full Access) -->
            <div class="bm-oa-ig-card bm-oa-ig-card--recommended">
              <div class="bm-oa-ig-card__top-icons">
                <NetworkBadge network="facebook" />
                <NetworkBadge network="instagram" />
              </div>
              <div class="bm-oa-ig-card__body">
                <span class="bm-oa-rec-pill">★ Recommended</span>
                <h3>Connect via Facebook</h3>
                <p class="bm-oa-ig-tier">Full access</p>
                <ul class="bm-oa-ig-list">
                  <li class="is-yes">You have access to all Instagram features we offer</li>
                  <li class="is-yes">Includes Inbox, Comments, Insights &amp; Publishing</li>
                </ul>
                <p class="bm-oa-ig-note">
                  You need to link your Instagram Business/Creator account to a Facebook Page.
                </p>
              </div>
              <button
                type="button"
                class="bm-oa-ig-btn bm-oa-ig-btn--primary"
                :disabled="busy"
                @click="triggerInstagramChoice('facebook')"
              >
                {{ busy ? 'Opening Facebook...' : 'Connect' }}
              </button>
            </div>
          </div>
        </div>

        <!-- MODE 2: Waiting for centered 520x700 OAuth Popup Window -->
        <div v-else-if="viewMode === 'popup-waiting'" class="bm-oa-center">
          <div class="bm-oa-hero-badge">
            <NetworkBadge :network="activeNetwork" />
          </div>
          <h2>Waiting for {{ activeLabel }} authorization</h2>
          <p class="bm-oa-sub">
            Complete sign-in in the {{ activeLabel }} popup window. This screen updates automatically once you click Allow.
          </p>
          <p v-if="errorMsg" class="bm-oa-alert" role="alert">{{ errorMsg }}</p>
          <div class="bm-oa-actions">
            <button type="button" class="bm-oa-btn bm-oa-btn--primary" @click="reopenPopup">
              Reopen popup window
            </button>
            <button type="button" class="bm-oa-btn" @click="close">Cancel</button>
          </div>
        </div>

        <!-- MODE 3: Admin 1-step OAuth App activation (shown only to ADMIN when provider not yet enabled) -->
        <div v-else-if="viewMode === 'admin-setup'" class="bm-oa-setup">
          <div class="bm-oa-hero-badge">
            <NetworkBadge :network="activeNetwork" />
          </div>
          <h2>Activate 1-click {{ activeLabel }} login</h2>
          <p class="bm-oa-sub">
            Save your official {{ setupProviderLabel }} OAuth App credentials once to unlock popup login for all users.
            <a :href="setupConsoleUrl" target="_blank" rel="noopener noreferrer">Open Developer Portal ↗</a>
          </p>

          <p v-if="errorMsg" class="bm-oa-alert" role="alert">{{ errorMsg }}</p>

          <div class="bm-oa-cb-box">
            <span class="bm-oa-label">Redirect Callback URL (paste in Developer Portal):</span>
            <button type="button" class="bm-oa-cb-btn" @click="copySetupCallback">
              <code>{{ setupCallbackUrl }}</code>
              <span>{{ copiedCb ? 'Copied' : 'Copy' }}</span>
            </button>
          </div>

          <form class="bm-oa-form" @submit.prevent="saveAdminAndLaunch">
            <template v-if="!(quickSetupMode === 'meta-unified' && metaAlreadyConfigured)">
              <div>
                <label for="oa-quick-id" class="bm-oa-label">Client ID / App ID</label>
                <input
                  id="oa-quick-id"
                  v-model="adminClientId"
                  type="text"
                  class="bm-oa-input"
                  placeholder="Paste official App ID / Client ID"
                  required
                />
              </div>
              <div>
                <label for="oa-quick-sec" class="bm-oa-label">Client Secret / App Secret</label>
                <input
                  id="oa-quick-sec"
                  v-model="adminClientSecret"
                  type="password"
                  class="bm-oa-input"
                  placeholder="Paste official App Secret / Client Secret"
                  required
                />
              </div>
            </template>
            <div v-if="quickSetupMode === 'meta-unified'">
              <label for="oa-quick-cfg" class="bm-oa-label">
                Meta Unified Login Config ID (from Instagram API &gt; Unified login)
              </label>
              <input
                id="oa-quick-cfg"
                v-model="adminMetaConfigId"
                type="text"
                class="bm-oa-input"
                placeholder="Paste config_id (no Facebook Page required)"
                required
              />
            </div>
            <div class="bm-oa-actions">
              <button type="button" class="bm-oa-btn" @click="close">Cancel</button>
              <button type="submit" class="bm-oa-btn bm-oa-btn--primary" :disabled="busy">
                {{ busy ? 'Saving...' : `Save & open ${activeLabel} login` }}
              </button>
            </div>
          </form>
        </div>

        <!-- MODE 4: Regular non-admin user friendly pending notice -->
        <div v-else-if="viewMode === 'user-pending'" class="bm-oa-center">
          <div class="bm-oa-hero-badge">
            <NetworkBadge :network="activeNetwork" />
          </div>
          <h2>{{ activeLabel }} login is being activated</h2>
          <p class="bm-oa-sub">
            1-click {{ activeLabel }} OAuth sign-in is being finalized by the workspace administrator. Check back shortly.
          </p>
          <div class="bm-oa-actions">
            <button type="button" class="bm-oa-btn bm-oa-btn--primary" @click="close">Got it</button>
          </div>
        </div>

        <!-- MODE 5: Website Domain, Bluesky, Telegram Bot, or Discord Webhook -->
        <div v-else-if="viewMode === 'web-or-bluesky'" class="bm-oa-setup">
          <div class="bm-oa-hero-badge">
            <NetworkBadge :network="activeNetwork" />
          </div>
          <h2>
            {{
              activeNetwork === 'web'
                ? 'Connect your website'
                : activeNetwork === 'telegram'
                  ? 'Connect Telegram Bot'
                  : activeNetwork === 'discord'
                    ? 'Connect Discord Webhook'
                    : 'Sign in with Bluesky'
            }}
          </h2>
          <p v-if="activeNetwork === 'web'" class="bm-oa-sub">
            Enter your real website domain to enable live first-party visitor tracking and geolocation.
          </p>
          <p v-else-if="activeNetwork === 'telegram'" class="bm-oa-sub">
            Create a bot with <strong>@BotFather</strong>, add it as admin to your channel or group, then enter the channel handle and Bot Token.
          </p>
          <p v-else-if="activeNetwork === 'discord'" class="bm-oa-sub">
            In Discord open <strong>Channel Settings -> Integrations -> Webhooks -> Copy Webhook URL</strong>. Only official HTTPS Discord webhook hosts are accepted.
          </p>
          <p v-else class="bm-oa-sub">
            Enter your Bluesky handle to sync followers and posts immediately.
            <a href="https://bsky.app/settings/app-passwords" target="_blank" rel="noopener noreferrer">
              Create App Password ↗
            </a>
          </p>

          <p v-if="errorMsg" class="bm-oa-alert" role="alert">{{ errorMsg }}</p>

          <form class="bm-oa-form" @submit.prevent="submitDirectForm">
            <div>
              <label for="oa-direct-handle" class="bm-oa-label">
                {{
                  activeNetwork === 'web'
                    ? 'Website domain'
                    : activeNetwork === 'telegram'
                      ? 'Channel username or numeric Chat ID'
                      : activeNetwork === 'discord'
                        ? 'Channel label (optional display name)'
                        : 'Bluesky handle'
                }}
              </label>
              <input
                id="oa-direct-handle"
                v-model="directHandle"
                type="text"
                class="bm-oa-input"
                :placeholder="
                  activeNetwork === 'web'
                    ? 'yoursite.com'
                    : activeNetwork === 'telegram'
                      ? '@yourchannel or -1001234567890'
                      : activeNetwork === 'discord'
                        ? '#announcements'
                        : 'yourname.bsky.social'
                "
                :required="activeNetwork !== 'discord'"
              />
            </div>
            <div v-if="activeNetwork === 'bluesky' || activeNetwork === 'telegram' || activeNetwork === 'discord'">
              <label for="oa-direct-pass" class="bm-oa-label">
                {{
                  activeNetwork === 'telegram'
                    ? 'Telegram Bot Token (encrypted at rest)'
                    : activeNetwork === 'discord'
                      ? 'Discord Webhook URL (encrypted at rest)'
                      : 'App Password (optional for read-only stats)'
                }}
              </label>
              <input
                id="oa-direct-pass"
                v-model="directPassword"
                type="password"
                class="bm-oa-input"
                :placeholder="
                  activeNetwork === 'telegram'
                    ? '123456789:ABCdefGHIjklMNOpqrsTUVwxyz'
                    : activeNetwork === 'discord'
                      ? 'https://discord.com/api/webhooks/...'
                      : 'xxxx-xxxx-xxxx-xxxx'
                "
                :required="activeNetwork === 'telegram' || activeNetwork === 'discord'"
              />
            </div>
            <div class="bm-oa-actions">
              <button type="button" class="bm-oa-btn" @click="close">Cancel</button>
              <button type="submit" class="bm-oa-btn bm-oa-btn--primary" :disabled="busy">
                {{
                  busy
                    ? 'Connecting...'
                    : activeNetwork === 'web'
                      ? 'Connect website'
                      : activeNetwork === 'telegram'
                        ? 'Verify & connect bot'
                        : activeNetwork === 'discord'
                          ? 'Verify & connect webhook'
                          : 'Sign in with Bluesky'
                }}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import NetworkBadge from '@/components/common/designSystem/atoms/NetworkBadge.vue';
import { apiRequest } from '@/services/api';
import { useAppStore } from '@/stores/appStore';
import type { NetworkKey } from '@/types/api';

interface OAuthProviderInfo {
  network: NetworkKey;
  providerGroup: string;
  oauthSupported: boolean;
  configured: boolean;
  directInstagramConfigured?: boolean;
  instagramLoginMode?: 'unified' | 'legacy_direct' | 'none';
  callbackUrl: string;
}

const emit = defineEmits<{
  (e: 'connected', payload: { network: NetworkKey; detail?: string }): void;
  (e: 'error', message: string): void;
}>();

const store = useAppStore();

const open = ref(false);
const viewMode = ref<'instagram-picker' | 'popup-waiting' | 'admin-setup' | 'user-pending' | 'web-or-bluesky'>('instagram-picker');
const activeNetwork = ref<NetworkKey>('instagram');
const activeLabel = ref('Instagram');
const activeMethod = ref<'instagram' | 'facebook' | undefined>(undefined);
const busy = ref(false);
const errorMsg = ref('');
const copiedCb = ref(false);

const providers = ref<OAuthProviderInfo[]>([]);
const setupProviderKey = ref<'meta' | 'instagram' | 'threads' | 'google' | 'tiktok' | 'twitter' | 'linkedin' | 'pinterest' | 'twitch'>('meta');
const setupCallbackUrl = ref('');
const adminClientId = ref('');
const adminClientSecret = ref('');
const adminMetaConfigId = ref('');
const quickSetupMode = ref<'standard' | 'meta-unified'>('standard');
const metaAlreadyConfigured = ref(false);

const directHandle = ref('');
const directPassword = ref('');

let popupRef: Window | null = null;
let popupWatchTimer: ReturnType<typeof setInterval> | null = null;
let lastPopupUrl = '';

const CONSOLE_URLS: Record<string, { label: string; url: string }> = {
  meta: { label: 'Meta / Facebook', url: 'https://developers.facebook.com/apps/' },
  instagram: { label: 'Instagram Business Login', url: 'https://developers.facebook.com/apps/' },
  threads: { label: 'Threads', url: 'https://developers.facebook.com/apps/' },
  google: { label: 'Google Cloud (YouTube / Ads)', url: 'https://console.cloud.google.com/apis/credentials' },
  tiktok: { label: 'TikTok Developers', url: 'https://developers.tiktok.com/' },
  twitter: { label: 'X Developer Portal', url: 'https://developer.x.com/en/portal/dashboard' },
  linkedin: { label: 'LinkedIn Developers', url: 'https://www.linkedin.com/developers/apps' },
  pinterest: { label: 'Pinterest Developers', url: 'https://developers.pinterest.com/apps/' },
  twitch: { label: 'Twitch Developer Console', url: 'https://dev.twitch.tv/console/apps' }
};

const setupProviderLabel = computed(() => CONSOLE_URLS[setupProviderKey.value]?.label || setupProviderKey.value);
const setupConsoleUrl = computed(() => CONSOLE_URLS[setupProviderKey.value]?.url || '#');

const modalHeading = computed(() => {
  if (viewMode.value === 'instagram-picker') return 'Connect Instagram account';
  if (viewMode.value === 'admin-setup') return `Activate ${activeLabel.value} OAuth`;
  if (viewMode.value === 'popup-waiting') return `Waiting for ${activeLabel.value}`;
  return `Connect ${activeLabel.value}`;
});

async function refreshProviders(): Promise<void> {
  const res = await apiRequest<{ data: OAuthProviderInfo[] }>('/api/v2/oauth/providers').catch(() => ({ data: [] }));
  providers.value = res.data;
}

function getProvider(net: NetworkKey): OAuthProviderInfo | null {
  return providers.value.find((p) => p.network === net) ?? null;
}

function stopPopupWatcher(): void {
  if (popupWatchTimer) {
    clearInterval(popupWatchTimer);
    popupWatchTimer = null;
  }
}

function launchPopup(net: NetworkKey, method?: 'instagram' | 'facebook'): void {
  const methodParam = method ? `&method=${method}` : '';
  const authUrl = `/api/v2/oauth/${net}/authorize?blogId=${store.activeBlogId}&redirect=1&mode=popup${methodParam}`;
  lastPopupUrl = authUrl;

  const width = 520;
  const height = 700;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));

  popupRef = window.open(
    authUrl,
    'beeloft_oauth_popup',
    `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,status=no,scrollbars=yes,resizable=yes`
  );

  if (!popupRef || popupRef.closed) {
    // Fallback cleanly to full-page redirect if popup blocker intercepted window.open
    window.location.href = `/api/v2/oauth/${net}/authorize?blogId=${store.activeBlogId}&redirect=1${methodParam}`;
    return;
  }

  popupRef.focus();
  viewMode.value = 'popup-waiting';
  open.value = true;
  stopPopupWatcher();
  popupWatchTimer = setInterval(() => {
    if (popupRef && popupRef.closed) {
      stopPopupWatcher();
      if (viewMode.value === 'popup-waiting') {
        open.value = false;
      }
    }
  }, 450);
}

function reopenPopup(): void {
  if (!lastPopupUrl) return;
  launchPopup(activeNetwork.value, activeMethod.value);
}

function openAdminQuickSetup(
  providerKey: typeof setupProviderKey.value,
  callbackUrl: string,
  options?: { unified?: boolean; metaConfigured?: boolean }
): void {
  setupProviderKey.value = providerKey;
  setupCallbackUrl.value = callbackUrl;
  adminClientId.value = '';
  adminClientSecret.value = '';
  adminMetaConfigId.value = '';
  quickSetupMode.value = options?.unified ? 'meta-unified' : 'standard';
  metaAlreadyConfigured.value = Boolean(options?.metaConfigured);
  copiedCb.value = false;
  errorMsg.value = '';
  viewMode.value = 'admin-setup';
  open.value = true;
}

async function openChannel(net: NetworkKey, label?: string): Promise<void> {
  activeNetwork.value = net;
  activeLabel.value = label || store.connections.find((c) => c.network === net)?.label || net;
  activeMethod.value = undefined;
  errorMsg.value = '';
  busy.value = false;

  if (net === 'web' || net === 'bluesky' || net === 'telegram' || net === 'discord') {
    const existing = store.connections.find((c) => c.network === net);
    directHandle.value = existing?.accountHandle || '';
    directPassword.value = '';
    viewMode.value = 'web-or-bluesky';
    open.value = true;
    return;
  }

  if (providers.value.length === 0) {
    await refreshProviders();
  }

  // Metricool-style 2-card Instagram modal (Direct Instagram vs Facebook Full Access)
  if (net === 'instagram') {
    viewMode.value = 'instagram-picker';
    open.value = true;
    return;
  }

  const info = getProvider(net);
  if (info?.configured) {
    launchPopup(net);
    return;
  }

  if (store.user?.role === 'ADMIN' && info) {
    openAdminQuickSetup(
      (info.providerGroup as typeof setupProviderKey.value) || 'meta',
      info.callbackUrl
    );
  } else {
    viewMode.value = 'user-pending';
    open.value = true;
  }
}

async function triggerInstagramChoice(method: 'instagram' | 'facebook'): Promise<void> {
  activeMethod.value = method;
  errorMsg.value = '';
  if (providers.value.length === 0) {
    await refreshProviders();
  }
  const igInfo = getProvider('instagram');
  const fbInfo = getProvider('facebook');
  const isReady = method === 'instagram' ? Boolean(igInfo?.directInstagramConfigured) : Boolean(fbInfo?.configured);

  if (isReady) {
    launchPopup('instagram', method);
    return;
  }

  if (store.user?.role === 'ADMIN') {
    openAdminQuickSetup(
      'meta',
      igInfo?.callbackUrl || `${window.location.origin}/api/v2/oauth/instagram/callback`,
      method === 'instagram'
        ? { unified: true, metaConfigured: Boolean(fbInfo?.configured) }
        : { unified: false, metaConfigured: false }
    );
  } else {
    viewMode.value = 'user-pending';
  }
}

async function copySetupCallback(): Promise<void> {
  try {
    await navigator.clipboard.writeText(setupCallbackUrl.value);
    copiedCb.value = true;
    setTimeout(() => {
      copiedCb.value = false;
    }, 1800);
  } catch {
    copiedCb.value = false;
  }
}

async function saveAdminAndLaunch(): Promise<void> {
  busy.value = true;
  errorMsg.value = '';
  try {
    const payload: Record<string, string | undefined> = {
      provider: setupProviderKey.value
    };
    if (!(quickSetupMode.value === 'meta-unified' && metaAlreadyConfigured.value)) {
      payload.clientId = adminClientId.value.trim();
      payload.clientSecret = adminClientSecret.value.trim();
    }
    if (quickSetupMode.value === 'meta-unified') {
      payload.configId = adminMetaConfigId.value.trim();
    }
    await apiRequest('/api/v2/backoffice/oauth-apps', {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    await refreshProviders();
    launchPopup(activeNetwork.value, activeMethod.value);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to save OAuth provider.';
  } finally {
    busy.value = false;
  }
}

async function submitDirectForm(): Promise<void> {
  busy.value = true;
  errorMsg.value = '';
  try {
    const res = await store.toggleNetworkConnection(
      activeNetwork.value,
      directHandle.value.trim(),
      true,
      directPassword.value.trim() || undefined
    );
    open.value = false;
    emit('connected', { network: activeNetwork.value, detail: res.detail });
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Connection failed.';
  } finally {
    busy.value = false;
  }
}

function close(): void {
  stopPopupWatcher();
  open.value = false;
  errorMsg.value = '';
}

async function onWindowMessage(event: MessageEvent): Promise<void> {
  if (event.origin !== window.location.origin) return;
  const data = event.data as {
    type?: string;
    ok?: boolean;
    network?: NetworkKey;
    accountHandle?: string | null;
    error?: string | null;
  } | null;
  if (!data || data.type !== 'bm-oauth-result') return;

  stopPopupWatcher();
  if (data.ok && data.network) {
    await store.bootstrap();
    open.value = false;
    emit('connected', {
      network: data.network,
      detail: data.accountHandle || undefined
    });
  } else {
    const msg = data.error || 'Authorization was cancelled.';
    errorMsg.value = msg;
    emit('error', msg);
    if (viewMode.value === 'popup-waiting') {
      open.value = false;
    }
  }
}

function onKeyDown(e: KeyboardEvent): void {
  if (open.value && e.key === 'Escape') close();
}

onMounted(() => {
  refreshProviders();
  window.addEventListener('message', onWindowMessage);
  window.addEventListener('keydown', onKeyDown);
});

onBeforeUnmount(() => {
  stopPopupWatcher();
  window.removeEventListener('message', onWindowMessage);
  window.removeEventListener('keydown', onKeyDown);
});

defineExpose({ openChannel, refreshProviders });
</script>

<style scoped>
.bm-oa-backdrop {
  position: fixed;
  inset: 0;
  z-index: 220;
  background: rgba(11, 12, 16, 0.56);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
  padding: 16px;
}

.bm-oa-dialog {
  position: relative;
  width: min(500px, 100%);
  border-radius: 22px;
  background: var(--bm-elevated);
  color: var(--bm-text);
  border: 1px solid var(--bm-divider);
  box-shadow: 0 28px 72px rgba(0, 0, 0, 0.34);
  padding: clamp(24px, 3vw, 34px);
}

.bm-oa-dialog--wide {
  width: min(680px, 100%);
}

.bm-oa-close {
  position: absolute;
  top: 14px;
  right: 14px;
  width: 40px;
  height: 40px;
  border-radius: 9999px;
  border: 1px solid var(--bm-divider);
  background: var(--bm-bg);
  color: var(--bm-text);
  font-size: 15px;
  cursor: pointer;
}

.bm-oa-close:hover {
  background: var(--bm-subtle);
}

.bm-oa-ig,
.bm-oa-center,
.bm-oa-setup {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
}

.bm-oa-hero-badge {
  width: 58px;
  height: 58px;
  border-radius: 9999px;
  background: var(--bm-subtle);
  border: 1px solid var(--bm-divider);
  display: grid;
  place-items: center;
  margin-bottom: 4px;
}

.bm-oa-hero-badge :deep(.bm-net-svg) {
  width: 30px;
  height: 30px;
}

.bm-oa-dialog h2 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.35rem;
  font-weight: 600;
  letter-spacing: -0.025em;
}

.bm-oa-sub {
  margin: 0;
  font-size: 0.9rem;
  color: var(--bm-text-muted);
  max-width: 46ch;
}

.bm-oa-alert {
  width: 100%;
  margin: 4px 0 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bm-danger-bg);
  color: var(--bm-danger-text);
  border: 1px solid var(--bm-danger-border);
  font-size: 0.85rem;
  text-align: left;
}

/* Metricool-style 2-card Instagram selector */
.bm-oa-ig-grid {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin-top: 18px;
}

.bm-oa-ig-card {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  text-align: left;
  padding: 26px 18px 16px;
  border-radius: 16px;
  border: 1px solid var(--bm-divider);
  background: var(--bm-bg);
}

.bm-oa-ig-card--recommended {
  border-color: var(--bm-text);
}

.bm-oa-ig-card__top-icons {
  position: absolute;
  top: -13px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border-radius: 9999px;
  background: var(--bm-elevated);
  border: 1px solid var(--bm-divider);
}

.bm-oa-rec-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: 9999px;
  background: rgba(99, 102, 241, 0.14);
  color: #4f46e5;
  font-size: 11.5px;
  font-weight: 600;
  margin-bottom: 8px;
}

.bm-oa-ig-card h3 {
  margin: 0 0 2px;
  font-size: 0.98rem;
  font-weight: 600;
}

.bm-oa-ig-tier {
  margin: 0 0 12px;
  font-size: 0.82rem;
  color: var(--bm-text-muted);
}

.bm-oa-ig-list {
  list-style: none;
  padding: 0;
  margin: 0 0 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 0.82rem;
}

.bm-oa-ig-list li::before {
  margin-right: 7px;
  font-weight: 700;
}

.bm-oa-ig-list li.is-yes::before {
  content: '✓';
  color: #16a34a;
}

.bm-oa-ig-list li.is-no {
  color: var(--bm-text-muted);
}

.bm-oa-ig-list li.is-no::before {
  content: '✕';
  color: var(--bm-text-muted);
}

.bm-oa-ig-note {
  margin: 0 0 14px;
  font-size: 0.8rem;
  line-height: 1.45;
  color: var(--bm-text-muted);
}

.bm-oa-ig-btn {
  width: 100%;
  min-height: 44px;
  border-radius: 10px;
  border: 1px solid var(--bm-divider);
  background: var(--bm-elevated);
  color: var(--bm-text);
  font-family: var(--font-display);
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 150ms ease, border-color 150ms ease;
}

.bm-oa-ig-btn:hover:not(:disabled) {
  background: var(--bm-subtle);
  border-color: var(--bm-control-border);
}

.bm-oa-ig-btn--primary {
  background: var(--bm-text);
  color: var(--bm-bg);
  border-color: var(--bm-text);
}

.bm-oa-ig-btn--primary:hover:not(:disabled) {
  opacity: 0.92;
  background: var(--bm-text);
}

/* Setup & Direct forms */
.bm-oa-cb-box,
.bm-oa-form {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 10px;
  text-align: left;
  margin-top: 6px;
}

.bm-oa-label {
  display: block;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--bm-text-muted);
  margin-bottom: 4px;
}

.bm-oa-cb-btn {
  width: 100%;
  min-height: 44px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 10px;
  border: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
  color: var(--bm-text);
  font-size: 0.78rem;
  cursor: pointer;
  overflow-x: auto;
}

.bm-oa-cb-btn span {
  font-weight: 600;
  color: var(--bm-accent);
  flex-shrink: 0;
}

.bm-oa-input {
  width: 100%;
  min-height: 44px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid var(--bm-control-border);
  background: var(--bm-bg);
  color: var(--bm-text);
  font-size: 0.9rem;
}

.bm-oa-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
  width: 100%;
}

.bm-oa-center .bm-oa-actions {
  justify-content: center;
}

.bm-oa-btn {
  min-height: 44px;
  padding: 0 18px;
  border-radius: 9999px;
  border: 1px solid var(--bm-control-border);
  background: var(--bm-bg);
  color: var(--bm-text);
  font-family: var(--font-display);
  font-size: 0.875rem;
  font-weight: 500;
  cursor: pointer;
}

.bm-oa-btn--primary {
  background: var(--bm-text);
  color: var(--bm-bg);
  border-color: var(--bm-text);
}

@media (max-width: 640px) {
  .bm-oa-ig-grid {
    grid-template-columns: 1fr;
    gap: 24px;
  }
}
</style>
