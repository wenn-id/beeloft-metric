<template>
  <AppShell>
    <div class="bm-bo-page">
      <div class="bm-page-head">
        <div>
          <h1>Operator Backoffice</h1>
          <p class="bm-page-sub">
            Internal administration console covering Feature Flags, Coupons, Deleted Brands,
            OAuth2 Providers, AI Provider, Invoices, API Quota, and Build metadata.
          </p>
        </div>
      </div>

      <BmTabs v-model="activeTab" :tabs="tabs" label="Backoffice modules" />

      <template v-if="overview">
        <!-- Tab 1: Feature Flags -->
        <section v-if="activeTab === 'feature-flags'" class="bm-bo-grid">
          <article
            v-for="(enabled, flagKey) in overview.featureFlags"
            :key="flagKey"
            class="bm-card bm-bo-card"
          >
            <div class="bm-bo-card__head">
              <strong>{{ flagKey }}</strong>
              <BmBadge :tone="enabled ? 'success' : 'neutral'">
                {{ enabled ? 'TRUE' : 'FALSE' }}
              </BmBadge>
            </div>
            <BmButton variant="secondary" size="sm" @click="toggleFlag(String(flagKey))">
              Toggle flag
            </BmButton>
          </article>
        </section>

        <!-- Tab 2: Coupons -->
        <template v-else-if="activeTab === 'coupons-list'">
          <div class="bm-card bm-bo-form-card">
            <h2>Issue Discount Coupon</h2>
            <form class="bm-bo-form" @submit.prevent="createCoupon">
              <div>
                <label for="cpn-code" class="bm-label">Code</label>
                <input id="cpn-code" v-model="cpnCode" type="text" class="bm-input" placeholder="WELCOME30" required />
              </div>
              <div>
                <label for="cpn-pct" class="bm-label">Discount %</label>
                <input id="cpn-pct" v-model.number="cpnPct" type="number" min="5" max="90" class="bm-input" required />
              </div>
              <div>
                <label for="cpn-plan" class="bm-label">Target plan</label>
                <select id="cpn-plan" v-model="cpnPlan" class="bm-select">
                  <option value="STARTER">STARTER</option>
                  <option value="ADVANCED">ADVANCED</option>
                  <option value="ENTERPRISE_CUSTOM">ENTERPRISE_CUSTOM</option>
                </select>
              </div>
              <BmButton type="submit" variant="primary">Create coupon</BmButton>
            </form>
          </div>

          <div class="bm-card bm-table-scroll">
            <table class="bm-table">
              <thead>
                <tr>
                  <th>Coupon Code</th>
                  <th>Discount</th>
                  <th>Plan Target</th>
                  <th>Redemptions</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in overview.coupons" :key="c.id">
                  <td><strong>{{ c.code }}</strong></td>
                  <td class="tabular-nums">{{ c.discountPct }}%</td>
                  <td>{{ c.planTarget }}</td>
                  <td class="tabular-nums">{{ c.redemptions }} / {{ c.maxRedemptions }}</td>
                  <td><BmBadge :tone="c.active ? 'success' : 'neutral'">{{ c.active ? 'Active' : 'Inactive' }}</BmBadge></td>
                  <td>
                    <BmButton variant="secondary" size="sm" @click="toggleCoupon(c.id)">
                      {{ c.active ? 'Disable' : 'Enable' }}
                    </BmButton>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>

        <!-- Tab 3: Restore Profiles & Users Search -->
        <template v-else-if="activeTab === 'restoreProfiles'">
          <section class="bm-card bm-bo-form-card">
            <h2>Operator Accounts & Plan Controls</h2>
            <p v-if="adminFeedback" class="bm-page-sub" role="status">{{ adminFeedback }}</p>
            <div class="bm-table-scroll">
              <table class="bm-table">
                <thead>
                  <tr>
                    <th>User ID</th>
                    <th>Email</th>
                    <th>Name</th>
                    <th>Plan</th>
                    <th>Status</th>
                    <th>Controls</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="u in overview.usersList" :key="u.userId">
                    <td class="tabular-nums">{{ u.userId }}</td>
                    <td>{{ u.email }}</td>
                    <td>{{ u.name }}</td>
                    <td>
                      <label :for="`bo-plan-${u.userId}`" class="sr-only">Plan for {{ u.email }}</label>
                      <select
                        :id="`bo-plan-${u.userId}`"
                        :value="u.plan"
                        class="bm-select bm-bo-plan-select"
                        @change="updateUser(u.userId, { plan: ($event.target as HTMLSelectElement).value })"
                      >
                        <option value="FREE">FREE</option>
                        <option value="STARTER">STARTER</option>
                        <option value="ADVANCED">ADVANCED</option>
                        <option value="ENTERPRISE_CUSTOM">ENTERPRISE_CUSTOM</option>
                      </select>
                    </td>
                    <td>
                      <BmBadge :tone="u.status === 'ACTIVE' ? 'success' : 'danger'">
                        {{ u.status }}
                      </BmBadge>
                    </td>
                    <td>
                      <BmButton
                        v-if="u.userId !== store.user?.userId"
                        :variant="u.status === 'ACTIVE' ? 'danger' : 'secondary'"
                        size="sm"
                        @click="updateUser(u.userId, { status: u.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' })"
                      >
                        {{ u.status === 'ACTIVE' ? 'Suspend' : 'Activate' }}
                      </BmButton>
                      <BmBadge v-else tone="accent">Owner (You)</BmBadge>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section class="bm-card bm-bo-form-card">
            <h2>Deleted Brands Recovery</h2>
            <p v-if="overview.deletedBrands.length === 0" class="bm-page-sub">
              No soft-deleted brands pending recovery.
            </p>
            <div v-else class="bm-bo-grid">
              <article v-for="db in overview.deletedBrands" :key="db.blogId" class="bm-card bm-bo-card">
                <div>
                  <strong>{{ db.name }} (ID: {{ db.blogId }})</strong>
                  <p v-if="db.ownerEmail" class="bm-page-sub">Owner: {{ db.ownerEmail }}</p>
                </div>
                <BmButton variant="primary" size="sm" @click="restoreBrand(db.blogId)">Restore brand</BmButton>
              </article>
            </div>
          </section>
        </template>

        <!-- Tab 4: OAuth2 Provider Setup -->
        <section v-else-if="activeTab === 'oauth-apps'" class="bm-bo-oauth-list">
          <div class="bm-card bm-bo-form-card">
            <h2>Official Social &amp; Ads OAuth2 Providers</h2>
            <p class="bm-page-sub">
              Register the callback URLs below in each developer portal and save your Client ID &amp; Client Secret here (or via Cloudflare Worker secrets) to activate 1-click real account sign-in in Brand Connections.
            </p>
            <p v-if="oauthFeedback" class="bm-bo-feedback" role="status">{{ oauthFeedback }}</p>
          </div>

          <article v-for="item in oauthApps" :key="item.provider" class="bm-card bm-bo-form-card">
            <div class="bm-bo-card__head">
              <div>
                <strong>{{ item.label }}</strong>
                <div class="bm-page-sub">
                  Secrets: <code>{{ item.envHint }}</code> ·
                  <a :href="item.consoleUrl" target="_blank" rel="noopener noreferrer">Open developer portal ↗</a>
                </div>
              </div>
              <BmBadge :tone="item.source === 'none' ? 'neutral' : 'success'">
                {{ item.source === 'env' ? 'Active (Cloudflare Secret)' : item.source === 'admin' ? 'Active (Admin Saved)' : 'Not configured' }}
              </BmBadge>
            </div>

            <div class="bm-bo-callbacks">
              <span class="bm-label">Authorized Redirect Callback URL(s):</span>
              <div class="bm-bo-cb-list">
                <button
                  v-for="cb in item.callbackUrls"
                  :key="cb"
                  type="button"
                  class="bm-bo-cb-code"
                  :title="`Copy ${cb}`"
                  @click="copyCallback(cb)"
                >
                  <code>{{ cb }}</code>
                  <span class="bm-bo-cb-copy">Copy</span>
                </button>
              </div>
            </div>

            <form class="bm-bo-oauth-form" @submit.prevent="saveOAuthApp(item.provider)">
              <div>
                <label :for="`oa-id-${item.provider}`" class="bm-label">Client ID / App ID</label>
                <input
                  :id="`oa-id-${item.provider}`"
                  v-model="oauthDrafts[item.provider].clientId"
                  type="text"
                  class="bm-input"
                  placeholder="Paste Client ID"
                  required
                />
              </div>
              <div>
                <label :for="`oa-sec-${item.provider}`" class="bm-label">
                  Client Secret {{ item.hasSecret ? '(saved, leave blank to keep)' : '' }}
                </label>
                <input
                  :id="`oa-sec-${item.provider}`"
                  v-model="oauthDrafts[item.provider].clientSecret"
                  type="password"
                  class="bm-input"
                  :placeholder="item.hasSecret ? '•••••••• (saved)' : 'Paste Client Secret'"
                  :required="!item.hasSecret"
                />
              </div>
              <div v-if="item.provider === 'meta'">
                <label for="oa-cfg-meta" class="bm-label">
                  Instagram Unified Login Config ID (optional, no Facebook Page required)
                </label>
                <input
                  id="oa-cfg-meta"
                  v-model="oauthDrafts.meta.configId"
                  type="text"
                  class="bm-input"
                  placeholder="Paste config_id from Meta > Instagram API > Unified login"
                />
              </div>
              <div class="bm-bo-oauth-actions">
                <BmButton type="submit" variant="primary" size="sm" :loading="savingOAuth === item.provider">
                  Save provider
                </BmButton>
                <BmButton
                  v-if="item.source === 'admin' || item.configIdSource === 'admin'"
                  type="button"
                  variant="secondary"
                  size="sm"
                  @click="clearOAuthApp(item.provider)"
                >
                  Clear
                </BmButton>
              </div>
            </form>
          </article>
        </section>

        <!-- Tab 5: AI Provider & Model -->
        <section v-else-if="activeTab === 'ai-provider'" class="bm-bo-oauth-list">
          <div class="bm-card bm-bo-form-card">
            <div class="bm-bo-card__head">
              <div>
                <h2>AI Provider &amp; Model Settings</h2>
                <p class="bm-page-sub">
                  Switch AI gateway, model, or reasoning effort immediately without SSH or server restart. API keys saved here are encrypted at rest in SQLite.
                </p>
              </div>
              <BmBadge :tone="aiProvider?.hasApiKey ? 'success' : 'warning'">
                {{
                  aiProvider?.configSource === 'admin'
                    ? 'Active (Backoffice)'
                    : aiProvider?.configSource === 'env'
                      ? 'Active (Server .env)'
                      : 'Fallback Only'
                }}
              </BmBadge>
            </div>

            <div class="bm-bo-presets">
              <span class="bm-label">Quick presets:</span>
              <div class="bm-bo-cb-list">
                <button type="button" class="bm-bo-cb-code" @click="applyAiPreset('sumopod')">
                  <span>SumoPod</span>
                  <span class="bm-bo-cb-copy">ai.sumopod.com/v1</span>
                </button>
                <button type="button" class="bm-bo-cb-code" @click="applyAiPreset('openai')">
                  <span>OpenAI</span>
                  <span class="bm-bo-cb-copy">api.openai.com/v1</span>
                </button>
                <button type="button" class="bm-bo-cb-code" @click="applyAiPreset('gemini')">
                  <span>Google Gemini</span>
                  <span class="bm-bo-cb-copy">gemini-2.5-flash</span>
                </button>
              </div>
            </div>

            <p
              v-if="aiFeedback"
              :class="['bm-bo-feedback', aiFeedbackIsError ? 'bm-bo-feedback--error' : '']"
              role="status"
            >
              {{ aiFeedback }}
            </p>
          </div>

          <article class="bm-card bm-bo-form-card">
            <form class="bm-bo-ai-form" @submit.prevent="saveAiProvider">
              <div class="bm-bo-ai-grid">
                <div>
                  <label for="ai-provider-mode" class="bm-label">Provider Type</label>
                  <select id="ai-provider-mode" v-model="aiDraft.provider" class="bm-select">
                    <option value="openai_compatible">OpenAI-compatible (SumoPod / OpenAI / Gateway)</option>
                    <option value="gemini">Google Gemini API</option>
                  </select>
                </div>

                <div v-if="aiDraft.provider === 'openai_compatible'">
                  <label for="ai-base-url" class="bm-label">Base URL</label>
                  <input
                    id="ai-base-url"
                    v-model="aiDraft.baseUrl"
                    type="url"
                    class="bm-input"
                    placeholder="https://ai.sumopod.com/v1"
                    required
                  />
                </div>

                <div>
                  <label for="ai-model-id" class="bm-label">Model ID</label>
                  <div class="bm-bo-model-row">
                    <input
                      id="ai-model-id"
                      v-model="aiDraft.model"
                      type="text"
                      class="bm-input"
                      placeholder="deepseek-v4.1-flash-1017 or gpt-4o-mini"
                      required
                    />
                    <BmButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      :loading="loadingAiModels"
                      @click="loadAiModels"
                    >
                      Load models
                    </BmButton>
                  </div>
                </div>

                <div v-if="aiDraft.provider === 'openai_compatible'">
                  <label for="ai-reasoning-effort" class="bm-label">Reasoning Effort</label>
                  <select id="ai-reasoning-effort" v-model="aiDraft.reasoningEffort" class="bm-select">
                    <option value="">Auto / omit (non-reasoning models like gpt-4o-mini)</option>
                    <option value="none">none (fastest &amp; lowest tokens for reasoning models)</option>
                    <option value="minimal">minimal</option>
                    <option value="low">low</option>
                    <option value="medium">medium</option>
                    <option value="high">high</option>
                  </select>
                </div>

                <div class="bm-bo-ai-full">
                  <label for="ai-api-key" class="bm-label">
                    API Key
                    {{
                      aiProvider?.provider === aiDraft.provider && aiProvider?.apiKeySource === 'admin'
                        ? '(saved in Backoffice, leave blank to keep)'
                        : aiProvider?.provider === aiDraft.provider && aiProvider?.apiKeySource === 'env'
                          ? '(using server .env key, leave blank to keep)'
                          : '(required)'
                    }}
                  </label>
                  <input
                    id="ai-api-key"
                    v-model="aiDraft.apiKey"
                    type="password"
                    class="bm-input"
                    :placeholder="
                      aiProvider?.provider === aiDraft.provider && aiProvider?.hasApiKey
                        ? '•••••••• (saved)'
                        : aiDraft.provider === 'gemini'
                          ? 'AIza...'
                          : 'sk-...'
                    "
                    :required="!(aiProvider?.provider === aiDraft.provider && aiProvider?.hasApiKey)"
                  />
                </div>
              </div>

              <div v-if="availableAiModels.length > 0" class="bm-bo-callbacks">
                <span class="bm-label">Available models from provider (click to select):</span>
                <div class="bm-bo-cb-list">
                  <button
                    v-for="m in availableAiModels"
                    :key="m"
                    type="button"
                    :class="['bm-bo-cb-code', aiDraft.model === m ? 'bm-bo-cb-code--active' : '']"
                    @click="aiDraft.model = m"
                  >
                    <code>{{ m }}</code>
                  </button>
                </div>
              </div>

              <div class="bm-bo-oauth-actions">
                <BmButton type="submit" variant="primary" size="sm" :loading="savingAi">
                  Save AI settings
                </BmButton>
                <BmButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  :loading="testingAi"
                  @click="testAiConnection"
                >
                  Test connection
                </BmButton>
                <BmButton
                  v-if="aiProvider?.configSource === 'admin'"
                  type="button"
                  variant="secondary"
                  size="sm"
                  :loading="savingAi"
                  @click="clearAiProvider"
                >
                  Reset to server .env
                </BmButton>
              </div>
            </form>
          </article>
        </section>

        <!-- Tab 6: Invoices, API Consumption & Build -->
        <template v-else>
          <div class="bm-bo-grid">
            <article class="bm-card bm-bo-card">
              <h2>API Consumption (Today)</h2>
              <strong class="bm-big-num tabular-nums">
                {{ overview.apiConsumption.callsToday }} / {{ overview.apiConsumption.quotaPerDay.toLocaleString() }}
              </strong>
              <BmProgressBar :value="overview.apiConsumption.callsToday" :max="overview.apiConsumption.quotaPerDay" />
            </article>

            <article class="bm-card bm-bo-card">
              <h2>Edge Build &amp; Runtime</h2>
              <p>App Version: <strong>{{ overview.buildInfo.version }}</strong></p>
              <p>Build Channel: <code>{{ overview.buildInfo.referenceBuild }}</code></p>
              <p>Runtime: <code>{{ overview.buildInfo.runtime }}</code></p>
            </article>

            <article v-if="overview.readiness" class="bm-card bm-bo-card">
              <h2>Production Readiness</h2>
              <div class="bm-bo-readiness">
                <div class="bm-bo-card__head">
                  <span>Cloudflare D1 Database</span>
                  <BmBadge :tone="overview.readiness.d1Bound ? 'success' : 'warning'">
                    {{ overview.readiness.d1Bound ? 'Bound' : 'Local' }}
                  </BmBadge>
                </div>
                <div class="bm-bo-card__head">
                  <span>Workers AI / LLM</span>
                  <BmBadge :tone="overview.readiness.aiBound ? 'success' : 'warning'">
                    {{ overview.readiness.aiBound ? 'Active' : 'Fallback' }}
                  </BmBadge>
                </div>
                <div class="bm-bo-card__head">
                  <span>Cloudflare R2 Media</span>
                  <BmBadge :tone="overview.readiness.r2Bound ? 'success' : 'neutral'">
                    {{ overview.readiness.r2Bound ? 'Bound' : 'D1 Fallback (<=1MB)' }}
                  </BmBadge>
                </div>
                <div class="bm-bo-card__head">
                  <span>Transactional Email</span>
                  <BmBadge :tone="overview.readiness.emailConfigured ? 'success' : 'neutral'">
                    {{ overview.readiness.emailConfigured ? 'Configured' : 'Secret Pending' }}
                  </BmBadge>
                </div>
                <div class="bm-bo-card__head">
                  <span>Social Webhooks (HMAC)</span>
                  <BmBadge :tone="overview.readiness.webhookConfigured ? 'success' : 'neutral'">
                    {{ overview.readiness.webhookConfigured ? 'Active' : 'Fail-Closed (503)' }}
                  </BmBadge>
                </div>
                <div class="bm-bo-card__head">
                  <span>Billing &amp; OAuth Secrets</span>
                  <BmBadge
                    :tone="
                      overview.readiness.billingProviders.midtrans ||
                      overview.readiness.billingProviders.stripe
                        ? 'success'
                        : 'neutral'
                    "
                  >
                    {{ overview.readiness.oauthConfiguredCount }} OAuth /
                    {{
                      [
                        overview.readiness.billingProviders.midtrans ? 'Midtrans' : '',
                        overview.readiness.billingProviders.stripe ? 'Stripe' : ''
                      ]
                        .filter(Boolean)
                        .join('+') || 'Pending'
                    }}
                  </BmBadge>
                </div>
              </div>
            </article>
          </div>

          <section class="bm-card bm-bo-form-card">
            <div class="bm-bo-card__head">
              <h2>Invoices ({{ invoiceTotal.toLocaleString() }} total)</h2>
              <div class="bm-bo-oauth-actions">
                <span class="bm-page-sub tabular-nums">
                  Showing {{ invoiceTotal === 0 ? 0 : invoiceOffset + 1 }}-{{
                    Math.min(invoiceOffset + invoiceItems.length, invoiceTotal)
                  }}
                  of {{ invoiceTotal }}
                </span>
                <BmButton
                  variant="secondary"
                  size="sm"
                  :disabled="invoiceOffset === 0 || loadingInvoices"
                  @click="loadInvoicesPage(Math.max(0, invoiceOffset - invoiceLimit))"
                >
                  Previous
                </BmButton>
                <BmButton
                  variant="secondary"
                  size="sm"
                  :disabled="!invoiceHasMore || loadingInvoices"
                  @click="loadInvoicesPage(invoiceOffset + invoiceLimit)"
                >
                  Next
                </BmButton>
              </div>
            </div>
            <div class="bm-table-scroll" role="region" aria-label="Backoffice invoices" tabindex="0">
              <table class="bm-table">
                <thead>
                  <tr>
                    <th>Invoice ID</th>
                    <th>Date</th>
                    <th>Account</th>
                    <th>Plan</th>
                    <th>Amount</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="inv in invoiceItems" :key="inv.id">
                    <td><strong>{{ inv.id }}</strong></td>
                    <td class="tabular-nums">{{ inv.date }}</td>
                    <td>{{ inv.customerEmail }}</td>
                    <td>{{ inv.plan }}</td>
                    <td class="tabular-nums">${{ inv.amountUsd }}</td>
                    <td><BmBadge tone="success">{{ inv.status }}</BmBadge></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </template>
      </template>
    </div>
  </AppShell>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppShell from '@/components/layout/AppShell.vue';
