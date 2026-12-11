<template>
  <div class="bm-public-page bm-oauth-page">
    <a href="#oauth-main" class="bm-skip-link">Skip to content</a>
    <BrandHeaderPublic />

    <main id="oauth-main" class="bm-oauth-shell" tabindex="-1">
      <section class="bm-card bm-oauth-card" aria-labelledby="oauth-title">
        <div class="bm-oauth-eyebrow">OAuth 2.1 · PKCE S256</div>
        <h1 id="oauth-title">Authorize AI Connector</h1>

        <BmStateView
          v-if="loading"
          kind="loading"
          title="Validating authorization request"
          description="Checking PKCE S256 challenge, registered client metadata, and redirect URI."
        />

        <div v-else-if="!store.isAuthenticated" class="bm-oauth-stack">
          <p class="bm-page-sub">
            Sign in to your Voution browser account to review scopes and approve this MCP connection. API tokens cannot self-authorize external clients.
          </p>
          <div class="bm-oauth-actions">
            <BmButton variant="primary" @click="goToLogin">Sign in to continue</BmButton>
            <router-link to="/register" class="bm-oauth-link">Create account (14-day free trial)</router-link>
          </div>
        </div>

        <div v-else-if="errorMsg && !preview" class="bm-oauth-stack">
          <div class="bm-inline-alert" role="alert">{{ errorMsg }}</div>
          <div class="bm-oauth-actions">
            <BmButton variant="secondary" @click="router.push('/user-settings/api')">
              Open API &amp; MCP Settings
            </BmButton>
          </div>
        </div>

        <form v-else-if="preview" class="bm-oauth-stack" @submit.prevent="submitDecision('approve')">
          <div v-if="errorMsg" class="bm-inline-alert" role="alert">{{ errorMsg }}</div>

          <div class="bm-client-box">
            <div class="bm-client-box__head">
              <strong>{{ preview.clientName }}</strong>
              <BmBadge tone="warning">Unverified Dynamic Client</BmBadge>
            </div>
            <p class="bm-client-meta">
              Signed in as <strong>{{ store.user?.email }}</strong>
            </p>
            <p class="bm-client-meta">
              {{ hasRedirectHost ? 'Redirect host:' : 'Callback destination:' }}
              <strong><code>{{ redirectDestination }}</code></strong>
            </p>
            <p v-if="hasRedirectHost" class="bm-client-meta">
              Redirect URI: <code>{{ preview.redirectUri }}</code>
            </p>
            <p v-if="preview.resource" class="bm-client-meta">
              Resource: <code>{{ preview.resource }}</code>
            </p>
            <p class="bm-client-meta">
              Client names are self-reported during registration. Verify the {{ hasRedirectHost ? 'redirect host' : 'callback destination' }} above before approving.
            </p>
          </div>

          <div class="bm-safety-note">
            <strong>6-Gate Human Approval stays active:</strong>
            This connection always runs with <code>api_token</code> privileges on <code>/mcp</code> only and can only use scopes already enabled in your account settings. Approving here never enables disabled scopes on your account.
          </div>

          <div class="bm-section-block">
            <div class="bm-section-head">
              <h2>1. Select allowed MCP scopes</h2>
              <span class="bm-client-meta tabular-nums">{{ selectedScopes.length }} selected</span>
            </div>
            <div v-for="grp in groupedCatalog" :key="grp.key" class="bm-scope-grp">
              <div class="bm-scope-grp__head">
                <h3>{{ grp.title }}</h3>
                <BmBadge :tone="grp.tone">{{ grp.badge }}</BmBadge>
              </div>
              <label
                v-for="sc in grp.items"
                :key="sc.id"
                :for="`consent-sc-${sc.id}`"
                class="bm-consent-row"
                :class="{ 'bm-consent-row--disabled': !isAccountScopeEnabled(sc.id) }"
              >
                <input
                  :id="`consent-sc-${sc.id}`"
                  type="checkbox"
                  :disabled="!isAccountScopeEnabled(sc.id)"
                  :checked="selectedScopes.includes(sc.id)"
                  @change="toggleScope(sc.id, ($event.target as HTMLInputElement).checked)"
                />
                <span class="bm-consent-row__body">
                  <span class="bm-consent-row__title">
                    <strong>{{ sc.label }}</strong>
                    <code>{{ sc.id }}</code>
                    <BmBadge v-if="!isAccountScopeEnabled(sc.id)" tone="neutral">Disabled in account</BmBadge>
                  </span>
                  <small>{{ sc.description }}</small>
                </span>
              </label>
            </div>
            <p class="bm-client-meta">
              Need a scope that is disabled above? Enable it explicitly first in
              <router-link to="/user-settings/api">Settings -&gt; API, MCP &amp; 2FA</router-link>.
            </p>
          </div>

          <div v-if="preview.accessibleBrands.length > 0" class="bm-section-block">
            <div class="bm-section-head">
              <h2>2. Brand access (role-scoped)</h2>
              <label class="bm-inline-check">
                <input v-model="restrictBrands" type="checkbox" />
                <span>Restrict to specific brands</span>
              </label>
            </div>
            <p v-if="!restrictBrands" class="bm-client-meta">
              All {{ preview.accessibleBrands.length }} accessible brand(s) included, honoring each brand's team RBAC role (read-only reviewers cannot trigger write tools).
            </p>
            <div v-else class="bm-brand-grid">
              <label
                v-for="b in preview.accessibleBrands"
                :key="b.blogId"
                :for="`consent-br-${b.blogId}`"
                class="bm-consent-row"
              >
                <input
                  :id="`consent-br-${b.blogId}`"
                  type="checkbox"
                  :checked="selectedBrandIds.includes(b.blogId)"
                  @change="toggleBrand(b.blogId, ($event.target as HTMLInputElement).checked)"
                />
                <span class="bm-consent-row__body">
                  <span class="bm-consent-row__title">
                    <strong>{{ b.name }}</strong>
                    <BmBadge tone="neutral">{{ b.accessRole }}</BmBadge>
                  </span>
                  <small>blogId #{{ b.blogId }}{{ b.isShared ? ' · shared workspace' : ' · owned' }}</small>
                </span>
              </label>
            </div>
          </div>

          <div class="bm-oauth-actions">
            <BmButton
              type="button"
              variant="secondary"
              :disabled="submitting"
              @click="submitDecision('deny')"
            >
              Deny
            </BmButton>
            <BmButton
              type="submit"
              variant="primary"
              :loading="submitting"
              :disabled="selectedScopes.length === 0 || (restrictBrands && selectedBrandIds.length === 0)"
            >
              Approve &amp; connect {{ preview.clientName }}
            </BmButton>
          </div>
          <p class="bm-client-meta">
            Access tokens expire in 1 hour with rotating 30-day refresh tokens. Revoke anytime in Settings -&gt; API, MCP &amp; 2FA.
          </p>
        </form>
      </section>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import BrandHeaderPublic from '@/components/common/BrandHeaderPublic.vue';
