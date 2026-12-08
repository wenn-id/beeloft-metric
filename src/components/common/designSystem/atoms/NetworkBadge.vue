<template>
  <span
    class="bm-net-badge"
    :class="{ 'bm-net-badge--with-code': showCode }"
    :data-net="networkKey"
    :title="titleText"
    role="img"
    :aria-label="titleText"
  >
    <!-- Website & Blog -->
    <svg v-if="networkKey === 'web'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#0d9488" />
      <circle cx="12" cy="12" r="6.5" stroke="#ffffff" stroke-width="1.6" />
      <ellipse cx="12" cy="12" rx="3.1" ry="6.5" stroke="#ffffff" stroke-width="1.4" />
      <path d="M5.7 12h12.6M6.8 8.7h10.4M6.8 15.3h10.4" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round" />
    </svg>

    <!-- Real-Time Web -->
    <svg v-else-if="networkKey === 'realtime'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" :fill="`url(#${rtGradId})`" />
      <defs>
        <linearGradient :id="rtGradId" x1="2" y1="22" x2="22" y2="2" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#059669" />
          <stop offset="100%" stop-color="#0284c7" />
        </linearGradient>
      </defs>
      <circle cx="12" cy="12" r="2.2" fill="#ffffff" />
      <path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" />
      <path d="M6.2 6.2a8.2 8.2 0 0 0 0 11.6M17.8 6.2a8.2 8.2 0 0 1 0 11.6" stroke="#ffffff" stroke-opacity="0.72" stroke-width="1.5" stroke-linecap="round" />
    </svg>

    <!-- Instagram -->
    <svg v-else-if="networkKey === 'instagram'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <defs>
        <radialGradient :id="igGradId" cx="30%" cy="107%" r="150%">
          <stop offset="0%" stop-color="#fdf497" />
          <stop offset="8%" stop-color="#fd5949" />
          <stop offset="48%" stop-color="#d6249f" />
          <stop offset="92%" stop-color="#285aeb" />
        </radialGradient>
      </defs>
      <rect width="24" height="24" rx="6" :fill="`url(#${igGradId})`" />
      <rect x="5.5" y="5.5" width="13" height="13" rx="3.8" stroke="#ffffff" stroke-width="1.7" />
      <circle cx="12" cy="12" r="3.1" stroke="#ffffff" stroke-width="1.7" />
      <circle cx="15.8" cy="8.2" r="1" fill="#ffffff" />
    </svg>

    <!-- Facebook -->
    <svg v-else-if="networkKey === 'facebook'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#1877f2" />
      <path
        d="M15.3 13.1l.45-2.9h-2.8V8.3c0-.8.39-1.57 1.63-1.57H15.8V4.27S14.66 4.07 13.57 4.07c-2.28 0-3.77 1.38-3.77 3.88v2.25H7.25v2.9H9.8v6.9h3.15v-6.9h2.35z"
        fill="#ffffff"
      />
    </svg>

    <!-- TikTok -->
    <svg v-else-if="networkKey === 'tiktok'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#111216" />
      <path
        d="M15.6 7.4a3.6 3.6 0 0 0 2.5 1.1v2.2a5.7 5.7 0 0 1-2.5-.6v4.3a4.4 4.4 0 1 1-3.8-4.35v2.3a2.1 2.1 0 1 0 1.5 2.05V5.2h2.3v2.2z"
        fill="#25f4ee"
        transform="translate(-0.8 -0.6)"
      />
      <path
        d="M15.6 7.4a3.6 3.6 0 0 0 2.5 1.1v2.2a5.7 5.7 0 0 1-2.5-.6v4.3a4.4 4.4 0 1 1-3.8-4.35v2.3a2.1 2.1 0 1 0 1.5 2.05V5.2h2.3v2.2z"
        fill="#fe2c55"
        transform="translate(0.7 0.6)"
      />
      <path
        d="M15.6 7.4a3.6 3.6 0 0 0 2.5 1.1v2.2a5.7 5.7 0 0 1-2.5-.6v4.3a4.4 4.4 0 1 1-3.8-4.35v2.3a2.1 2.1 0 1 0 1.5 2.05V5.2h2.3v2.2z"
        fill="#ffffff"
      />
    </svg>

    <!-- YouTube -->
    <svg v-else-if="networkKey === 'youtube'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#ff0000" />
      <path d="M9.8 8.3L16.3 12L9.8 15.7V8.3Z" fill="#ffffff" />
    </svg>

    <!-- LinkedIn -->
    <svg v-else-if="networkKey === 'linkedin'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#0a66c2" />
      <circle cx="7.4" cy="7.4" r="1.45" fill="#ffffff" />
      <rect x="6.15" y="10.1" width="2.5" height="7.7" rx="0.5" fill="#ffffff" />
      <path
        d="M10.8 10.1h2.4v1.1c.5-.75 1.35-1.3 2.55-1.3 2.1 0 3.05 1.35 3.05 3.45v4.45h-2.5v-3.95c0-1.05-.42-1.7-1.35-1.7-.95 0-1.65.65-1.65 1.75v3.9h-2.5v-7.7z"
        fill="#ffffff"
      />
    </svg>

    <!-- X (Twitter) -->
    <svg v-else-if="networkKey === 'twitter'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#0f1115" />
      <path
        d="M16.95 5.5h2.3l-5.02 5.74L20.1 18.5h-4.62l-3.62-4.74-4.14 4.74H5.4l5.37-6.14L5.1 5.5h4.74l3.27 4.33L16.95 5.5zm-.8 11.68h1.27L9.14 6.75H7.78l8.37 10.43z"
        fill="#ffffff"
      />
    </svg>

    <!-- Pinterest -->
    <svg v-else-if="networkKey === 'pinterest'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#e60023" />
      <path
        d="M12.2 5.3c-3.85 0-5.95 2.55-5.95 5.32 0 1.3.7 2.9 1.82 3.42.17.08.27.04.31-.12.03-.12.19-.76.26-1.06.02-.1.01-.18-.06-.27-.37-.45-.67-1.27-.67-2.04 0-1.97 1.5-3.87 4.04-3.87 2.2 0 3.74 1.5 3.74 3.63 0 2.42-1.22 4.1-2.81 4.1-.88 0-1.54-.73-1.33-1.62.25-1.07.74-2.22.74-3 0-.69-.37-1.27-1.14-1.27-.9 0-1.63.94-1.63 2.19 0 .8.27 1.34.27 1.34l-1.09 4.61c-.28 1.2-.04 2.82.02 2.97.03.09.13.11.19.04.08-.11 1.13-1.45 1.48-2.79l.56-2.15c.3.57 1.18 1.05 2.11 1.05 2.78 0 4.78-2.55 4.78-5.72 0-3.04-2.5-5.34-5.64-5.34z"
        fill="#ffffff"
      />
    </svg>

    <!-- Threads -->
    <svg v-else-if="networkKey === 'threads'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#121316" />
      <g transform="translate(4.5 4.5) scale(0.625)">
        <path
          d="M12.186 24h-.007c-3.581-.024-6.334-1.205-8.184-3.509C2.35 18.44 1.5 15.586 1.472 12.01v-.017c.03-3.579.879-6.43 2.525-8.482C5.845 1.205 8.6.024 12.18 0h.014c2.746.02 5.043.725 6.826 2.098c1.677 1.29 2.858 3.13 3.509 5.467l-2.04.569c-1.104-3.96-3.898-5.984-8.304-6.015c-2.91.022-5.11.936-6.54 2.717C4.307 6.504 3.616 8.914 3.589 12c.027 3.086.718 5.496 2.057 7.164c1.43 1.783 3.631 2.698 6.54 2.717c2.623-.02 4.358-.631 5.8-2.045c1.647-1.613 1.618-3.593 1.09-4.798c-.31-.71-.873-1.3-1.634-1.75c-.192 1.352-.622 2.446-1.284 3.272c-.886 1.102-2.14 1.704-3.73 1.79-1.202.065-2.361-.218-3.259-.801c-1.063-.689-1.685-1.74-1.752-2.964c-.065-1.19.408-2.285 1.33-3.082c.88-.76 2.119-1.207 3.583-1.291a14 14 0 0 1 3.02.142c-.126-.742-.375-1.332-.75-1.757c-.513-.586-1.308-.883-2.359-.89h-.029c-.844 0-1.992.232-2.721 1.32l-1.757-1.18c.98-1.454 2.568-2.256 4.478-2.256h.044c3.194.02 5.097 1.975 5.287 5.388q.163.07.321.142c1.49.7 2.58 1.761 3.154 3.07c.797 1.82.871 4.79-1.548 7.158c-1.85 1.81-4.094 2.628-7.277 2.65Zm1.003-11.69q-.362 0-.739.021c-1.836.103-2.98.946-2.916 2.143c.067 1.256 1.452 1.839 2.784 1.767c1.224-.065 2.818-.543 3.086-3.71a10.5 10.5 0 0 0-2.215-.221Z"
          fill="#ffffff"
        />
      </g>
    </svg>

    <!-- Bluesky -->
    <svg v-else-if="networkKey === 'bluesky'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#1185fe" />
      <path
        d="M7.15 6.85C8.95 8.2 10.9 10.95 12 13.05c1.1-2.1 3.05-4.85 4.85-6.2 1.25-.93 3.25-1.65 3.25.63 0 .45-.26 3.82-.41 4.38-.54 1.9-2.5 2.38-4.24 2.09 3.05.52 3.82 2.24 2.15 3.96-3.18 3.25-4.56-.82-4.92-1.86-.07-.2-.1-.29-.1-.21 0-.08-.03.01-.1.21-.36 1.04-1.74 5.11-4.92 1.86-1.67-1.72-.9-3.44 2.15-3.96-1.74.29-3.7-.19-4.24-2.09-.15-.56-.41-3.93-.41-4.38 0-2.28 2-1.56 3.25-.63z"
        fill="#ffffff"
      />
    </svg>

    <!-- Twitch -->
    <svg v-else-if="networkKey === 'twitch'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#9146ff" />
      <path d="M6.4 5.2L5 8.1v9.2h3.3V19.5l2.2-2.2h2.7l4.3-4.3V5.2H6.4zm9.6 7.1l-2.2 2.2h-3.1l-1.9 1.9v-1.9H6.8V6.7h9.2v5.6z" fill="#ffffff" />
      <rect x="13" y="8.4" width="1.4" height="3.6" rx="0.4" fill="#ffffff" />
      <rect x="9.6" y="8.4" width="1.4" height="3.6" rx="0.4" fill="#ffffff" />
    </svg>

    <!-- Google Business Profile -->
    <svg v-else-if="networkKey === 'gmb'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#4285f4" />
      <path d="M5.5 10.5L6.8 6.5h10.4l1.3 4H5.5z" fill="#ffffff" fill-opacity="0.92" />
      <path d="M6.5 11.5h11v6.2a.8.8 0 0 1-.8.8H7.3a.8.8 0 0 1-.8-.8v-6.2z" stroke="#ffffff" stroke-width="1.5" />
      <path d="M10.2 18.5v-3.8h3.6v3.8" stroke="#ffffff" stroke-width="1.4" />
    </svg>

    <!-- Meta Ads -->
    <svg v-else-if="networkKey === 'metaAds'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <defs>
        <linearGradient :id="metaGradId" x1="2" y1="22" x2="22" y2="2" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#0064e0" />
          <stop offset="100%" stop-color="#0082fb" />
        </linearGradient>
      </defs>
      <rect width="24" height="24" rx="6" :fill="`url(#${metaGradId})`" />
      <path
        d="M6.5 14.9c0-2.45 1.35-5.6 3.15-5.6 1.3 0 2.05 1.25 2.75 2.55.7-1.3 1.45-2.55 2.75-2.55 1.8 0 3.15 3.15 3.15 5.6 0 1.45-.75 2.2-1.75 2.2-1.15 0-2.1-.95-3.45-3.25l-.7-1.2-.7 1.2c-1.35 2.3-2.3 3.25-3.45 3.25-1 0-1.75-.75-1.75-2.2z"
        stroke="#ffffff"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>

    <!-- Google Ads -->
    <svg v-else-if="networkKey === 'googleAds'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#f8fafc" stroke="#e2e8f0" stroke-width="1" />
      <path d="M5.6 16.4l5-8.9a1.85 1.85 0 0 1 3.2 1.85l-5 8.9a1.85 1.85 0 0 1-3.2-1.85z" fill="#fbbc04" />
      <path d="M18.4 16.4l-5-8.9a1.85 1.85 0 0 0-3.2 1.85l5 8.9a1.85 1.85 0 0 0 3.2-1.85z" fill="#4285f4" />
      <circle cx="7.2" cy="17.3" r="1.9" fill="#34a853" />
    </svg>

    <!-- TikTok Ads -->
    <svg v-else-if="networkKey === 'tiktokAds'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#111216" />
      <path
        d="M14.8 8a3.2 3.2 0 0 0 2.2 1v2a5 5 0 0 1-2.2-.5v3.8a3.9 3.9 0 1 1-3.4-3.85v2a1.9 1.9 0 1 0 1.35 1.85V6h2.05v2z"
        fill="#25f4ee"
        transform="translate(-0.7 -0.5)"
      />
      <path
        d="M14.8 8a3.2 3.2 0 0 0 2.2 1v2a5 5 0 0 1-2.2-.5v3.8a3.9 3.9 0 1 1-3.4-3.85v2a1.9 1.9 0 1 0 1.35 1.85V6h2.05v2z"
        fill="#fe2c55"
        transform="translate(0.6 0.5)"
      />
      <path
        d="M14.8 8a3.2 3.2 0 0 0 2.2 1v2a5 5 0 0 1-2.2-.5v3.8a3.9 3.9 0 1 1-3.4-3.85v2a1.9 1.9 0 1 0 1.35 1.85V6h2.05v2z"
        fill="#ffffff"
      />
      <circle cx="19" cy="5.2" r="2.3" fill="#fbbc04" />
    </svg>

    <!-- Telegram -->
    <svg v-else-if="networkKey === 'telegram'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#229ed9" />
      <path
        d="M17.9 6.7L5.6 11.4c-.8.3-.8.8-.1 1l3.1 1 1.2 3.8c.2.5.4.6.8.3l1.7-1.4 3.4 2.5c.6.4 1.1.2 1.2-.6l2.1-10.3c.2-.9-.3-1.3-1.1-1zM9.8 13.1l6.1-3.8c.3-.2.6-.1.3.2l-5 4.5-.2 2-.9-2.7-.3-.2z"
        fill="#ffffff"
      />
    </svg>

    <!-- Discord -->
    <svg v-else-if="networkKey === 'discord'" class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#5865f2" />
      <path
        d="M16.9 7.6a12.3 12.3 0 0 0-3-.9l-.4.8a11.3 11.3 0 0 0-3 0l-.4-.8a12.3 12.3 0 0 0-3 .9C5.2 10.5 4.7 13.3 5 16a12.4 12.4 0 0 0 3.7 1.9l.8-1.3a8 8 0 0 1-1.3-.6l.3-.2a8.7 8.7 0 0 0 7 0l.3.2a8 8 0 0 1-1.3.6l.8 1.3A12.4 12.4 0 0 0 19 16c.3-3.1-.5-5.9-2.1-8.4zM9.7 14.3c-.7 0-1.3-.7-1.3-1.5s.6-1.5 1.3-1.5 1.3.7 1.3 1.5-.6 1.5-1.3 1.5zm4.6 0c-.7 0-1.3-.7-1.3-1.5s.6-1.5 1.3-1.5 1.3.7 1.3 1.5-.6 1.5-1.3 1.5z"
        fill="#ffffff"
      />
    </svg>

    <!-- Fallback generic channel icon -->
    <svg v-else class="bm-net-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#475569" />
      <circle cx="12" cy="12" r="5" stroke="#ffffff" stroke-width="1.6" />
    </svg>

    <span v-if="showCode" class="bm-net-badge__code">{{ code }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { NetworkKey } from '@/types/api';

let uidSeed = 0;

const props = withDefaults(
  defineProps<{
    network: NetworkKey | 'realtime' | string;
    showCode?: boolean;
  }>(),
  {
    showCode: false
  }
);

const instanceId = ++uidSeed;
const igGradId = `bm-ig-${instanceId}`;
const rtGradId = `bm-rt-${instanceId}`;
const metaGradId = `bm-meta-${instanceId}`;

const LABELS: Record<string, string> = {
  web: 'Website & Blog',
  realtime: 'Real-Time Web',
  instagram: 'Instagram',
  facebook: 'Facebook Page',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  linkedin: 'LinkedIn',
  twitter: 'X (Twitter)',
  pinterest: 'Pinterest',
  threads: 'Threads',
  bluesky: 'Bluesky',
  twitch: 'Twitch',
  telegram: 'Telegram',
  discord: 'Discord',
  gmb: 'Google Business Profile',
  metaAds: 'Meta Ads',
  googleAds: 'Google Ads',
  tiktokAds: 'TikTok Ads'
};

const CODES: Record<string, string> = {
  web: 'Web',
  realtime: 'Live',
  instagram: 'IG',
  facebook: 'FB',
  tiktok: 'TT',
  youtube: 'YT',
  linkedin: 'IN',
  twitter: 'X',
  pinterest: 'PN',
  threads: 'TH',
  bluesky: 'BS',
  twitch: 'TW',
  telegram: 'TG',
  discord: 'DC',
  gmb: 'GBP',
  metaAds: 'Meta',
  googleAds: 'Google Ads',
  tiktokAds: 'TikTok Ads'
};

const networkKey = computed(() => String(props.network || 'web'));
const titleText = computed(() => LABELS[networkKey.value] || networkKey.value);
const code = computed(() => CODES[networkKey.value] || 'CH');
</script>

<style scoped>
.bm-net-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex-shrink: 0;
  line-height: 1;
}

.bm-net-svg {
  width: 22px;
  height: 22px;
  display: block;
  border-radius: 6px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.14);
}

.bm-net-badge--with-code {
  padding: 2px 8px 2px 3px;
  border-radius: 9999px;
  background: var(--bm-elevated);
  border: 1px solid var(--bm-border-soft);
}

.bm-net-badge__code {
  font-family: var(--font-display);
  font-size: 11px;
  font-weight: 600;
  color: var(--bm-text);
}
</style>
