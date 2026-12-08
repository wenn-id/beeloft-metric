<template>
  <AppShell class="bm-shell--editorial">
    <div class="bm-workspace-page bm-planner-page">
      <header class="bm-workspace-head">
        <div>
          <p v-if="store.activeBrand" class="bm-workspace-context">{{ store.activeBrand.name }}</p>
          <h1>Planning, Flows & AI Scheduler</h1>
          <p class="bm-page-sub">
            Schedule posts, automate DM flows, manage reusable templates, and review peak hours.
          </p>
        </div>
        <BmButton variant="primary" @click="openComposer">+ Create post</BmButton>
      </header>

      <BmTabs v-model="activeTab" :tabs="tabs" label="Planner views" />

      <div v-if="pageError" class="bm-inline-alert" role="alert">
        <span>{{ pageError }}</span>
        <button type="button" class="bm-inline-alert__close" aria-label="Dismiss error" @click="pageError = ''">✕</button>
      </div>

      <BmStateView
        v-if="loading"
        kind="loading"
        title="Loading planner workspace"
        description="Fetching calendar queue, AutoLists, Flows, and Posts Library."
      />

      <!-- Calendar View -->
      <template v-else-if="activeTab === 'calendar'">
        <div class="bm-calendar-bar bm-card">
          <div>
            <p class="bm-cal-range tabular-nums" aria-live="polite">{{ calendarRangeLabel }}</p>
            <div class="bm-row-actions">
              <BmButton variant="secondary" size="sm" @click="weekOffset -= 1">Prev week</BmButton>
              <BmButton variant="secondary" size="sm" @click="weekOffset = 0">This week</BmButton>
              <BmButton variant="secondary" size="sm" @click="weekOffset += 1">Next week</BmButton>
            </div>
          </div>
          <div class="bm-row-actions">
            <BmButton variant="secondary" size="sm" @click="runDueQueueNow">
              Run due queue
            </BmButton>
            <BmButton variant="secondary" size="sm" @click="activeTab = 'best-times'">
              Best Time to Post
            </BmButton>
          </div>
        </div>

        <p class="bm-calendar-hint">Scroll across the calendar to see all seven days.</p>
        <div class="bm-calendar-grid" role="region" aria-label="Weekly publishing calendar" tabindex="0">
          <section
            v-for="day in calendarDays"
            :key="day.iso"
            class="bm-card bm-day-col"
            :class="{ 'bm-day-col--today': day.isToday }"
          >
            <header class="bm-day-col__head" :aria-current="day.isToday ? 'date' : undefined">
              <strong>{{ day.label }}</strong>
              <time :datetime="day.iso" :aria-label="day.iso" class="tabular-nums">{{ day.iso.slice(-2) }}</time>
            </header>

            <div class="bm-day-col__list">
              <div v-if="postsForDay(day.iso).length === 0" class="bm-day-empty">
                No posts queued
              </div>
              <article
                v-for="post in postsForDay(day.iso)"
                :key="post.id"
                class="bm-post-slot bm-card"
              >
                <div class="bm-post-slot__top">
                  <time class="tabular-nums">{{ formatPostTime(post.scheduledAt) }}</time>
                  <BmBadge :tone="postTone(post.status)">{{ post.status }}</BmBadge>
                </div>
                <div class="bm-post-slot__nets">
                  <NetworkBadge v-for="n in post.networks" :key="n" :network="n" />
                </div>
                <p class="bm-post-slot__copy">{{ post.text }}</p>
                <p v-if="post.notes && post.status === 'FAILED'" class="bm-error-text">{{ post.notes }}</p>
                <div class="bm-post-slot__actions">
                  <button
                    v-if="post.status === 'SCHEDULED'"
                    type="button"
                    class="bm-slot-link"
                    @click="markPublished(post)"
                  >
                    Publish now
                  </button>
                  <button type="button" class="bm-slot-del" @click="deletePost(post.id)">
                    Move to trash
                  </button>
                </div>
              </article>
            </div>
          </section>
        </div>
      </template>

      <!-- List / History View -->
      <template v-else-if="activeTab === 'list' || activeTab === 'history'">
        <BmStateView
          v-if="filteredPosts.length === 0"
          kind="empty"
          badge-text="Queue empty"
          :title="activeTab === 'history' ? 'No published posts in archive' : 'No scheduled posts queued'"
          description="Use Create post to schedule content or restore deleted items."
          action-label="+ Create post"
          @action="openComposer"
        />

        <div v-else class="bm-card bm-table-scroll">
          <table class="bm-table">
            <thead>
              <tr>
                <th>Scheduled Time</th>
                <th>Target Networks</th>
                <th>Post Copy</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="post in filteredPosts" :key="post.id">
                <td class="tabular-nums">{{ formatPostDateTime(post.scheduledAt) }}</td>
                <td>
                  <div class="bm-net-list">
                    <NetworkBadge v-for="n in post.networks" :key="n" :network="n" />
                  </div>
                </td>
                <td>
                  <div>{{ post.text }}</div>
                  <small v-if="post.notes && post.status === 'FAILED'" class="bm-error-text">{{ post.notes }}</small>
                </td>
                <td><BmBadge :tone="postTone(post.status)">{{ post.status }}</BmBadge></td>
                <td>
                  <div class="bm-row-actions">
                    <BmButton
                      v-if="post.status === 'SCHEDULED'"
                      variant="secondary"
                      size="sm"
                      @click="markPublished(post)"
                    >
                      Mark published
                    </BmButton>
                    <BmButton variant="danger" size="sm" @click="deletePost(post.id)">
                      Move to trash
                    </BmButton>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- AutoLists -->
      <template v-else-if="activeTab === 'autolists'">
        <div class="bm-card bm-autolist-create">
          <h2>Create evergreen AutoList</h2>
          <form class="bm-autolist-form" @submit.prevent="createAutoList">
            <div>
              <label for="al-name" class="bm-label">List name</label>
              <input id="al-name" v-model="autoName" type="text" class="bm-input" placeholder="Product Tips Queue" required />
            </div>
            <div>
              <label for="al-rule" class="bm-label">Schedule cadence</label>
              <input id="al-rule" v-model="autoRule" type="text" class="bm-input" placeholder="Every Wednesday at 10:00" required />
            </div>
            <BmButton type="submit" variant="primary">Add AutoList</BmButton>
          </form>
        </div>

        <BmStateView
          v-if="autolists.length === 0"
          kind="empty"
          badge-text="No AutoLists"
          title="No recurring AutoLists created yet"
          description="Create an evergreen queue above to recycle posts automatically."
        />

        <div v-else class="bm-autolist-grid">
          <article v-for="al in autolists" :key="al.id" class="bm-card bm-al-card">
            <div class="bm-al-card__head">
              <h3>{{ al.name }}</h3>
              <BmBadge :tone="al.active ? 'success' : 'neutral'">
                {{ al.active ? 'Active' : 'Paused' }}
              </BmBadge>
            </div>
            <p class="bm-al-card__rule">{{ al.scheduleRule }}</p>
            <p v-if="al.nextRunAt" class="bm-al-card__meta">
              Next scheduled run:
              <span class="tabular-nums">{{ formatScheduleForDisplay(al.nextRunAt) }}</span>
              <span v-if="al.lastRunAt"> · Last run: {{ formatScheduleForDisplay(al.lastRunAt) }}</span>
            </p>
            <div class="bm-net-list">
              <NetworkBadge v-for="n in al.networks" :key="n" :network="n" />
            </div>
            <ul v-if="al.entries?.length" class="bm-al-entries">
              <li v-for="entry in al.entries" :key="entry.id" class="bm-al-entry">
                <span>{{ entry.text }}</span>
                <button
                  type="button"
                  class="bm-al-entry__del"
                  aria-label="Remove queued post"
                  @click="removeAutoListEntry(al, entry.id)"
                >
                  Remove
                </button>
              </li>
            </ul>
            <form class="bm-al-entry-form" @submit.prevent="addAutoListEntry(al)">
              <input
                v-model="autoEntryDrafts[al.id]"
                type="text"
                class="bm-input"
                placeholder="Add evergreen caption to this queue..."
                required
              />
              <BmButton type="submit" variant="secondary" size="sm">+ Queue</BmButton>
            </form>
            <div class="bm-al-card__foot">
              <span class="tabular-nums">{{ al.postsCount }} queued posts</span>
              <BmButton variant="secondary" size="sm" @click="toggleAutoList(al)">
                {{ al.active ? 'Pause list' : 'Activate list' }}
              </BmButton>
            </div>
          </article>
        </div>
      </template>

      <!-- Flows Automation -->
      <template v-else-if="activeTab === 'flows'">
        <div class="bm-card bm-autolist-create">
          <div class="bm-flow-head">
            <div>
              <h2>Automated Comment-to-DM Flows</h2>
              <p class="bm-page-sub">Automatically reply to comments and deliver links inside DMs.</p>
            </div>
            <BmButton variant="primary" size="sm" @click="flowModalOpen = true">+ New flow</BmButton>
          </div>
        </div>

        <section class="bm-flow-templates">
          <h3>Ready-to-use Flow Templates</h3>
          <div class="bm-autolist-grid">
            <article v-for="ftpl in flowTemplates" :key="ftpl.id" class="bm-card bm-al-card">
              <div class="bm-al-card__head">
                <strong>{{ ftpl.name }}</strong>
                <NetworkBadge :network="ftpl.network" />
              </div>
              <p class="bm-al-card__rule">{{ ftpl.description }}</p>
              <BmButton variant="secondary" size="sm" @click="applyFlowTemplate(ftpl)">
                Use flow template
              </BmButton>
            </article>
          </div>
        </section>

        <BmStateView
          v-if="flows.length === 0"
          kind="empty"
          badge-text="No flows"
          title="No automation flows configured for this brand"
          description="Create a Comment-to-DM flow or apply one of the templates above."
        />

        <div v-else class="bm-autolist-grid">
          <article v-for="fl in flows" :key="fl.id" class="bm-card bm-al-card">
            <div class="bm-al-card__head">
              <span class="bm-flow-title">
                <NetworkBadge :network="fl.network" />
                <strong>{{ fl.name }}</strong>
              </span>
              <BmBadge :tone="fl.status === 'ACTIVE' ? 'success' : 'warning'">{{ fl.status }}</BmBadge>
            </div>
            <p class="bm-al-card__rule">Keywords: {{ fl.keywords.join(', ') }}</p>
            <p class="bm-post-slot__copy">{{ fl.dmText }}</p>
            <div class="bm-al-card__foot">
              <span class="tabular-nums">{{ fl.executionsCount }} runs</span>
              <BmButton variant="secondary" size="sm" @click="toggleFlowStatus(fl)">
                {{ fl.status === 'ACTIVE' ? 'Pause' : 'Activate' }}
              </BmButton>
            </div>
          </article>
        </div>
      </template>

      <!-- Posts Library -->
      <template v-else-if="activeTab === 'library'">
        <div class="bm-card bm-autolist-create">
          <h2>Save Reusable Post Template</h2>
          <form class="bm-autolist-form" @submit.prevent="createLibraryTemplate">
            <div>
              <label for="lib-title" class="bm-label">Template title</label>
              <input id="lib-title" v-model="libTitle" type="text" class="bm-input" placeholder="Product Launch Reminder" required />
            </div>
            <div>
              <label for="lib-copy" class="bm-label">Template caption</label>
              <input id="lib-copy" v-model="libText" type="text" class="bm-input" placeholder="Reusable caption text..." required />
            </div>
            <BmButton type="submit" variant="primary">Save to library</BmButton>
          </form>
        </div>

        <BmStateView
          v-if="libraryPosts.length === 0"
          kind="empty"
          badge-text="Library empty"
          title="No saved templates in Posts Library"
          description="Save repeatable captions above to insert them quickly into the post scheduler."
        />

        <div v-else class="bm-autolist-grid">
          <article v-for="item in libraryPosts" :key="item.id" class="bm-card bm-al-card">
            <h3>{{ item.title }}</h3>
            <p class="bm-al-card__rule">{{ item.text }}</p>
            <div class="bm-al-card__foot">
              <BmButton variant="primary" size="sm" @click="useLibraryItem(item)">
                Use in composer
              </BmButton>
              <BmButton variant="danger" size="sm" @click="deleteLibraryItem(item.id)">
                Remove
              </BmButton>
            </div>
          </article>
        </div>
      </template>

      <!-- Deleted Posts Trash -->
      <template v-else-if="activeTab === 'deleted'">
        <BmStateView
          v-if="deletedPosts.length === 0"
          kind="empty"
          badge-text="Trash empty"
          title="No deleted posts waiting for recovery"
          description="Posts removed from the Calendar or List appear here so you can restore them."
        />

        <div v-else class="bm-card bm-table-scroll">
          <div class="bm-calendar-bar">
            <span class="bm-page-sub tabular-nums">
              Showing {{ deletedTotal === 0 ? 0 : deletedOffset + 1 }}-{{
                Math.min(deletedOffset + deletedPosts.length, deletedTotal)
              }}
              of {{ deletedTotal }} deleted posts
            </span>
            <div class="bm-calendar-bar__actions">
              <BmButton
                variant="secondary"
                size="sm"
                :disabled="deletedOffset === 0"
                @click="loadDeletedPage(Math.max(0, deletedOffset - deletedLimit))"
              >
                Previous
              </BmButton>
              <BmButton
                variant="secondary"
                size="sm"
                :disabled="!deletedHasMore"
                @click="loadDeletedPage(deletedOffset + deletedLimit)"
              >
                Next
              </BmButton>
            </div>
          </div>
          <table class="bm-table">
            <thead>
              <tr>
                <th>Original Schedule</th>
                <th>Networks</th>
                <th>Caption</th>
                <th>Deleted At</th>
                <th>Restore</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="dp in deletedPosts" :key="dp.id">
                <td class="tabular-nums">{{ dp.scheduledAt.replace('T', ' ') }}</td>
                <td>
                  <div class="bm-net-list">
                    <NetworkBadge v-for="n in dp.networks" :key="n" :network="n" />
                  </div>
                </td>
                <td>{{ dp.text }}</td>
                <td class="tabular-nums">{{ dp.deletedAt.slice(0, 10) }}</td>
                <td>
                  <BmButton variant="secondary" size="sm" @click="restorePost(dp.id)">
                    Restore to calendar
                  </BmButton>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- Best Time to Post Heatmap -->
      <template v-else>
        <div class="bm-card bm-heatmap-card">
          <div class="bm-heatmap-head">
            <div>
              <h2>Audience Activity Heatmap (0 to 100 engagement score)</h2>
              <p>Select a channel to view suggested publication windows.</p>
            </div>
            <div>
              <label for="bt-network" class="sr-only">Heatmap channel</label>
              <select id="bt-network" v-model="bestTimesNetwork" class="bm-select" @change="loadBestTimes">
                <option value="instagram">Instagram</option>
                <option value="tiktok">TikTok</option>
                <option value="linkedin">LinkedIn</option>
                <option value="youtube">YouTube</option>
              </select>
            </div>
          </div>

          <div class="bm-table-scroll">
            <table class="bm-heat-table">
              <thead>
                <tr>
                  <th>Day</th>
                  <th v-for="hr in 24" :key="hr" class="tabular-nums">{{ String(hr - 1).padStart(2, '0') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, dIdx) in bestTimesMatrix" :key="dIdx">
                  <th>{{ bestTimesDays[dIdx] }}</th>
                  <td
                    v-for="(score, hIdx) in row"
                    :key="hIdx"
                    class="bm-heat-cell tabular-nums"
                    :class="score >= 70 ? 'bm-heat--high' : score >= 45 ? 'bm-heat--mid' : 'bm-heat--low'"
                    :title="`${bestTimesDays[dIdx]} ${String(hIdx).padStart(2, '0')}:00 - score ${score}`"
                  >
                    {{ score }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>

      <!-- Composer Modal with AI Assistant + 3D Live Preview + Approval Workflow -->
      <BmModal :open="composerOpen" :wide="true" title="Schedule New Post" @close="composerOpen = false">
        <div v-if="remixHint" class="bm-remix-banner" role="status">
          <span>{{ remixHint }}</span>
          <button type="button" class="bm-remix-banner__close" aria-label="Dismiss hint" @click="remixHint = ''">✕</button>
        </div>
        <div class="bm-composer-split">
          <form class="bm-form-stack" @submit.prevent="submitPost">
          <fieldset class="bm-net-fieldset">
            <legend class="bm-label">Select destination channels</legend>
            <div class="bm-net-checkboxes">
              <label v-for="net in composerNetworks" :key="net" :for="`net-${net}`" class="bm-check-pill">
                <input :id="`net-${net}`" v-model="postForm.networks" type="checkbox" :value="net" />
                <NetworkBadge :network="net" />
                <span>{{ net }}</span>
              </label>
            </div>
          </fieldset>

          <div class="bm-ai-box">
            <div class="bm-ai-box__head">
              <strong>AI Natural Language Assistant</strong>
              <BmButton variant="secondary" size="sm" :loading="aiGenerating" @click="generateAiCopy">
                Generate draft
              </BmButton>
            </div>
            <div class="bm-ai-box__controls">
              <div>
                <label for="ai-prompt" class="sr-only">AI prompt</label>
                <input
                  id="ai-prompt"
                  v-model="aiPrompt"
                  type="text"
                  class="bm-input"
                  placeholder="Describe post topic (e.g. Announce Q4 webinar)"
                />
              </div>
              <div>
                <label for="ai-lang" class="sr-only">Language</label>
                <select id="ai-lang" v-model="aiLang" class="bm-select">
                  <option value="en">English</option>
                  <option value="id">Indonesian</option>
                  <option value="es">Spanish</option>
                </select>
              </div>
            </div>
          </div>

          <div>
            <label for="post-dt" class="bm-label">Publish date and time ({{ brandTimeZone }})</label>
            <input id="post-dt" v-model="postForm.scheduledAt" type="datetime-local" class="bm-input" required />
          </div>

          <div>
            <div class="bm-copy-head">
              <label for="post-text" class="bm-label">Post caption</label>
              <span class="bm-char-count tabular-nums">{{ postForm.text.length }} chars</span>
            </div>
            <textarea
              id="post-text"
              v-model="postForm.text"
              class="bm-textarea"
              placeholder="Write your scheduled post copy..."
              required
            ></textarea>
          </div>

          <div>
            <label for="post-media" class="bm-label">Attach image or video (Cloudflare R2 / Edge Media)</label>
            <input
              id="post-media"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm"
              class="bm-input"
              @change="handleMediaFileChange"
            />
            <p v-if="uploadingMedia" class="bm-page-sub">Uploading media asset...</p>
            <div v-if="postForm.media.length > 0" class="bm-net-list">
              <span v-for="(m, mIdx) in postForm.media" :key="m.url" class="bm-check-pill">
                <span>{{ m.type }} attached</span>
                <button type="button" class="bm-slot-del" @click="postForm.media.splice(mIdx, 1)">x</button>
              </span>
            </div>
          </div>

          <div>
            <label for="post-comment" class="bm-label">First comment (optional)</label>
            <input id="post-comment" v-model="postForm.firstComment" type="text" class="bm-input" placeholder="Include link or hashtags" />
          </div>

          <label for="post-review" class="bm-check-pill">
            <input id="post-review" v-model="postForm.requestReview" type="checkbox" />
            <span>Submit approval task to My Tasks reviewer queue</span>
          </label>

          <div v-if="postForm.requestReview">
            <label for="post-reviewer" class="bm-label">Assigned reviewer</label>
            <select
              v-if="availableReviewers.length > 0"
              id="post-reviewer"
              v-model="postForm.assigneeEmail"
              class="bm-select"
              required
            >
              <option v-for="rev in availableReviewers" :key="rev.email" :value="rev.email">
                {{ rev.name }} ({{ rev.email }} · {{ rev.role }})
              </option>
            </select>
            <p class="bm-field-hint">
              Reviewers must be active members of this brand so they can open and approve tasks.
              <router-link to="/user-management">Invite a reviewer in Team &amp; Users</router-link>.
            </p>
          </div>

          <p v-if="composerCapabilityWarnings.length > 0" class="bm-error-text" role="status">
            {{ composerCapabilityWarnings.join(' ') }}
          </p>
          <p v-if="formError" class="bm-error-text" role="alert">{{ formError }}</p>
          <div v-if="dstSuggestion" class="bm-dst-prompt" role="status">
            <span>
              That wall-clock time is skipped by DST in {{ brandTimeZone }}. Next valid time:
              <strong>{{ dstSuggestion.localTime.replace('T', ' ') }}</strong>
            </span>
            <BmButton type="button" variant="secondary" size="sm" :loading="saving" @click="confirmDstShift">
              Schedule at {{ dstSuggestion.localTime.replace('T', ' ') }}
            </BmButton>
          </div>

          <div class="bm-modal-actions">
            <BmButton variant="secondary" @click="composerOpen = false">Cancel</BmButton>
            <BmButton type="submit" variant="primary" :loading="saving">Save to calendar</BmButton>
          </div>
          </form>

          <!-- Live 3D Device Preview -->
          <aside class="bm-composer-preview" aria-label="Live post preview">
            <DeviceStage3D label="Live 3D Post Preview" screen-bg="#fcfaf7">
              <div class="bm-post-preview">
                <div class="bm-post-preview__head">
                  <div class="bm-post-preview__avatar" aria-hidden="true">
                    {{ (store.activeBrand?.name || 'BM').slice(0, 2).toUpperCase() }}
                  </div>
                  <div>
                    <strong>{{ store.activeBrand?.name || 'Workspace Brand' }}</strong>
                    <div class="bm-post-preview__nets">
                      <NetworkBadge v-for="n in postForm.networks" :key="n" :network="n" />
                    </div>
                  </div>
                </div>

                <div v-if="postForm.media.length > 0" class="bm-post-preview__media">
                  <img
                    v-if="postForm.media[0].type === 'IMAGE'"
                    :src="postForm.media[0].url"
                    alt="Attached post media preview"
                    width="240"
                    height="240"
                  />
                  <div v-else class="bm-post-preview__video">Video asset attached</div>
                </div>

                <p class="bm-post-preview__copy">
                  {{ postForm.text || 'Type a caption or generate one with AI to preview how your post reads on mobile.' }}
                </p>

                <p v-if="postForm.firstComment" class="bm-post-preview__comment">
                  <strong>First comment:</strong> {{ postForm.firstComment }}
                </p>

                <div class="bm-post-preview__time tabular-nums">
                  Scheduled: {{ postForm.scheduledAt ? `${postForm.scheduledAt.replace('T', ' ')} (${brandTimeZone})` : 'Select time' }}
                </div>
              </div>
            </DeviceStage3D>
          </aside>
        </div>
      </BmModal>

      <!-- Create Flow Modal -->
      <BmModal :open="flowModalOpen" title="Create Automation Flow" @close="flowModalOpen = false">
        <form class="bm-form-stack" @submit.prevent="submitFlow">
          <div>
            <label for="fl-name" class="bm-label">Flow name</label>
            <input id="fl-name" v-model="flowForm.name" type="text" class="bm-input" placeholder="Comment Guide Delivery" required />
          </div>
          <div class="bm-two-col">
            <div>
              <label for="fl-net" class="bm-label">Network</label>
              <select id="fl-net" v-model="flowForm.network" class="bm-select">
                <option value="instagram">Instagram</option>
                <option value="tiktok">TikTok</option>
                <option value="facebook">Facebook</option>
              </select>
            </div>
            <div>
              <label for="fl-kw" class="bm-label">Trigger keywords (comma-separated)</label>
              <input id="fl-kw" v-model="flowForm.keywordsText" type="text" class="bm-input" placeholder="GUIDE, CHECKLIST" />
            </div>
          </div>
          <div>
            <label for="fl-dm" class="bm-label">Automated DM message</label>
            <textarea id="fl-dm" v-model="flowForm.dmText" class="bm-textarea" placeholder="Here is the requested link..." required></textarea>
          </div>
          <div class="bm-modal-actions">
            <BmButton variant="secondary" @click="flowModalOpen = false">Cancel</BmButton>
            <BmButton type="submit" variant="primary">Create flow</BmButton>
          </div>
        </form>
      </BmModal>
    </div>
  </AppShell>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppShell from '@/components/layout/AppShell.vue';
import BmBadge from '@/components/common/designSystem/atoms/BmBadge.vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import BmModal from '@/components/common/designSystem/atoms/BmModal.vue';
import BmStateView from '@/components/common/designSystem/atoms/BmStateView.vue';
import BmTabs from '@/components/common/designSystem/atoms/BmTabs.vue';
import NetworkBadge from '@/components/common/designSystem/atoms/NetworkBadge.vue';
import DeviceStage3D from '@/components/three/DeviceStage3D.vue';
import { useAppStore } from '@/stores/appStore';
import { ApiError, apiRequest } from '@/services/api';
import {
  formatDateTimeInTimeZone,
  todayDateInTimeZone,
  utcIsoToZonedLocal
} from '@/utils/timezone';
import type {
  AutoList,
  AutomationFlow,
  DeletedPlannerPost,
  FlowTemplate,
  LibraryPostTemplate,
  NetworkKey,
  PlannerPost
} from '@/types/api';
import { createLatestRequestGuard } from '@/utils/latestRequest';

const route = useRoute();
const router = useRouter();
const store = useAppStore();
const plannerRequests = createLatestRequestGuard();
const pageError = ref('');

const tabs = [
  { id: 'calendar', label: 'Calendar' },
  { id: 'list', label: 'List' },
  { id: 'autolists', label: 'AutoLists' },
  { id: 'flows', label: 'Flows' },
  { id: 'library', label: 'Posts Library' },
  { id: 'deleted', label: 'Trash' },
  { id: 'history', label: 'History' },
  { id: 'best-times', label: 'Best Time to Post' }
];

function resolveTabFromPath(path: string): string {
  const seg = path.split('/')[2] || '';
  if (seg === 'list' || seg === 'autolists' || seg === 'flows' || seg === 'library' || seg === 'deleted' || seg === 'history' || seg === 'best-times') {
    return seg;
  }
  return 'calendar';
}

const activeTab = ref(resolveTabFromPath(route.path));
const loading = ref(true);
const saving = ref(false);
const composerOpen = ref(false);
const remixHint = ref('');
const flowModalOpen = ref(false);
const formError = ref('');
const dstSuggestion = ref<{ localTime: string; utcIso: string } | null>(null);

const posts = ref<PlannerPost[]>([]);
const deletedPosts = ref<DeletedPlannerPost[]>([]);
const deletedTotal = ref(0);
const deletedOffset = ref(0);
const deletedLimit = 50;
const deletedHasMore = ref(false);
const pendingReviewDraft = ref<{
  id: string;
  blogId: number;
  submissionId: string;
  text: string;
  networks: NetworkKey[];
  scheduledAt: string;
} | null>(null);
const libraryPosts = ref<LibraryPostTemplate[]>([]);
const autolists = ref<AutoList[]>([]);
const flows = ref<AutomationFlow[]>([]);
const flowTemplates = ref<FlowTemplate[]>([]);

const autoName = ref('');
const autoRule = ref('Every Monday and Thursday at 09:30');
const autoEntryDrafts = ref<Record<string, string>>({});
const libTitle = ref('');
const libText = ref('');

const bestTimesNetwork = ref('instagram');
const bestTimesDays = ref<string[]>([]);
const bestTimesMatrix = ref<number[][]>([]);

const brandTimeZone = computed(() => store.activeBrand?.timezone || 'Asia/Jakarta');

function computeDefaultLocalSchedule(): string {
  return utcIsoToZonedLocal(
    new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
    brandTimeZone.value
  );
}

function formatScheduleForDisplay(iso: string): string {
  return `${utcIsoToZonedLocal(iso, brandTimeZone.value).replace('T', ' ')} (${brandTimeZone.value})`;
}

const composerNetworks: NetworkKey[] = ['instagram', 'tiktok', 'youtube', 'linkedin', 'twitter', 'facebook'];
const availableReviewers = ref<Array<{ email: string; name: string; role: string; isDefault: boolean }>>([]);
const postForm = ref({
  scheduledAt: computeDefaultLocalSchedule(),
  text: '',
  firstComment: '',
  media: [] as Array<{ id?: string; url: string; type: 'IMAGE' | 'VIDEO' }>,
  networks: ['instagram', 'linkedin'] as NetworkKey[],
  requestReview: false,
  assigneeEmail: '',
  customAssigneeEmail: ''
});

const composerCapabilityWarnings = computed(() => {
  const warnings: string[] = [];
  const nets = postForm.value.networks;
  const hasImage = postForm.value.media.some((m) => m.type === 'IMAGE');
  const hasVideo = postForm.value.media.some((m) => m.type === 'VIDEO');
  const hasFirstComment = Boolean(postForm.value.firstComment.trim());
  const textOnlySelected = nets.filter((n) =>
    ['twitter', 'bluesky', 'threads', 'facebook', 'linkedin'].includes(n)
  );
  const unsupportedDirect = nets.filter((n) => ['tiktok', 'youtube'].includes(n));

  if (unsupportedDirect.length > 0) {
    warnings.push(`Direct API publishing is not yet supported for: ${unsupportedDirect.join(', ')}.`);
  }
  if (nets.includes('instagram') && !hasImage) {
    warnings.push('Instagram requires an attached image for Graph API publishing.');
  }
  if (hasVideo) {
    warnings.push('Video direct publishing is not currently supported by connected publishers.');
  }
  if (hasImage && textOnlySelected.length > 0) {
    warnings.push(`Image attachments are not supported on: ${textOnlySelected.join(', ')} (text-only publishers).`);
  }
  if (hasFirstComment && nets.length > 0) {
    warnings.push('First-comment auto-posting is not supported on the selected destinations and will block dispatch.');
  }
  return warnings;
});

const uploadingMedia = ref(false);
const weekOffset = ref(0);

const aiPrompt = ref('');
const aiLang = ref('id');
const aiGenerating = ref(false);

const flowForm = ref({
  name: '',
  network: 'instagram' as 'instagram' | 'tiktok' | 'facebook',
  keywordsText: 'GUIDE, LINK',
  dmText: ''
});

const dayNamesShort = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const calendarDays = computed(() => {
  const today = todayDateInTimeZone(brandTimeZone.value);
  const [y, m, d] = today.split('-').map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  const startOffset = weekOffset.value * 7 - 1;
  return Array.from({ length: 7 }, (_, i) => {
    const dt = new Date(base.getTime() + (startOffset + i) * 86400000);
    const iso = dt.toISOString().slice(0, 10);
    return {
      label: dayNamesShort[dt.getUTCDay()],
      iso,
      isToday: iso === today
    };
  });
});

const calendarRangeLabel = computed(() => {
  const list = calendarDays.value;
  return `${list[0].iso} to ${list[list.length - 1].iso} (${brandTimeZone.value})`;
});

const filteredPosts = computed(() => {
  if (activeTab.value === 'history') {
    return posts.value.filter((p) => p.status === 'PUBLISHED');
  }
  return posts.value;
});

function formatPostTime(scheduledAt: string): string {
  return utcIsoToZonedLocal(scheduledAt, brandTimeZone.value).slice(11, 16);
}

function formatPostDateTime(scheduledAt: string): string {
  return `${formatDateTimeInTimeZone(scheduledAt, brandTimeZone.value)} (${brandTimeZone.value})`;
}

function postsForDay(dayIso: string): PlannerPost[] {
  return posts.value.filter(
    (p) => utcIsoToZonedLocal(p.scheduledAt, brandTimeZone.value).slice(0, 10) === dayIso
  );
}

function postTone(st: PlannerPost['status']): 'accent' | 'success' | 'neutral' | 'danger' {
  if (st === 'PUBLISHED') return 'success';
  if (st === 'SCHEDULED') return 'accent';
  if (st === 'FAILED') return 'danger';
  return 'neutral';
}

async function loadDeletedPage(offset = 0): Promise<void> {
  const res = await apiRequest<{
    data: DeletedPlannerPost[];
    total?: number;
    hasMore?: boolean;
  }>(`/api/v2/planner/deleted?blogId=${store.activeBlogId}&limit=${deletedLimit}&offset=${offset}`);
  deletedPosts.value = res.data;
  deletedOffset.value = offset;
  deletedTotal.value = res.total ?? res.data.length;
  deletedHasMore.value = Boolean(res.hasMore);
}

function resetBrandScopedReviewer(
  reviewers: Array<{ email: string; name: string; role: string; isDefault: boolean }>
): void {
  availableReviewers.value = reviewers;
  postForm.value.customAssigneeEmail = '';
  postForm.value.assigneeEmail =
    reviewers.find((r) => r.isDefault)?.email || reviewers[0]?.email || '';
}

async function loadPlanner(): Promise<void> {
  const blogId = store.activeBlogId;
  const ticket = plannerRequests.begin(String(blogId));
  if (ticket.scopeChanged) {
    posts.value = [];
    deletedPosts.value = [];
    libraryPosts.value = [];
    autolists.value = [];
    flows.value = [];
  }
  loading.value = true;
  pageError.value = '';
  try {
    const [postsRes, delRes, libRes, alRes, flRes, ftRes, revRes] = await Promise.all([
      apiRequest<{ data: PlannerPost[] }>(`/api/v2/planner/posts?blogId=${blogId}`),
      apiRequest<{ data: DeletedPlannerPost[]; total?: number; hasMore?: boolean }>(
        `/api/v2/planner/deleted?blogId=${blogId}&limit=${deletedLimit}&offset=0`
      ),
      apiRequest<{ data: LibraryPostTemplate[] }>(`/api/v2/planner/library?blogId=${blogId}`),
      apiRequest<{ data: AutoList[] }>(`/api/v2/planner/autolists?blogId=${blogId}`),
      apiRequest<{ data: AutomationFlow[] }>(`/api/v2/flows?blogId=${blogId}`),
      apiRequest<{ data: FlowTemplate[] }>('/api/v2/flows/templates'),
      apiRequest<{ data: Array<{ email: string; name: string; role: string; isDefault: boolean }> }>(
        `/api/v2/tasks/reviewers?blogId=${blogId}`
      ).catch(() => ({ data: [] }))
    ]);
    if (!ticket.accept()) return;
    posts.value = postsRes.data;
    deletedPosts.value = delRes.data;
    deletedOffset.value = 0;
    deletedTotal.value = delRes.total ?? delRes.data.length;
    deletedHasMore.value = Boolean(delRes.hasMore);
    libraryPosts.value = libRes.data;
    autolists.value = alRes.data;
    flows.value = flRes.data;
    flowTemplates.value = ftRes.data;
    resetBrandScopedReviewer(revRes.data);
    await loadBestTimes().catch(() => undefined);
  } catch (err) {
    if (ticket.isCurrent()) {
      pageError.value = err instanceof Error ? err.message : 'Unable to load planner workspace.';
    }
  } finally {
    if (ticket.isCurrent()) loading.value = false;
  }
}

async function loadBestTimes(): Promise<void> {
  const res = await apiRequest<{ data: { days: string[]; matrix: number[][] } }>(
    `/api/v2/planner/best-times?network=${bestTimesNetwork.value}`
  );
  bestTimesDays.value = res.data.days;
  bestTimesMatrix.value = res.data.matrix;
}

function openComposer(): void {
  formError.value = '';
  remixHint.value = '';
  dstSuggestion.value = null;
  pendingReviewDraft.value = null;
  postForm.value.scheduledAt = computeDefaultLocalSchedule();
  // Ensure reviewer selection ALWAYS belongs to the active brand roster on open
  const validEmails = new Set(availableReviewers.value.map((r) => r.email));
  if (!validEmails.has(postForm.value.assigneeEmail)) {
    resetBrandScopedReviewer(availableReviewers.value);
  }
  composerOpen.value = true;
}

async function confirmDstShift(): Promise<void> {
  if (!dstSuggestion.value) return;
  await submitPost('shift-forward');
}

async function generateAiCopy(): Promise<void> {
  if (!aiPrompt.value.trim()) {
    formError.value = 'Enter a short prompt for the AI assistant first.';
    return;
  }
  aiGenerating.value = true;
  formError.value = '';
  try {
    const res = await apiRequest<{
      data: { generatedCopy: string; suggestedHashtags: string[]; suggestedTime: string };
    }>('/api/v2/integrations/ai/natural-language-scheduling', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        prompt: aiPrompt.value,
        language: aiLang.value,
        network: postForm.value.networks[0] || 'instagram'
      })
    });
    postForm.value.text = `${res.data.generatedCopy} ${res.data.suggestedHashtags.join(' ')}`;
    postForm.value.scheduledAt = utcIsoToZonedLocal(res.data.suggestedTime, brandTimeZone.value);
  } finally {
    aiGenerating.value = false;
  }
}