import BmBadge from '@/components/common/designSystem/atoms/BmBadge.vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import BmStateView from '@/components/common/designSystem/atoms/BmStateView.vue';
import { apiRequest } from '@/services/api';
import { useAppStore } from '@/stores/appStore';
import type { McpOAuthAuthorizePreview } from '@/types/api';

const route = useRoute();
const router = useRouter();
const store = useAppStore();

const loading = ref(true);
const submitting = ref(false);
const errorMsg = ref('');
const preview = ref<McpOAuthAuthorizePreview | null>(null);
const selectedScopes = ref<string[]>([]);
const restrictBrands = ref(false);
const selectedBrandIds = ref<number[]>([]);

function queryStr(key: string): string {
  const val = route.query[key];
  return typeof val === 'string' ? val : Array.isArray(val) && typeof val[0] === 'string' ? val[0] : '';
}

const groupedCatalog = computed(() => {
  const items = preview.value?.scopeCatalog ?? [];
  return [
    {
      key: 'read',
      title: 'Read-Only Analytics & Queue',
      badge: 'Low risk',
      tone: 'success' as const,
      items: items.filter((s) => s.group === 'read')
    },
    {
      key: 'safe_write',
      title: 'Safe Writes (Drafts, Goals, Sync)',
      badge: 'Draft only',
      tone: 'accent' as const,
      items: items.filter((s) => s.group === 'safe_write')
    },
    {
      key: 'approval_write',
      title: 'Approval-Gated External Writes',
      badge: '6-gate lock',
      tone: 'warning' as const,
      items: items.filter((s) => s.group === 'approval_write')
    }
  ].filter((g) => g.items.length > 0);
});

const redirectHost = computed(() => {
  const serverHost = (preview.value?.redirectHost || '').trim();
  if (serverHost) return serverHost;
  const raw = (preview.value?.redirectUri || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).host;
  } catch {
    return '';
  }
});

const hasRedirectHost = computed(() => Boolean(redirectHost.value));
const redirectDestination = computed(() => redirectHost.value || preview.value?.redirectUri || '');

function isAccountScopeEnabled(scopeId: string): boolean {
  return (preview.value?.accountApprovedScopes ?? []).includes(scopeId);
}

function toggleScope(id: string, checked: boolean): void {
  if (!isAccountScopeEnabled(id)) return;
  if (checked && !selectedScopes.value.includes(id)) {
    selectedScopes.value = [...selectedScopes.value, id];
  } else if (!checked) {
    selectedScopes.value = selectedScopes.value.filter((s) => s !== id);
  }
}

function toggleBrand(blogId: number, checked: boolean): void {
  if (checked && !selectedBrandIds.value.includes(blogId)) {
    selectedBrandIds.value = [...selectedBrandIds.value, blogId];
  } else if (!checked) {
    selectedBrandIds.value = selectedBrandIds.value.filter((id) => id !== blogId);
  }
}

