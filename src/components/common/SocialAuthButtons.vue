<template>
  <div v-if="activeProviders.length > 0" class="bm-social-auth">
    <div class="bm-social-auth-list">
      <a
        v-for="p in activeProviders"
        :key="p.id"
        :href="buildStartUrl(p.id)"
        class="bm-social-auth-btn"
        :data-provider="p.id"
      >
        <span class="bm-social-auth-icon" aria-hidden="true">
          <!-- Google official 4-color G -->
          <svg v-if="p.id === 'google'" viewBox="0 0 24 24" width="18" height="18" fill="none">
            <path
              d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              fill="#4285F4"
            />
            <path
              d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              fill="#34A853"
            />
            <path
              d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"
              fill="#FBBC05"
            />
            <path
              d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
              fill="#EA4335"
            />
          </svg>

          <!-- Facebook official mark -->
          <svg v-else-if="p.id === 'facebook'" viewBox="0 0 24 24" width="18" height="18" fill="none">
            <path
              d="M24 12.073C24 5.405 18.627 0 12 0S0 5.405 0 12.073C0 18.1 4.388 23.094 10.125 24v-8.437H7.078v-3.49h3.047V9.41c0-3.025 1.792-4.697 4.533-4.697 1.312 0 2.686.236 2.686.236v2.971H15.83c-1.491 0-1.956.93-1.956 1.886v2.267h3.328l-.532 3.49h-2.796V24C19.612 23.094 24 18.1 24 12.073z"
              fill="#1877F2"
            />
          </svg>

          <!-- GitHub Octocat mark -->
          <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
            <path
              fill-rule="evenodd"
              clip-rule="evenodd"
              d="M12 .5C5.648.5.5 5.648.5 12c0 5.086 3.292 9.4 7.863 10.922.575.106.785-.25.785-.556 0-.274-.01-1-.015-1.962-3.198.695-3.873-1.541-3.873-1.541-.523-1.328-1.277-1.682-1.277-1.682-1.044-.714.079-.7.079-.7 1.154.081 1.762 1.185 1.762 1.185 1.026 1.758 2.692 1.25 3.348.956.104-.743.402-1.25.73-1.538-2.553-.29-5.237-1.277-5.237-5.682 0-1.255.448-2.281 1.184-3.085-.119-.291-.513-1.46.112-3.043 0 0 .966-.309 3.163 1.179A11.01 11.01 0 0112 6.065c.977.004 1.961.132 2.88.388 2.195-1.488 3.16-1.179 3.16-1.179.627 1.583.233 2.752.114 3.043.738.804 1.183 1.83 1.183 3.085 0 4.416-2.688 5.389-5.25 5.673.413.356.781 1.058.781 2.132 0 1.539-.014 2.78-.014 3.158 0 .309.208.668.792.555C20.213 21.396 23.5 17.084 23.5 12 23.5 5.648 18.352.5 12 .5z"
            />
          </svg>
        </span>
        <span>{{ verb }} with {{ p.label }}</span>
      </a>
    </div>

    <div class="bm-social-auth-divider" role="separator">
      <span>or continue with email</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { fetchPublicAuthConfig } from '@/services/authConfig';

type ProviderId = 'google' | 'facebook' | 'github';

const props = withDefaults(
  defineProps<{
    mode?: 'login' | 'register';
    nextPath?: string;
    referralCode?: string;
    plan?: string;
  }>(),
  {
    mode: 'login',
    nextPath: '',
    referralCode: '',
    plan: ''
  }
);

const providersState = ref<{ google: boolean; facebook: boolean; github: boolean }>({
  google: false,
  facebook: false,
  github: false
});

const verb = computed(() => (props.mode === 'register' ? 'Sign up' : 'Continue'));

const activeProviders = computed<Array<{ id: ProviderId; label: string }>>(() => {
  const list: Array<{ id: ProviderId; label: string }> = [];
  if (providersState.value.google) list.push({ id: 'google', label: 'Google' });
  if (providersState.value.facebook) list.push({ id: 'facebook', label: 'Facebook' });
  if (providersState.value.github) list.push({ id: 'github', label: 'GitHub' });
  return list;
});

function buildStartUrl(provider: ProviderId): string {
  const params = new URLSearchParams();
  params.set('mode', props.mode);
  if (props.nextPath && props.nextPath.startsWith('/') && !props.nextPath.startsWith('//')) {
    params.set('next', props.nextPath);
  }
  if (props.referralCode) params.set('ref', props.referralCode);
  if (props.plan && props.plan !== 'FREE') params.set('plan', props.plan);
  return `/api/v2/auth/oauth/${provider}/start?${params.toString()}`;
}

onMounted(async () => {
  const cfg = await fetchPublicAuthConfig();
  providersState.value = cfg.socialProviders;
});
</script>

<style scoped>
.bm-social-auth {
  margin-top: 22px;
}

.bm-social-auth-list {
  display: grid;
  gap: 10px;
}

.bm-social-auth-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  min-height: 46px;
  padding: 0 16px;
  border: 1px solid var(--bm-divider);
  border-radius: 9999px;
  background: var(--bm-subtle);
  color: var(--bm-text);
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  transition: background-color 0.16s ease, border-color 0.16s ease, transform 0.12s ease;
}

.bm-social-auth-btn:hover {
  background: var(--bm-elevated);
  border-color: var(--bm-text-muted);
  text-decoration: none;
}

.bm-social-auth-btn:active {
  transform: scale(0.99);
}

.bm-social-auth-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.bm-social-auth-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 18px;
  color: var(--bm-text-muted);
  font-size: 12px;
}

.bm-social-auth-divider::before,
.bm-social-auth-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--bm-divider);
}
</style>