async function submitPost(dstGapPolicy?: 'reject' | 'shift-forward' | Event): Promise<void> {
  if (postForm.value.networks.length === 0) {
    formError.value = 'Select at least one destination network.';
    return;
  }
  const rawLocalSchedule = postForm.value.scheduledAt.trim();
  if (!rawLocalSchedule) {
    formError.value = 'Enter a valid schedule date and time.';
    return;
  }
  const policy = dstGapPolicy === 'shift-forward' ? 'shift-forward' : undefined;
  saving.value = true;
  formError.value = '';
  dstSuggestion.value = null;
  try {
    let createdPost: PlannerPost;
    const reusePending =
      postForm.value.requestReview &&
      pendingReviewDraft.value &&
      pendingReviewDraft.value.blogId === store.activeBlogId;

    if (reusePending) {
      // Previous draft save succeeded while task creation failed: reuse/update existing draft
      // instead of creating duplicate drafts on retry.
      const patched = await apiRequest<{ data: PlannerPost }>(
        `/api/v2/planner/posts/${pendingReviewDraft.value!.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            scheduledAt: rawLocalSchedule,
            ...(policy ? { dstGapPolicy: policy } : {}),
            text: postForm.value.text,
            firstComment: postForm.value.firstComment,
            media: postForm.value.media,
            networks: postForm.value.networks,
            status: 'DRAFT'
          })
        }
      );
      createdPost = patched.data;
    } else {
      const created = await apiRequest<{ data: PlannerPost }>('/api/v2/planner/posts', {
        method: 'POST',
        body: JSON.stringify({
          blogId: store.activeBlogId,
          scheduledAt: rawLocalSchedule,
          ...(policy ? { dstGapPolicy: policy } : {}),
          text: postForm.value.text,
          firstComment: postForm.value.firstComment,
          media: postForm.value.media,
          networks: postForm.value.networks,
          status: postForm.value.requestReview ? 'DRAFT' : 'SCHEDULED'
        })
      });
      createdPost = created.data;
      if (postForm.value.requestReview) {
        const submissionId = `revsub-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        pendingReviewDraft.value = {
          id: createdPost.id,
          blogId: store.activeBlogId,
          submissionId,
          text: createdPost.text,
          networks: createdPost.networks,
          scheduledAt: createdPost.scheduledAt
        };
      }
    }

    if (postForm.value.requestReview) {
      const selectedReviewer = postForm.value.assigneeEmail.trim();
      const submissionId =
        pendingReviewDraft.value?.submissionId ||
        `revsub-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      await apiRequest('/api/v2/tasks', {
        method: 'POST',
        body: JSON.stringify({
          blogId: store.activeBlogId,
          postId: createdPost.id,
          submissionId,
          postText: createdPost.text,
          network: createdPost.networks[0],
          networks: createdPost.networks,
          firstComment: createdPost.firstComment || '',
          media: createdPost.media || [],
          scheduledAt: createdPost.scheduledAt,
          ...(selectedReviewer
            ? {
                assigneeEmail: selectedReviewer,
                assigneeSource: 'roster'
              }
            : {})
        })
      });
    }

    pendingReviewDraft.value = null;
    postForm.value.text = '';
    postForm.value.firstComment = '';
    postForm.value.media = [];
    postForm.value.requestReview = false;
    postForm.value.customAssigneeEmail = '';
    dstSuggestion.value = null;
    composerOpen.value = false;
    await loadPlanner();
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.data?.code === 'NONEXISTENT_DST_TIME' &&
      typeof err.data.suggestedLocalTime === 'string'
    ) {
      dstSuggestion.value = {
        localTime: err.data.suggestedLocalTime,
        utcIso: typeof err.data.suggestedUtcIso === 'string' ? err.data.suggestedUtcIso : ''
      };
    }
    formError.value = err instanceof Error ? err.message : 'Unable to save post.';
  } finally {
    saving.value = false;
  }
}

async function markPublished(post: PlannerPost): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/posts/${post.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'PUBLISHED' })
    });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to publish post.';
  }
}

async function runDueQueueNow(): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest('/api/v2/planner/run-scheduler', { method: 'POST' });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to run scheduled queue.';
  }
}

async function handleMediaFileChange(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  uploadingMedia.value = true;
  formError.value = '';
  try {
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read file.'));
      reader.readAsDataURL(file);
    });
    const res = await apiRequest<{ data: { id?: string; url: string; mimeType: string } }>('/api/v2/media/upload', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        filename: file.name,
        mimeType: file.type,
        dataBase64
      })
    });
    postForm.value.media.push({
      ...(res.data.id ? { id: res.data.id } : {}),
      url: res.data.url,
      type: res.data.mimeType.startsWith('video/') ? 'VIDEO' : 'IMAGE'
    });
  } catch (err) {
    formError.value = err instanceof Error ? err.message : 'Media upload failed.';
  } finally {
    uploadingMedia.value = false;
    input.value = '';
  }
}

async function deletePost(id: string): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/posts/${id}`, { method: 'DELETE' });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to delete post.';
  }
}