import BmBadge from '@/components/common/designSystem/atoms/BmBadge.vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import BmProgressBar from '@/components/common/designSystem/atoms/BmProgressBar.vue';
import BmTabs from '@/components/common/designSystem/atoms/BmTabs.vue';
import { useAppStore } from '@/stores/appStore';
import { apiRequest } from '@/services/api';
import type { BackofficeOverview } from '@/types/api';

const route = useRoute();
const router = useRouter();
const store = useAppStore();

const tabs = [
  { id: 'feature-flags', label: 'Feature Flags' },
  { id: 'coupons-list', label: 'Coupons' },
  { id: 'restoreProfiles', label: 'Users & Restore' },
  { id: 'oauth-apps', label: 'OAuth2 Providers' },
  { id: 'ai-provider', label: 'AI Provider' },
  { id: 'build', label: 'Invoices, API & Build' }
];

function tabFromPath(p: string): string {
  if (p.includes('coupons')) return 'coupons-list';
  if (p.includes('restore') || p.includes('user-search')) return 'restoreProfiles';
  if (p.includes('oauth-apps')) return 'oauth-apps';
  if (p.includes('ai-provider')) return 'ai-provider';
  if (p.includes('invoices') || p.includes('api-consumption') || p.includes('build')) return 'build';
  return 'feature-flags';
}

