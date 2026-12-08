<template>
  <AppShell>
    <div class="bm-tasks-page">
      <div class="bm-page-head">
        <div>
          <h1>My Tasks &amp; Approval Portal</h1>
          <p class="bm-page-sub">
            Review scheduled post approvals and AI Agent high-impact action requests for
            <strong>{{ store.activeBrand?.name }}</strong>.
          </p>
        </div>
        <router-link :to="`/planner?blogId=${store.activeBlogId}`" class="bm-link-btn">
          Open Planner
        </router-link>
      </div>

      <BmTabs v-model="activeTab" :tabs="tabs" label="Task filters" />

      <p v-if="actionError" class="bm-error-text" role="alert">{{ actionError }}</p>

      <BmStateView
        v-if="loading"
        kind="loading"
        title="Loading approval tasks"
        description="Fetching pending, approved, and rejected post reviews."
      />

      <BmStateView
        v-else-if="tasks.length === 0"
        kind="empty"
        badge-text="No tasks"
        title="No approval tasks in this queue"
        description="Check the Submit for Review box inside Planner Composer to create an approval task."
        action-label="Go to Planner"
        @action="router.push(`/planner?blogId=${store.activeBlogId}`)"
      />

      <div v-else class="bm-tasks-grid">
        <article v-for="t in tasks" :key="t.id" class="bm-card bm-task-card">
          <div class="bm-task-card__top">
            <span class="bm-task-meta">
              <span class="bm-task-networks">
                <NetworkBadge
                  v-for="net in (t.networks && t.networks.length ? t.networks : [t.network])"
                  :key="net"
                  :network="net"
                />
              </span>
              <time class="tabular-nums">{{ t.scheduledAt.replace('T', ' ') }}</time>
            </span>
            <span class="bm-task-badges">
              <BmBadge v-if="t.requestedByAgent" tone="accent">AI Agent</BmBadge>
              <BmBadge v-if="t.actionKind" tone="neutral">{{ actionKindLabel(t.actionKind) }}</BmBadge>
              <BmBadge v-if="t.consumedAt" tone="success">Executed</BmBadge>
              <BmBadge v-else-if="t.status === 'APPROVED' && t.requestedByAgent" tone="success">
                Approved · Ready for Agent
              </BmBadge>
              <BmBadge v-else :tone="statusTone(t.status)">{{ t.status }}</BmBadge>
            </span>
          </div>

          <div v-if="t.actionKind === 'inbox_reply' && t.actionPayload" class="bm-task-payload">
            <div class="bm-task-payload__title">Locked Inbox Reply Preview</div>
            <div><strong>Recipient:</strong> {{ t.actionPayload.threadAuthor || t.actionPayload.threadId }}</div>
            <div class="bm-task-payload__quote">{{ t.actionPayload.replyText }}</div>
            <small v-if="t.actionPayloadHash" class="bm-task-hash">
              SHA-256: <code>{{ t.actionPayloadHash.slice(0, 16) }}</code>
            </small>
          </div>
          <div v-else-if="t.actionKind === 'ad_campaign_update' && t.actionPayload" class="bm-task-payload">
            <div class="bm-task-payload__title">Locked Ad Campaign Update Preview</div>
            <div><strong>Campaign:</strong> {{ t.actionPayload.campaignName || t.actionPayload.campaignId }} ({{ t.actionPayload.platform }})</div>
            <div v-if="t.actionPayload.nextStatus"><strong>New status:</strong> {{ t.actionPayload.nextStatus }}</div>
            <div v-if="t.actionPayload.nextDailyBudget !== undefined">
              <strong>New daily budget:</strong> {{ t.actionPayload.nextDailyBudget }}
            </div>
            <small v-if="t.actionPayloadHash" class="bm-task-hash">
              SHA-256: <code>{{ t.actionPayloadHash.slice(0, 16) }}</code>
            </small>
          </div>
          <template v-else>
            <p class="bm-task-copy">{{ t.postText }}</p>
            <small v-if="t.requestedByAgent && t.contentRevision" class="bm-task-hash">
              Revision lock (SHA-256): <code>{{ t.contentRevision.slice(0, 16) }}</code>
            </small>
          </template>
          <p v-if="t.firstComment" class="bm-task-comment">
            <strong>First comment:</strong> {{ t.firstComment }}
          </p>
          <div v-if="t.media && t.media.length > 0" class="bm-task-media">
            <div v-for="(item, idx) in t.media" :key="item.id || `${t.id}-m-${idx}`" class="bm-task-media__item">
              <img
                v-if="item.type === 'IMAGE'"
                :src="item.url"
                :alt="`Attachment ${idx + 1} for task ${t.id}`"
                class="bm-task-media__img"
              />
              <span v-else class="bm-task-media__video">VIDEO · {{ item.url }}</span>
            </div>
          </div>
          <p class="bm-task-sub">
            From: {{ t.requesterEmail }} | Reviewer: {{ t.assigneeEmail }}
          </p>
          <p v-if="t.stale" class="bm-error-text" role="status">
            Outdated review: {{ t.staleReason || 'Post was edited after this review was requested. Submit a new review request before approving.' }}
          </p>
          <p v-if="t.reviewerNote" class="bm-task-note">
            Reviewer note: {{ t.reviewerNote }}
          </p>

          <div v-if="t.status === 'PENDING'" class="bm-task-actions">
            <input
              v-model="notesMap[t.id]"
              type="text"
              class="bm-input"
              placeholder="Optional reviewer note"
              :aria-label="`Reviewer note for task ${t.id}`"
            />
            <div class="bm-task-btns">
              <BmButton
                variant="primary"
                size="sm"
                :disabled="Boolean(t.stale)"
                @click="updateTask(t.id, 'APPROVED')"
              >
                Approve
              </BmButton>
              <BmButton variant="danger" size="sm" @click="updateTask(t.id, 'REJECTED')">
                Reject
              </BmButton>
            </div>
          </div>
          <p v-if="t.consumedAt" class="bm-task-note">
            <strong>Executed at {{ t.consumedAt.replace('T', ' ').slice(0, 19) }} UTC</strong>
            <span v-if="t.executionDetail"> · {{ t.executionDetail }}</span>
          </p>
          <div v-else-if="t.status === 'APPROVED'" class="bm-task-actions">
            <input
              v-model="notesMap[t.id]"
              type="text"
              class="bm-input"
              placeholder="Optional reason for revoking approval"
              :aria-label="`Revocation note for task ${t.id}`"
            />
            <div class="bm-task-btns">
              <BmButton variant="danger" size="sm" @click="updateTask(t.id, 'REJECTED')">
                Revoke approval
              </BmButton>
            </div>
          </div>
          <p v-else class="bm-task-sub">
            Final decision recorded{{ t.decidedBy ? ` by ${t.decidedBy}` : '' }}.
          </p>
        </article>
      </div>
    </div>
  </AppShell>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppShell from '@/components/layout/AppShell.vue';