async function restorePost(id: string): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/deleted/${id}/restore`, { method: 'POST' });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to restore post.';
  }
}

async function createLibraryTemplate(): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest('/api/v2/planner/library', {
      method: 'POST',
      body: JSON.stringify({ blogId: store.activeBlogId, title: libTitle.value, text: libText.value })
    });
    libTitle.value = '';
    libText.value = '';
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to save template.';
  }
}

function useLibraryItem(item: LibraryPostTemplate): void {
  postForm.value.text = item.text;
  postForm.value.networks = [...item.networks];
  openComposer();
}

async function deleteLibraryItem(id: string): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/library/${id}`, { method: 'DELETE' });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to delete template.';
  }
}

async function createAutoList(): Promise<void> {
  if (!autoName.value.trim()) return;
  pageError.value = '';
  try {
    await apiRequest('/api/v2/planner/autolists', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        name: autoName.value,
        scheduleRule: autoRule.value
      })
    });
    autoName.value = '';
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to create AutoList.';
  }
}

async function toggleAutoList(al: AutoList): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/autolists/${al.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: !al.active })
    });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to update AutoList status.';
  }
}

async function addAutoListEntry(al: AutoList): Promise<void> {
  const caption = (autoEntryDrafts.value[al.id] || '').trim();
  if (!caption) return;
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/autolists/${al.id}/entries`, {
      method: 'POST',
      body: JSON.stringify({ text: caption })
    });
    autoEntryDrafts.value[al.id] = '';
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to add AutoList entry.';
  }
}

async function removeAutoListEntry(al: AutoList, entryId: string): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/autolists/${al.id}/entries/${entryId}`, {
      method: 'DELETE'
    });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to remove AutoList entry.';
  }
}