interface AiProviderSummary {
  provider: 'openai_compatible' | 'gemini';
  baseUrl: string;
  model: string;
  reasoningEffort: string;
  hasApiKey: boolean;
  apiKeySource: 'admin' | 'env' | 'none';
  configSource: 'admin' | 'env' | 'none';
  updatedAt: string | null;
}

interface OAuthAppRow {
  provider: 'meta' | 'instagram' | 'threads' | 'google' | 'tiktok' | 'twitter' | 'linkedin' | 'pinterest' | 'twitch';
  label: string;
  networks: string[];
  consoleUrl: string;
  envHint: string;
  clientId: string;
  hasSecret: boolean;
  source: 'env' | 'admin' | 'none';
  configId?: string;
  configIdSource?: 'env' | 'admin' | 'none';
  callbackUrls: string[];
}

const activeTab = ref(tabFromPath(route.path));
const overview = ref<BackofficeOverview | null>(null);
const oauthApps = ref<OAuthAppRow[]>([]);
const oauthDrafts = ref<Record<string, { clientId: string; clientSecret: string; configId?: string }>>({
  meta: { clientId: '', clientSecret: '', configId: '' },
  instagram: { clientId: '', clientSecret: '' },
  threads: { clientId: '', clientSecret: '' },
  google: { clientId: '', clientSecret: '' },
  tiktok: { clientId: '', clientSecret: '' },
  twitter: { clientId: '', clientSecret: '' },
  linkedin: { clientId: '', clientSecret: '' },
  pinterest: { clientId: '', clientSecret: '' },
  twitch: { clientId: '', clientSecret: '' }
});
const savingOAuth = ref('');
const oauthFeedback = ref('');
const aiProvider = ref<AiProviderSummary | null>(null);
const aiDraft = ref<{
  provider: 'openai_compatible' | 'gemini';
  baseUrl: string;
  model: string;
  reasoningEffort: string;
  apiKey: string;
}>({
  provider: 'openai_compatible',
  baseUrl: 'https://ai.sumopod.com/v1',
  model: 'deepseek-v4.1-flash-1017',
  reasoningEffort: '',
  apiKey: ''
});
const availableAiModels = ref<string[]>([]);
const savingAi = ref(false);
const loadingAiModels = ref(false);
const testingAi = ref(false);
const aiFeedback = ref('');
const aiFeedbackIsError = ref(false);
const cpnCode = ref('');
const cpnPct = ref(20);
const cpnPlan = ref('STARTER');
const adminFeedback = ref('');
const invoiceItems = ref<BackofficeOverview['invoices']>([]);
const invoiceTotal = ref(0);
const invoiceOffset = ref(0);
const invoiceLimit = 50;
const invoiceHasMore = ref(false);
const loadingInvoices = ref(false);