import BmBadge from '@/components/common/designSystem/atoms/BmBadge.vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import BmStateView from '@/components/common/designSystem/atoms/BmStateView.vue';
import BmTabs from '@/components/common/designSystem/atoms/BmTabs.vue';
import NetworkBadge from '@/components/common/designSystem/atoms/NetworkBadge.vue';
import { useAppStore } from '@/stores/appStore';
import { apiRequest } from '@/services/api';
import { createLatestRequestGuard } from '@/utils/latestRequest';
import type { ReviewTask } from '@/types/api';

const route = useRoute();
const router = useRouter();
const store = useAppStore();

const tabs = [
  { id: 'all', label: 'All Tasks' },
  { id: 'received', label: 'Received for Review' },
  { id: 'sent', label: 'Sent for Approval' }
];

const activeTab = ref(
  route.path.includes('received') ? 'received' : route.path.includes('sent') ? 'sent' : 'all'
);
const loading = ref(true);
const tasks = ref<ReviewTask[]>([]);
const notesMap = ref<Record<string, string>>({});
const actionError = ref('');
const tasksGuard = createLatestRequestGuard();

function actionKindLabel(kind: NonNullable<ReviewTask['actionKind']>): string {
  if (kind === 'publish_post') return 'Publish Live Post';
  if (kind === 'inbox_reply') return 'Send Inbox Reply';
  return 'Update Ad Campaign';
}