function applyFlowTemplate(ftpl: FlowTemplate): void {
  flowForm.value = {
    name: ftpl.name,
    network: ftpl.network,
    keywordsText: ftpl.keywords.join(', '),
    dmText: ftpl.dmText
  };
  flowModalOpen.value = true;
}

async function submitFlow(): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest('/api/v2/flows', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        name: flowForm.value.name,
        network: flowForm.value.network,
        keywords: flowForm.value.keywordsText.split(',').map((k) => k.trim()).filter(Boolean),
        dmText: flowForm.value.dmText
      })
    });
    flowForm.value.name = '';
    flowForm.value.dmText = '';
    flowModalOpen.value = false;
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to save automation flow.';
  }
}

async function toggleFlowStatus(fl: AutomationFlow): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/flows/${fl.id}/status`, { method: 'PATCH', body: JSON.stringify({}) });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to update flow status.';
  }
}

watch(() => route.path, (p) => {
  activeTab.value = resolveTabFromPath(p);
});

watch(activeTab, (tab) => {
  const target = tab === 'calendar' ? '/planner' : `/planner/${tab}`;
  if (route.path !== target) {
    router.replace({ path: target, query: route.query });
  }
});

watch(
  () => store.activeBlogId,
  () => {
    // Immediately clear previous brand's reviewer selection and pending draft on brand switch
    postForm.value.assigneeEmail = '';
    postForm.value.customAssigneeEmail = '';
    pendingReviewDraft.value = null;
    availableReviewers.value = [];
    loadPlanner();
  }
);
function applyRouteComposePrefill(): void {
  if (String(route.query.compose || '') !== '1') return;
  openComposer();

  const rawNet = String(route.query.network || '').trim() as NetworkKey;
  if (composerNetworks.includes(rawNet)) {
    postForm.value.networks = [rawNet];
  }
  const rawSched = String(route.query.scheduledAt || '').trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(rawSched)) {
    postForm.value.scheduledAt = rawSched;
  }
  const rawPrompt = String(route.query.aiPrompt || '').trim();
  if (rawPrompt) {
    aiPrompt.value = rawPrompt.slice(0, 280);
  }
  const rawNote = String(route.query.sourceNote || '').trim();
  remixHint.value = rawNote
    ? `${rawNote} · Click "Generate draft" to draft a fresh hook or write your own.`
    : 'Pre-filled from your Command Center insight. Click "Generate draft" or write your own.';

  const cleanedQuery = { ...route.query };
  delete cleanedQuery.compose;
  delete cleanedQuery.network;
  delete cleanedQuery.scheduledAt;
  delete cleanedQuery.aiPrompt;
  delete cleanedQuery.sourceNote;
  router.replace({ path: route.path, query: cleanedQuery });
}

watch(
  () => route.query.compose,
  (val) => {
    if (String(val || '') === '1') applyRouteComposePrefill();
  }
);

onMounted(async () => {
  await loadPlanner();
  applyRouteComposePrefill();
});
</script>

<style scoped>
.bm-remix-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.85rem;
  padding: 0.65rem 0.85rem;
  border-radius: var(--radius-inputs);
  background: rgba(59, 130, 246, 0.1);
  border: 1px solid rgba(59, 130, 246, 0.25);
  color: var(--bm-text-primary);
  font-size: 0.82rem;
  font-weight: 500;
}

.bm-remix-banner__close {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  opacity: 0.7;
  padding: 0.15rem 0.35rem;
}

.bm-remix-banner__close:hover {
  opacity: 1;
}

.bm-inline-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.72rem 0.95rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-danger-bg);
  color: var(--bm-danger-text);
  border: 1px solid var(--bm-danger-border);
  font-size: 0.85rem;
  font-weight: 500;
}

.bm-inline-alert__close {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0.15rem 0.35rem;
}
.bm-page-sub {
  color: var(--bm-text-muted);
}

.bm-dst-prompt {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.75rem 0.9rem;
  border-radius: var(--radius-inputs);
  border: 1px solid var(--bm-warning-border, #d97706);
  background: var(--bm-warning-bg, rgba(217, 119, 6, 0.1));
  font-size: 0.875rem;
}

.bm-calendar-bar {
  padding: clamp(14px, 2vw, 24px);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
}

.bm-cal-range {
  margin-bottom: 10px;
  font-family: var(--font-signifier);
  font-size: clamp(1.2rem, 2.2vw, 1.7rem);
  font-weight: 300;
  letter-spacing: -0.025em;
}

.bm-calendar-grid {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(165px, 1fr);
  gap: 10px;
  padding: 1px 1px 8px;
  overflow-x: auto;
  scroll-snap-type: x proximity;
  scrollbar-color: var(--bm-control-border) var(--bm-subtle);
}

.bm-calendar-hint {
  display: none;
  color: var(--bm-text-muted);
  font-size: 13px;
}

.bm-day-col {
  min-width: 0;
  min-height: 280px;
  padding: 12px;
  scroll-snap-align: start;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
}

.bm-day-col--today .bm-day-col__head {
  padding: 7px 9px;
  border: 0;
  border-radius: var(--radius-inputs);
  background: var(--bm-category-bg);
  color: var(--bm-category-text);
}

.bm-day-col__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid var(--bm-divider);
  min-height: 42px;
  font-family: var(--font-data);
  font-size: 11px;
  text-transform: uppercase;
}

.bm-day-col__head time {
  font-family: var(--font-signifier);
  font-size: 24px;
  line-height: 1;
}

.bm-day-empty {
  color: var(--bm-text-muted);
  font-size: 0.8125rem;
  padding: 0.5rem 0;
}

.bm-post-slot {
  padding: 10px;
  background: var(--bm-subtle);
  border: 1px solid var(--bm-divider);
  border-radius: var(--radius-inputs);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bm-post-slot__top {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  justify-content: space-between;
  align-items: center;
  font-size: 0.75rem;
  font-weight: 700;
}

.bm-post-slot__nets,
.bm-net-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}

.bm-post-slot__copy {
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
}

.bm-post-slot__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.5rem;
  margin-top: 0.25rem;
}

.bm-slot-link,
.bm-slot-del {
  border: none;
  background: transparent;
  font-size: 0.75rem;
  font-weight: 500;
  padding: 0.25rem 0;
  min-height: 44px;
}

.bm-slot-link {
  color: var(--bm-accent);
}

.bm-slot-del {
  color: var(--bm-danger-text);
}

.bm-table-scroll {
  overflow-x: auto;
}

.bm-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 680px;
}

.bm-table th,
.bm-table td {
  padding: 0.75rem;
  border-bottom: 1px solid var(--bm-divider);
  text-align: left;
  font-size: 0.875rem;
}

.bm-row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.bm-autolist-create,
.bm-heatmap-card {
  padding: 1.25rem;
}

.bm-autolist-form {
  margin-top: 0.875rem;
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: 0.875rem;
  align-items: end;
}

.bm-autolist-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 290px), 1fr));
  gap: 1rem;
}

.bm-flow-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
}

.bm-flow-templates {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.bm-flow-title {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
}

.bm-al-card {
  padding: 1.125rem;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
}

.bm-al-card__head,
.bm-al-card__foot,
.bm-heatmap-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
}

.bm-al-card__rule {
  color: var(--bm-text-muted);
  font-size: 0.875rem;
}

.bm-heat-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 780px;
  margin-top: 1rem;
}

.bm-heat-table th,
.bm-heat-table td {
  padding: 0.375rem;
  border: 1px solid var(--bm-divider);
  text-align: center;
  font-size: 0.75rem;
}

.bm-heat--high {
  background: var(--bm-category-bg);
  color: var(--bm-category-text);
  font-weight: 500;
}

.bm-heat--mid {
  background: var(--bm-surface);
  color: var(--bm-text);
}

.bm-heat--low {
  background: var(--bm-subtle);
  color: var(--bm-text-muted);
}

.bm-form-stack {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-ai-box {
  padding: 0.875rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-subtle);
  border: 1px solid var(--bm-divider);
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
}

.bm-ai-box__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}

.bm-ai-box__controls {
  display: grid;
  grid-template-columns: 1fr 140px;
  gap: 0.5rem;
}

.bm-net-fieldset {
  min-width: 0;
  border: 1px solid var(--bm-divider);
  border-radius: var(--bm-radius-md);
  padding: 0.75rem;
}

.bm-net-checkboxes {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.bm-check-pill {
  min-height: 44px;
  padding: 0 0.75rem;
  border: 1px solid var(--bm-control-border);
  border-radius: var(--bm-radius-md);
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  font-size: 0.875rem;
  font-weight: 600;
  text-transform: capitalize;
}

.bm-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.75rem;
}

.bm-copy-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.bm-char-count {
  font-size: 0.75rem;
  color: var(--bm-text-muted);
}

.bm-error-text {
  color: var(--bm-danger-text);
  font-weight: 600;
}

.bm-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.625rem;
}

.bm-composer-split {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr);
  gap: 1.5rem;
  align-items: start;
}

@media (max-width: 1280px) {
  .bm-calendar-hint {
    display: block;
    margin-bottom: -10px;
  }
}

.bm-post-preview {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13.5px;
  color: #181615;
}

.bm-post-preview__head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.bm-post-preview__avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: #181615;
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
}

.bm-post-preview__nets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}

.bm-post-preview__media img {
  width: 100%;
  height: auto;
  aspect-ratio: 1 / 1;
  object-fit: cover;
  border-radius: 14px;
  border: 1px solid #e5dfd6;
}

.bm-post-preview__video {
  padding: 24px 12px;
  border-radius: 14px;
  background: #f3eee7;
  text-align: center;
  font-weight: 600;
}

.bm-post-preview__copy {
  white-space: pre-wrap;
  line-height: 1.48;
  color: #181615;
}

.bm-post-preview__comment {
  padding: 8px 10px;
  border-radius: 10px;
  background: #f3eee7;
  font-size: 12.5px;
}

.bm-post-preview__time {
  margin-top: 6px;
  font-size: 11.5px;
  color: #5a5550;
}

.bm-al-card__meta {
  font-size: 0.78rem;
  color: var(--bm-text-muted);
}

.bm-al-entries {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bm-al-entry {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--bm-radius-sm);
  background: var(--bm-subtle);
  font-size: 0.82rem;
}

.bm-al-entry__del {
  border: 0;
  background: transparent;
  color: var(--bm-danger-text);
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}

.bm-al-entry-form {
  display: flex;
  gap: 8px;
  align-items: center;
}

@media (max-width: 820px) {
  .bm-composer-split {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 760px) {
  .bm-calendar-grid {
    grid-auto-columns: minmax(min(235px, 80vw), 1fr);
  }

  .bm-ai-box__head {
    flex-wrap: wrap;
  }

  .bm-autolist-form,
  .bm-two-col,
  .bm-ai-box__controls {
    grid-template-columns: 1fr;
  }
}
</style>