async function loadInvoicesPage(offset: number): Promise<void> {
  loadingInvoices.value = true;
  try {
    const res = await apiRequest<{
      data: {
        items: BackofficeOverview['invoices'];
        total: number;
        limit: number;
        offset: number;
        hasMore: boolean;
      };
    }>(`/api/v2/backoffice/invoices?limit=${invoiceLimit}&offset=${offset}`);
    invoiceItems.value = res.data.items;
    invoiceTotal.value = res.data.total;
    invoiceOffset.value = res.data.offset;
    invoiceHasMore.value = res.data.hasMore;
  } finally {
    loadingInvoices.value = false;
  }
}

async function loadBackoffice(): Promise<void> {
  const [res, oaRes, aiRes] = await Promise.all([
    apiRequest<{ data: BackofficeOverview }>('/api/v2/backoffice/overview'),
    apiRequest<{ data: OAuthAppRow[] }>('/api/v2/backoffice/oauth-apps').catch(() => ({ data: [] })),
    apiRequest<{ data: AiProviderSummary }>('/api/v2/backoffice/ai-provider').catch(() => ({ data: null }))
  ]);
  overview.value = res.data;
  invoiceItems.value = res.data.invoices;
  invoiceTotal.value = res.data.invoicesPagination?.total ?? res.data.invoices.length;
  invoiceOffset.value = res.data.invoicesPagination?.offset ?? 0;
  invoiceHasMore.value = Boolean(res.data.invoicesPagination?.hasMore);
  oauthApps.value = oaRes.data;
  for (const row of oaRes.data) {
    oauthDrafts.value[row.provider] = {
      clientId: row.clientId || '',
      clientSecret: '',
      ...(row.provider === 'meta' ? { configId: row.configId || '' } : {})
    };
  }
  if (aiRes.data) {
    aiProvider.value = aiRes.data;
    aiDraft.value = {
      provider: aiRes.data.provider,
      baseUrl: aiRes.data.baseUrl || 'https://ai.sumopod.com/v1',
      model: aiRes.data.model || '',
      reasoningEffort: aiRes.data.reasoningEffort || '',
      apiKey: ''
    };
  }
}