function statusTone(st: ReviewTask['status']): 'warning' | 'success' | 'danger' {
  if (st === 'APPROVED') return 'success';
  if (st === 'REJECTED') return 'danger';
  return 'warning';
}

async function loadTasks(): Promise<void> {
  const scopeKey = `${store.activeBlogId}:${activeTab.value}`;
  const ticket = tasksGuard.begin(scopeKey);
  if (ticket.scopeChanged) tasks.value = [];
  loading.value = true;
  actionError.value = '';
  try {
    const res = await apiRequest<{ data: ReviewTask[] }>(
      `/api/v2/tasks?blogId=${store.activeBlogId}&filter=${activeTab.value}`
    );
    if (!ticket.accept()) return;
    tasks.value = res.data;
  } catch (err) {
    if (!ticket.isCurrent()) return;
    actionError.value = err instanceof Error ? err.message : 'Unable to load approval tasks.';
  } finally {
    if (ticket.isCurrent()) loading.value = false;
  }
}

async function updateTask(id: string, status: 'APPROVED' | 'REJECTED'): Promise<void> {
  actionError.value = '';
  try {
    await apiRequest(`/api/v2/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, reviewerNote: notesMap.value[id] || '' })
    });
    await loadTasks();
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : 'Unable to update task status.';
  }
}

watch(activeTab, () => {
  loadTasks();
});
watch(() => store.activeBlogId, loadTasks);
onMounted(loadTasks);
</script>

<style scoped>
.bm-tasks-page {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}

.bm-page-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
}

.bm-page-sub {
  color: var(--bm-text-muted);
}

.bm-link-btn {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 1rem;
  border: 1px solid var(--bm-control-border);
  border-radius: var(--bm-radius-md);
  text-decoration: none;
  font-weight: 700;
}

.bm-tasks-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 1rem;
}

.bm-task-card {
  padding: 1.125rem;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
}

.bm-task-card__top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}

.bm-task-meta {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.8125rem;
  font-weight: 700;
}

.bm-task-networks {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.bm-task-copy {
  font-weight: 500;
  white-space: pre-wrap;
}

.bm-task-comment {
  padding: 0.5rem 0.625rem;
  border-radius: var(--bm-radius-sm);
  background: var(--bm-subtle);
  font-size: 0.8125rem;
}

.bm-task-media {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.bm-task-media__img {
  width: 72px;
  height: 72px;
  object-fit: cover;
  border-radius: var(--bm-radius-sm);
  border: 1px solid var(--bm-control-border);
}

.bm-task-media__video {
  display: inline-flex;
  align-items: center;
  padding: 0.35rem 0.6rem;
  border-radius: var(--bm-radius-sm);
  background: var(--bm-subtle);
  font-size: 0.75rem;
  word-break: break-all;
}

.bm-task-sub {
  font-size: 0.75rem;
  color: var(--bm-text-muted);
}

.bm-task-note {
  padding: 0.5rem 0.625rem;
  border-radius: var(--bm-radius-sm);
  background: var(--bm-subtle);
  font-size: 0.8125rem;
}

.bm-task-actions {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.bm-task-badges {
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.35rem;
}

.bm-task-payload {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  padding: 0.65rem 0.75rem;
  border-radius: var(--bm-radius-sm);
  border: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
  font-size: 0.8125rem;
}

.bm-task-payload__title {
  font-weight: 700;
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--bm-text-muted);
}

.bm-task-payload__quote {
  white-space: pre-wrap;
  padding: 0.45rem 0.55rem;
  border-radius: var(--bm-radius-sm);
  background: var(--bm-surface);
  border: 1px solid var(--bm-divider);
}

.bm-task-hash {
  font-size: 0.72rem;
  color: var(--bm-text-muted);
}

.bm-task-btns {
  display: flex;
  gap: 0.5rem;
}
</style>