function goToLogin(): void {
  void router.push({ path: '/login', query: { next: route.fullPath } });
}

async function loadPreview(): Promise<void> {
  loading.value = true;
  errorMsg.value = '';
  try {
    if (!store.bootstrapped) {
      await store.bootstrap();
    }
    if (!store.isAuthenticated) {
      loading.value = false;
      return;
    }
    const qs = new URLSearchParams();
    for (const k of [
      'response_type',
      'client_id',
      'redirect_uri',
      'code_challenge',
      'code_challenge_method',
      'scope',
      'state',
      'resource'
    ]) {
      const v = queryStr(k);
      if (v) qs.set(k, v);
    }
    if (!qs.get('response_type')) qs.set('response_type', 'code');
    const res = await apiRequest<{ data: McpOAuthAuthorizePreview }>(
      `/api/v2/mcp/oauth/authorize-preview?${qs.toString()}`
    );
    preview.value = res.data;
    const enabledAccountScopes = new Set(res.data.accountApprovedScopes ?? []);
    selectedScopes.value = res.data.requestedScopes.filter((s) => enabledAccountScopes.has(s));
    selectedBrandIds.value = res.data.accessibleBrands.map((b) => b.blogId);
  } catch (err) {
    errorMsg.value =
      err instanceof Error ? err.message : 'Invalid or expired OAuth 2.1 authorization request.';
  } finally {
    loading.value = false;
  }
}

async function submitDecision(decision: 'approve' | 'deny'): Promise<void> {
  if (!preview.value) return;
  submitting.value = true;
  errorMsg.value = '';
  try {
    const res = await apiRequest<{ data: { decision: string; redirectUrl: string } }>(
      '/api/v2/mcp/oauth/authorize',
      {
        method: 'POST',
        body: JSON.stringify({
          decision,
          response_type: queryStr('response_type') || 'code',
          client_id: queryStr('client_id'),
          redirect_uri: preview.value.redirectUri,
          code_challenge: queryStr('code_challenge'),
          code_challenge_method: queryStr('code_challenge_method') || 'S256',
          scope: queryStr('scope') || undefined,
          state: preview.value.state || undefined,
          resource: preview.value.resource || undefined,
          scopes: decision === 'approve' ? selectedScopes.value : undefined,
          allowedBrandIds:
            decision === 'approve' && restrictBrands.value ? selectedBrandIds.value : null
        })
      }
    );
    window.location.assign(res.data.redirectUrl);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to complete authorization.';
    submitting.value = false;
  }
}

onMounted(loadPreview);
</script>

<style scoped>
.bm-oauth-shell {
  max-width: 720px;
  margin: 0 auto;
  padding: clamp(24px, 4vw, 56px) 16px 64px;
}

.bm-oauth-card {
  padding: clamp(20px, 3vw, 34px);
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-oauth-eyebrow {
  font-family: var(--font-data);
  font-size: 0.72rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--bm-text-muted);
}

.bm-oauth-card h1 {
  font-size: clamp(1.5rem, 2.8vw, 2.15rem);
  font-weight: 400;
  letter-spacing: -0.025em;
}

.bm-oauth-stack {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-client-box,
.bm-safety-note {
  padding: 0.85rem 1rem;
  border-radius: var(--radius-inputs);
  border: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  font-size: 0.86rem;
}

.bm-client-box__head,
.bm-section-head,
.bm-scope-grp__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.bm-client-meta,
.bm-page-sub {
  font-size: 0.83rem;
  color: var(--bm-text-muted);
  overflow-wrap: anywhere;
}

.bm-section-block,
.bm-scope-grp,
.bm-brand-grid {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.bm-section-block h2 {
  font-size: 0.96rem;
  font-weight: 600;
}

.bm-scope-grp h3 {
  font-family: var(--font-data);
  font-size: 0.74rem;
  text-transform: uppercase;
  color: var(--bm-text-muted);
}

.bm-consent-row {
  display: flex;
  align-items: flex-start;
  gap: 0.6rem;
  padding: 0.6rem 0.75rem;
  border-radius: var(--radius-inputs);
  border: 1px solid var(--bm-divider);
  background: var(--bm-surface);
  cursor: pointer;
}

.bm-consent-row__body {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  min-width: 0;
}

.bm-consent-row__title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.86rem;
}

.bm-consent-row__body small {
  font-size: 0.78rem;
  color: var(--bm-text-muted);
}

.bm-inline-check {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.82rem;
  cursor: pointer;
}

.bm-inline-alert {
  padding: 0.75rem 0.95rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-danger-bg);
  color: var(--bm-danger-text);
  border: 1px solid var(--bm-danger-border);
  font-size: 0.85rem;
}

.bm-oauth-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 0.6rem;
  padding-top: 0.4rem;
}

.bm-oauth-link {
  font-size: 0.85rem;
  color: var(--bm-text-muted);
  text-decoration: underline;
}
</style>