function applyAiPreset(preset: 'sumopod' | 'openai' | 'gemini'): void {
  aiFeedback.value = '';
  aiFeedbackIsError.value = false;
  availableAiModels.value = [];
  if (preset === 'sumopod') {
    aiDraft.value.provider = 'openai_compatible';
    aiDraft.value.baseUrl = 'https://ai.sumopod.com/v1';
    if (!aiDraft.value.model || aiDraft.value.model.startsWith('gemini-')) {
      aiDraft.value.model = 'deepseek-v4.1-flash-1017';
    }
    return;
  }
  if (preset === 'openai') {
    aiDraft.value.provider = 'openai_compatible';
    aiDraft.value.baseUrl = 'https://api.openai.com/v1';
    aiDraft.value.model = 'gpt-4o-mini';
    aiDraft.value.reasoningEffort = '';
    return;
  }
  aiDraft.value.provider = 'gemini';
  aiDraft.value.baseUrl = '';
  aiDraft.value.model = 'gemini-2.5-flash';
  aiDraft.value.reasoningEffort = '';
}

async function loadAiModels(): Promise<void> {
  loadingAiModels.value = true;
  aiFeedback.value = '';
  aiFeedbackIsError.value = false;
  try {
    const res = await apiRequest<{ data: { provider: string; models: string[] } }>(
      '/api/v2/backoffice/ai-provider/models',
      {
        method: 'POST',
        body: JSON.stringify({
          provider: aiDraft.value.provider,
          baseUrl: aiDraft.value.baseUrl || undefined,
          apiKey: aiDraft.value.apiKey || undefined
        })
      }
    );
    availableAiModels.value = res.data.models;
    if (res.data.models.length === 0) {
      aiFeedback.value = 'Provider returned 0 models for this API key.';
      aiFeedbackIsError.value = true;
    } else {
      if (!res.data.models.includes(aiDraft.value.model)) {
        aiDraft.value.model = res.data.models[0];
      }
      aiFeedback.value = `Loaded ${res.data.models.length} model(s) from provider. Click a model below then save.`;
    }
  } catch (err) {
    aiFeedbackIsError.value = true;
    aiFeedback.value = err instanceof Error ? err.message : 'Unable to load models from provider.';
  } finally {
    loadingAiModels.value = false;
  }
}

async function saveAiProvider(): Promise<void> {
  savingAi.value = true;
  aiFeedback.value = '';
  aiFeedbackIsError.value = false;
  try {
    const res = await apiRequest<{ ok: boolean; data: AiProviderSummary }>(
      '/api/v2/backoffice/ai-provider',
      {
        method: 'PUT',
        body: JSON.stringify({
          provider: aiDraft.value.provider,
          baseUrl: aiDraft.value.provider === 'openai_compatible' ? aiDraft.value.baseUrl : undefined,
          model: aiDraft.value.model,
          reasoningEffort:
            aiDraft.value.provider === 'openai_compatible' ? aiDraft.value.reasoningEffort : undefined,
          apiKey: aiDraft.value.apiKey || undefined
        })
      }
    );
    aiProvider.value = res.data;
    aiDraft.value.apiKey = '';
    aiFeedback.value = `Saved AI settings (${res.data.model}). Active immediately across Planner AI Draft and Inbox AI Reply without restarting the server.`;
    await loadBackoffice();
  } catch (err) {
    aiFeedbackIsError.value = true;
    aiFeedback.value = err instanceof Error ? err.message : 'Unable to save AI provider settings.';
  } finally {
    savingAi.value = false;
  }
}

async function clearAiProvider(): Promise<void> {
  savingAi.value = true;
  aiFeedback.value = '';
  aiFeedbackIsError.value = false;
  try {
    await apiRequest('/api/v2/backoffice/ai-provider', {
      method: 'PUT',
      body: JSON.stringify({ clear: true })
    });
    availableAiModels.value = [];
    aiFeedback.value = 'Cleared Backoffice AI override. Now using server .env defaults.';
    await loadBackoffice();
  } catch (err) {
    aiFeedbackIsError.value = true;
    aiFeedback.value = err instanceof Error ? err.message : 'Unable to reset AI provider settings.';
  } finally {
    savingAi.value = false;
  }
}

async function testAiConnection(): Promise<void> {
  testingAi.value = true;
  aiFeedback.value = '';
  aiFeedbackIsError.value = false;
  try {
    const res = await apiRequest<{
      data: {
        ok: boolean;
        model: string;
        latencyMs: number;
        replyPreview: string;
        completionTokens: number | null;
        reasoningTokens: number | null;
      };
    }>('/api/v2/backoffice/ai-provider/test', {
      method: 'POST',
      body: JSON.stringify({
        provider: aiDraft.value.provider,
        baseUrl: aiDraft.value.provider === 'openai_compatible' ? aiDraft.value.baseUrl : undefined,
        model: aiDraft.value.model,
        reasoningEffort:
          aiDraft.value.provider === 'openai_compatible' ? aiDraft.value.reasoningEffort : undefined,
        apiKey: aiDraft.value.apiKey || undefined
      })
    });
    const d = res.data;
    const tokenNote =
      d.completionTokens !== null
        ? `, ${d.completionTokens} tokens${d.reasoningTokens !== null ? ` (${d.reasoningTokens} reasoning)` : ''}`
        : '';
    aiFeedback.value = `Connection OK: ${d.model} responded "${d.replyPreview}" in ${d.latencyMs} ms${tokenNote}.`;
  } catch (err) {
    aiFeedbackIsError.value = true;
    aiFeedback.value = err instanceof Error ? err.message : 'AI connection test failed.';
  } finally {
    testingAi.value = false;
  }
}

async function saveOAuthApp(provider: OAuthAppRow['provider']): Promise<void> {
  const draft = oauthDrafts.value[provider];
  if (!draft) return;
  savingOAuth.value = provider;
  oauthFeedback.value = '';
  try {
    await apiRequest('/api/v2/backoffice/oauth-apps', {
      method: 'PUT',
      body: JSON.stringify({
        provider,
        clientId: draft.clientId,
        clientSecret: draft.clientSecret || undefined,
        ...(provider === 'meta' ? { configId: (draft.configId || '').trim() } : {})
      })
    });
    oauthFeedback.value = `Saved ${provider.toUpperCase()} OAuth2 credentials. 1-click sign-in is now active in Brand Connections.`;
    await loadBackoffice();
  } catch (err) {
    oauthFeedback.value = err instanceof Error ? err.message : 'Unable to save OAuth2 provider.';
  } finally {
    savingOAuth.value = '';
  }
}

async function clearOAuthApp(provider: OAuthAppRow['provider']): Promise<void> {
  savingOAuth.value = provider;
  oauthFeedback.value = '';
  try {
    await apiRequest('/api/v2/backoffice/oauth-apps', {
      method: 'PUT',
      body: JSON.stringify({ provider, clear: true })
    });
    oauthFeedback.value = `Cleared admin-saved ${provider.toUpperCase()} OAuth2 credentials.`;
    await loadBackoffice();
  } finally {
    savingOAuth.value = '';
  }
}

async function copyCallback(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url);
    oauthFeedback.value = `Copied redirect URL: ${url}`;
  } catch {
    oauthFeedback.value = url;
  }
}

async function toggleFlag(key: string): Promise<void> {
  await apiRequest(`/api/v2/backoffice/feature-flags/${key}`, { method: 'PATCH' });
  await store.bootstrap();
  await loadBackoffice();
}

async function createCoupon(): Promise<void> {
  await apiRequest('/api/v2/backoffice/coupons', {
    method: 'POST',
    body: JSON.stringify({ code: cpnCode.value, discountPct: cpnPct.value, planTarget: cpnPlan.value })
  });
  cpnCode.value = '';
  await loadBackoffice();
}

async function toggleCoupon(id: string): Promise<void> {
  await apiRequest(`/api/v2/backoffice/coupons/${id}`, { method: 'PATCH' });
  await loadBackoffice();
}

async function updateUser(
  userId: number,
  patch: { plan?: string; status?: 'ACTIVE' | 'SUSPENDED' }
): Promise<void> {
  adminFeedback.value = '';
  await apiRequest(`/api/v2/backoffice/users/${userId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch)
  });
  adminFeedback.value = `Updated account #${userId}.`;
  await loadBackoffice();
}

async function restoreBrand(blogId: number): Promise<void> {
  await apiRequest(`/api/v2/backoffice/restore-brand/${blogId}`, { method: 'POST' });
  await store.bootstrap();
  await loadBackoffice();
}

watch(() => route.path, (p) => {
  activeTab.value = tabFromPath(p);
});

watch(activeTab, (t) => {
  const target = `/backoffice/${t}`;
  if (route.path !== target) {
    router.replace({ path: target, query: route.query });
  }
});

onMounted(loadBackoffice);
</script>

<style scoped>
.bm-bo-page {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}

.bm-page-sub {
  color: var(--bm-text-muted);
}

.bm-bo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 1rem;
}

.bm-bo-card,
.bm-bo-form-card {
  padding: 1.125rem;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.bm-bo-card__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}

.bm-bo-readiness {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  font-size: 0.875rem;
}

.bm-bo-form {
  display: grid;
  grid-template-columns: 1fr 130px 210px auto;
  gap: 0.75rem;
  align-items: end;
}

.bm-bo-plan-select {
  min-width: 170px;
}

.bm-big-num {
  font-size: 1.5rem;
}

.bm-table-scroll {
  overflow-x: auto;
  padding: 0.5rem;
}

.bm-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 580px;
}

.bm-table th,
.bm-table td {
  padding: 0.75rem;
  border-bottom: 1px solid var(--bm-divider);
  text-align: left;
  font-size: 0.875rem;
}

@media (max-width: 820px) {
  .bm-bo-form,
  .bm-bo-oauth-form {
    grid-template-columns: 1fr;
  }
}

.bm-bo-oauth-list {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-bo-feedback {
  padding: 0.65rem 0.9rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-success-bg);
  color: var(--bm-success-text);
  border: 1px solid var(--bm-success-border);
  font-size: 0.875rem;
  font-weight: 500;
}

.bm-bo-callbacks {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.bm-bo-cb-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}

.bm-bo-cb-code {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 44px;
  font-size: 0.78rem;
  padding: 0.25rem 0.65rem;
  border-radius: 8px;
  background: var(--bm-subtle);
  border: 1px solid var(--bm-divider);
  color: var(--bm-text);
  cursor: pointer;
}

.bm-bo-cb-code:hover {
  border-color: var(--bm-control-border);
}

.bm-bo-cb-copy {
  font-weight: 600;
  color: var(--bm-accent);
}

.bm-bo-oauth-form {
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: 0.75rem;
  align-items: end;
}

.bm-bo-oauth-actions {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.bm-bo-presets {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.bm-bo-ai-form {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-bo-ai-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.85rem;
}

.bm-bo-ai-full {
  grid-column: 1 / -1;
}

.bm-bo-model-row {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}

.bm-bo-model-row .bm-input {
  flex: 1 1 auto;
  min-width: 0;
}

.bm-bo-cb-code--active {
  border-color: var(--bm-accent);
  background: var(--bm-accent-soft, var(--bm-subtle));
}

.bm-bo-feedback--error {
  background: var(--bm-danger-bg, #fef2f2);
  color: var(--bm-danger-text, #b91c1c);
  border-color: var(--bm-danger-border, #fecaca);
}

@media (max-width: 820px) {
  .bm-bo-ai-grid {
    grid-template-columns: 1fr;
  }
}
</style>
