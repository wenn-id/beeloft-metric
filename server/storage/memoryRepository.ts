import { randomToken } from '../security/crypto.js';
import { zonedLocalToUtcIso } from '../services/timezone.js';
import {
  WorkspaceConflictError,
  type AutoListScheduleIndexRow,
  type BrandIndexRow,
  type BrandMembershipRow,
  type DailyMetricPoint,
  type InvitationRow,
  type MediaAssetRow,
  type NetworkKey,
  type OAuthCredentialRow,
  type OAuthStateRow,
  type PasswordResetRow,
  type PaymentOrderRow,
  type PlatformGlobalMeta,
  type PlatformRepository,
  type PruneSummary,
  type RateLimitResult,
  type RealtimeAggregation,
  type ScheduledPostIndexRow,
  type SessionRow,
  type UserAccountRow,
  type WebEventRow
} from '../types.js';

export interface PlatformSnapshot {
  users: UserAccountRow[];
  sessions: SessionRow[];
  passwordResets: PasswordResetRow[];
  invitations: InvitationRow[];
  brandsIndex: BrandIndexRow[];
  publicSmartlinks: Array<{ slug: string; userId: number; blogId: number; linkId: string; updatedAt: string }>;
  publicStudioReports: Array<{ reportId: string; userId: number; blogId: number; updatedAt: string }>;
  webEvents: WebEventRow[];
  oauthStates: OAuthStateRow[];
  oauthCredentials: OAuthCredentialRow[];
  mediaAssets: MediaAssetRow[];
  paymentOrders: PaymentOrderRow[];
  couponRedemptions?: Array<{ orderId: string; couponCode: string; userId: number; createdAt: string }>;
  billingFulfillmentLocks?: Array<{ orderId: string; claimToken: string; claimedAt: string }>;
  dailyApiCounters?: Record<string, number>;
  scheduledPosts?: Array<ScheduledPostIndexRow & { claimToken: string | null; updatedAt: string }>;
  autolistSchedules?: AutoListScheduleIndexRow[];
  userPlanExpiries?: Array<{ userId: number; expiresAt: string }>;
  processedWebhookEvents?: Array<{ eventKey: string; network: NetworkKey; blogId: number; receivedAt: string }>;
  brandMemberships?: BrandMembershipRow[];
  globalMeta: PlatformGlobalMeta;
}

export function createEmptySnapshot(): PlatformSnapshot {
  return {
    users: [],
    sessions: [],
    passwordResets: [],
    invitations: [],
    brandsIndex: [],
    publicSmartlinks: [],
    publicStudioReports: [],
    webEvents: [],
    oauthStates: [],
    oauthCredentials: [],
    mediaAssets: [],
    paymentOrders: [],
    couponRedemptions: [],
    billingFulfillmentLocks: [],
    dailyApiCounters: {},
    scheduledPosts: [],
    userPlanExpiries: [],
    processedWebhookEvents: [],
    brandMemberships: [],
    globalMeta: {
      coupons: [
        {
          id: 'cpn-launch',
          code: 'LAUNCH20',
          discountPct: 20,
          planTarget: 'STARTER',
          redemptions: 0,
          maxRedemptions: 250,
          active: true
        }
      ],
      invoices: [],
      featureFlags: {
        HIDE_HASHTAG_TRACKER: false,
        ENABLE_AI_TEXT: true,
        ENABLE_STUDIO: true,
        ENABLE_FLOWS: true,
        ENABLE_BACKOFFICE: true
      },
      apiCallsToday: 0,
      apiCallsDate: new Date().toISOString().slice(0, 10)
    }
  };
}

export class MemoryPlatformRepository implements PlatformRepository {
  driver: 'local-file' | 'memory' = 'memory';
  protected data: PlatformSnapshot;
  protected onMutate?: (snapshot: PlatformSnapshot) => Promise<void>;
  private readonly rateLimits = new Map<string, { count: number; resetAtMs: number }>();
  private userIdSeq = 100000;
  private blogIdSeq = 900000;

  constructor(initial?: PlatformSnapshot, onMutate?: (snapshot: PlatformSnapshot) => Promise<void>) {
    this.data = initial ?? createEmptySnapshot();
    this.onMutate = onMutate;
  }

  protected async flush(): Promise<void> {
    if (this.onMutate) {
      await this.onMutate(this.data);
    }
  }

  async ensureReady(): Promise<void> {}

  async countUsers(): Promise<number> {
    await this.ensureReady();
    return this.data.users.length;
  }

  async listUsers() {
    await this.ensureReady();
    return this.data.users.map((u) => ({
      userId: u.userId,
      email: u.email,
      name: u.name,
      plan: u.plan,
      status: u.status,
      role: u.role,
      createdAt: u.createdAt
    }));
  }

  private cloneUser(hit: UserAccountRow): UserAccountRow {
    const copy = JSON.parse(JSON.stringify(hit)) as UserAccountRow;
    copy.version = typeof copy.version === 'number' && Number.isFinite(copy.version) ? copy.version : 0;
    return copy;
  }

  async getUserById(userId: number): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const hit = this.data.users.find((u) => u.userId === userId);
    return hit ? this.cloneUser(hit) : null;
  }

  async getUserByEmail(email: string): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const target = email.trim().toLowerCase();
    const hit = this.data.users.find((u) => u.email.toLowerCase() === target);
    return hit ? this.cloneUser(hit) : null;
  }

  async getUserByApiToken(apiToken: string): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const target = apiToken.trim();
    const hit = this.data.users.find((u) => u.apiToken === target);
    return hit ? this.cloneUser(hit) : null;
  }

  async getUserByVerificationToken(token: string): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const target = token.trim();
    const hit = this.data.users.find((u) => u.verificationToken === target);
    return hit ? this.cloneUser(hit) : null;
  }

  async allocateIds(): Promise<{ userId: number; blogId: number }> {
    await this.ensureReady();
    const maxU = this.data.users.reduce((acc, u) => Math.max(acc, u.userId), this.userIdSeq);
    const maxB = this.data.brandsIndex.reduce((acc, b) => Math.max(acc, b.blogId), this.blogIdSeq);
    this.userIdSeq = maxU + 1;
    this.blogIdSeq = maxB + 1;
    return { userId: this.userIdSeq, blogId: this.blogIdSeq };
  }

  async allocateBlogId(): Promise<number> {
    await this.ensureReady();
    const maxB = this.data.brandsIndex.reduce((acc, b) => Math.max(acc, b.blogId), this.blogIdSeq);
    this.blogIdSeq = maxB + 1;
    return this.blogIdSeq;
  }

  async saveUser(user: UserAccountRow): Promise<void> {
    await this.ensureReady();
    const pos = this.data.users.findIndex((u) => u.userId === user.userId);
    const expectedVersion =
      typeof user.version === 'number' && Number.isFinite(user.version) ? user.version : 0;
    if (pos >= 0) {
      const currentVersion =
        typeof this.data.users[pos].version === 'number' && Number.isFinite(this.data.users[pos].version)
          ? this.data.users[pos].version!
          : 0;
      if (expectedVersion !== currentVersion) {
        throw new WorkspaceConflictError(user.userId);
      }
    } else if (expectedVersion !== 0) {
      throw new WorkspaceConflictError(user.userId);
    }

    const nextVersion = expectedVersion + 1;
    const now = new Date().toISOString();
    const copy: UserAccountRow = JSON.parse(JSON.stringify(user));
    copy.email = copy.email.trim().toLowerCase();
    copy.updatedAt = now;
    copy.version = nextVersion;
    copy.workspace.user.email = copy.email;
    copy.workspace.user.name = copy.name;
    copy.workspace.user.plan = copy.plan;
    copy.workspace.user.status = copy.status;
    copy.workspace.user.apiToken = copy.apiToken;
    copy.workspace.user.totpEnabled = copy.totpEnabled;
    copy.workspace.user.emailVerified = copy.emailVerified;
    copy.workspace.user.role = copy.role;

    for (const brand of copy.workspace.brands) {
      if (!brand.trackingKey) {
        brand.trackingKey = randomToken('bm_trk', 12);
      }
      const existingIdx = this.data.brandsIndex.findIndex((b) => b.blogId === brand.blogId);
      const idxRow: BrandIndexRow = {
        blogId: brand.blogId,
        userId: copy.userId,
        trackingKey: brand.trackingKey,
        domain: brand.websiteDomain || null,
        updatedAt: now
      };
      if (existingIdx >= 0) this.data.brandsIndex[existingIdx] = idxRow;
      else this.data.brandsIndex.push(idxRow);
    }

    this.data.publicSmartlinks = this.data.publicSmartlinks.filter((s) => s.userId !== copy.userId);
    for (const link of copy.workspace.smartLinks) {
      const normalizedSlug = link.slug.trim().toLowerCase();
      const takenByOther = this.data.publicSmartlinks.some(
        (s) => s.slug === normalizedSlug && s.userId !== copy.userId
      );
      if (takenByOther) continue;
      this.data.publicSmartlinks.push({
        slug: normalizedSlug,
        userId: copy.userId,
        blogId: link.blogId,
        linkId: link.id,
        updatedAt: now
      });
    }

    this.data.publicStudioReports = this.data.publicStudioReports.filter((r) => r.userId !== copy.userId);
    for (const rep of copy.workspace.studioReports) {
      if (rep.publicEnabled) {
        const takenByOther = this.data.publicStudioReports.some(
          (r) => r.reportId === rep.id && r.userId !== copy.userId
        );
        if (takenByOther) continue;
        this.data.publicStudioReports.push({
          reportId: rep.id,
          userId: copy.userId,
          blogId: rep.blogId,
          updatedAt: now
        });
      }
    }

    // Sync autolistSchedules index
    if (!this.data.autolistSchedules) this.data.autolistSchedules = [];
    this.data.autolistSchedules = this.data.autolistSchedules.filter(
      (a) => a.userId !== copy.userId
    );
    for (const al of copy.workspace.autolists) {
      const entryCount = al.entries?.length ?? 0;
      if (!al.active || entryCount === 0 || !al.nextRunAt) continue;
      this.data.autolistSchedules.push({
        autolistId: al.id,
        userId: copy.userId,
        blogId: al.blogId,
        nextRunAt: al.nextRunAt
      });
    }

    if (pos >= 0) this.data.users[pos] = copy;
    else this.data.users.push(copy);

    // Sync scheduledPosts index (preserve active PUBLISHING claims)
    if (!this.data.scheduledPosts) this.data.scheduledPosts = [];
    const publishingIds = new Set(
      this.data.scheduledPosts
        .filter((sp) => sp.userId === copy.userId && sp.status === 'PUBLISHING')
        .map((sp) => sp.postId)
    );
    this.data.scheduledPosts = this.data.scheduledPosts.filter(
      (sp) => !(sp.userId === copy.userId && sp.status !== 'PUBLISHING')
    );
    const brandTz = new Map<number, string>();
    for (const b of copy.workspace.brands) brandTz.set(b.blogId, b.timezone || 'UTC');
    for (const post of copy.workspace.plannerPosts) {
      if (post.status !== 'SCHEDULED' || publishingIds.has(post.id)) continue;
      const normalizedIso =
        zonedLocalToUtcIso(post.scheduledAt, brandTz.get(post.blogId) || 'UTC') ||
        post.scheduledAt;
      this.data.scheduledPosts.push({
        postId: post.id,
        userId: copy.userId,
        blogId: post.blogId,
        scheduledAt: normalizedIso,
        status: 'SCHEDULED',
        claimedAt: null,
        claimToken: null,
        updatedAt: now
      });
    }

    // Sync userPlanExpiries index
    if (!this.data.userPlanExpiries) this.data.userPlanExpiries = [];
    this.data.userPlanExpiries = this.data.userPlanExpiries.filter((e) => e.userId !== copy.userId);
    if (copy.role !== 'ADMIN' && copy.plan !== 'FREE' && copy.status === 'ACTIVE') {
      const expiresAt =
        copy.workspace.user.trialActive && copy.workspace.user.trialEndsAt
          ? copy.workspace.user.trialEndsAt
          : copy.workspace.user.validUntil || '2099-12-31T23:59:59.000Z';
      this.data.userPlanExpiries.push({ userId: copy.userId, expiresAt });
    }

    user.version = nextVersion;
    user.updatedAt = now;
    await this.flush();
  }

  async createSession(session: SessionRow): Promise<void> {
    await this.ensureReady();
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== session.tokenHash);
    this.data.sessions.push({ ...session });
    await this.flush();
  }

  async getSession(tokenHash: string): Promise<SessionRow | null> {
    await this.ensureReady();
    const hit = this.data.sessions.find((s) => s.tokenHash === tokenHash);
    if (!hit) return null;
    if (hit.expiresAt <= new Date().toISOString()) {
      await this.deleteSession(tokenHash);
      return null;
    }
    return { ...hit };
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.ensureReady();
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== tokenHash);
    await this.flush();
  }

  async deleteUserSessions(userId: number): Promise<void> {
    await this.ensureReady();
    this.data.sessions = this.data.sessions.filter((s) => s.userId !== userId);
    await this.flush();
  }

  async createPasswordReset(reset: PasswordResetRow): Promise<void> {
    await this.ensureReady();
    this.data.passwordResets = this.data.passwordResets.filter((r) => r.tokenHash !== reset.tokenHash);
    this.data.passwordResets.push({ ...reset });
    await this.flush();
  }

  async getPasswordReset(tokenHash: string): Promise<PasswordResetRow | null> {
    await this.ensureReady();
    const hit = this.data.passwordResets.find((r) => r.tokenHash === tokenHash);
    return hit ? { ...hit } : null;
  }

  async markPasswordResetUsed(tokenHash: string): Promise<void> {
    await this.ensureReady();
    const hit = this.data.passwordResets.find((r) => r.tokenHash === tokenHash);
    if (hit) {
      hit.used = true;
      await this.flush();
    }
  }

  async createInvitation(inv: InvitationRow): Promise<void> {
    await this.ensureReady();
    this.data.invitations = this.data.invitations.filter((i) => i.token !== inv.token);
    this.data.invitations.push({ ...inv, email: inv.email.toLowerCase() });
    await this.flush();
  }

  async getInvitation(token: string): Promise<InvitationRow | null> {
    await this.ensureReady();
    const hit = this.data.invitations.find((i) => i.token === token);
    return hit ? { ...hit, assignedBrands: [...hit.assignedBrands] } : null;
  }

  async markInvitationAccepted(token: string): Promise<void> {
    await this.ensureReady();
    const hit = this.data.invitations.find((i) => i.token === token);
    if (hit) {
      hit.status = 'ACCEPTED';
      await this.flush();
    }
  }

  async getBrandOwner(blogId: number): Promise<BrandIndexRow | null> {
    await this.ensureReady();
    const hit = this.data.brandsIndex.find((b) => b.blogId === blogId);
    return hit ? { ...hit } : null;
  }

  async getBrandByTrackingKey(trackingKey: string): Promise<BrandIndexRow | null> {
    await this.ensureReady();
    const hit = this.data.brandsIndex.find((b) => b.trackingKey === trackingKey);
    return hit ? { ...hit } : null;
  }

  async getPublicSmartLinkOwner(slug: string) {
    await this.ensureReady();
    const target = slug.toLowerCase();
    const hit = this.data.publicSmartlinks.find((s) => s.slug === target);
    return hit ? { userId: hit.userId, blogId: hit.blogId, linkId: hit.linkId } : null;
  }

  async getPublicStudioReportOwner(reportId: string) {
    await this.ensureReady();
    const hit = this.data.publicStudioReports.find((r) => r.reportId === reportId);
    return hit ? { userId: hit.userId, blogId: hit.blogId } : null;
  }

  async insertWebEvent(ev: WebEventRow): Promise<void> {
    await this.ensureReady();
    this.data.webEvents.unshift({ ...ev });
    if (this.data.webEvents.length > 20000) {
      this.data.webEvents = this.data.webEvents.slice(0, 20000);
    }
    await this.flush();
  }

  async hasBrandWebEvents(blogId: number): Promise<boolean> {
    await this.ensureReady();
    return this.data.webEvents.some((e) => e.blogId === blogId);
  }

  async listWebEventsSince(blogId: number, sinceIso: string, limit = 500): Promise<WebEventRow[]> {
    await this.ensureReady();
    return this.data.webEvents
      .filter((e) => e.blogId === blogId && e.createdAt >= sinceIso)
      .slice(0, limit);
  }

  async aggregateRealtimeWebEvents(
    blogId: number,
    since30mIso: string,
    since5mIso: string
  ): Promise<RealtimeAggregation> {
    await this.ensureReady();
    const activeSet5m = new Set<string>();
    const pageVisitors = new Map<string, Set<string>>();
    const referrerVisitors = new Map<string, Set<string>>();
    const countryVisitors = new Map<string, { country: string; code: string; set: Set<string> }>();
    let pageViewsLast30m = 0;

    for (const ev of this.data.webEvents) {
      if (ev.blogId !== blogId || ev.createdAt < since30mIso) continue;
      if (ev.createdAt >= since5mIso) {
        activeSet5m.add(ev.visitorId);
      }
      if (ev.eventType === 'pageview' || ev.eventType === 'session' || ev.eventType === 'smartlink_click') {
        pageViewsLast30m += 1;
      }

      const p = ev.path || '/';
      if (!pageVisitors.has(p)) pageVisitors.set(p, new Set());
      pageVisitors.get(p)!.add(ev.visitorId);

      let refLabel = 'Direct / None';
      const utm = ev.utmSource?.trim() || '';
      if (utm && utm.toLowerCase() !== 'direct') {
        refLabel = utm;
      } else if (ev.referrer?.trim()) {
        try {
          refLabel = (new URL(ev.referrer).hostname || ev.referrer).toLowerCase();
        } catch {
          const clean = ev.referrer.trim();
          const noScheme = clean.includes('://') ? clean.slice(clean.indexOf('://') + 3) : clean;
          const hostAndPort = noScheme.split('/')[0] || clean;
          refLabel = (hostAndPort.split(':')[0] || hostAndPort).toLowerCase();
        }
      }
      if (!referrerVisitors.has(refLabel)) referrerVisitors.set(refLabel, new Set());
      referrerVisitors.get(refLabel)!.add(ev.visitorId);

      const cCode = ev.countryCode || 'UN';
      const cName = ev.countryName || 'Unknown';
      if (!countryVisitors.has(cCode)) {
        countryVisitors.set(cCode, { country: cName, code: cCode, set: new Set() });
      }
      countryVisitors.get(cCode)!.set.add(ev.visitorId);
    }

    const topActivePages = Array.from(pageVisitors.entries())
      .map(([path, set]) => ({ path, visitors: set.size }))
      .sort((a, b) => b.visitors - a.visitors || a.path.localeCompare(b.path))
      .slice(0, 8);

    const topReferrers = Array.from(referrerVisitors.entries())
      .map(([source, set]) => ({ source, visitors: set.size }))
      .sort((a, b) => b.visitors - a.visitors || a.source.localeCompare(b.source))
      .slice(0, 8);

    const countries = Array.from(countryVisitors.values())
      .map((c) => ({ country: c.country, code: c.code, visitors: c.set.size }))
      .sort((a, b) => b.visitors - a.visitors || a.code.localeCompare(b.code))
      .slice(0, 8);

    return {
      activeVisitors: activeSet5m.size,
      pageViewsLast30m,
      topActivePages,
      topReferrers,
      countries
    };
  }

  async aggregateWebDailyMetrics(
    blogId: number,
    sinceIso: string,
    untilIso: string
  ): Promise<DailyMetricPoint[]> {
    await this.ensureReady();
    const dayVisitors = new Map<string, Set<string>>();
    const dayHits = new Map<string, { impressions: number; clicks: number; interactions: number }>();

    for (const ev of this.data.webEvents) {
      if (ev.blogId !== blogId || ev.createdAt < sinceIso || ev.createdAt > untilIso) continue;
      const d = ev.createdAt.slice(0, 10);
      if (!dayVisitors.has(d)) dayVisitors.set(d, new Set());
      dayVisitors.get(d)!.add(ev.visitorId);
      const cur = dayHits.get(d) ?? { impressions: 0, clicks: 0, interactions: 0 };
      if (ev.eventType === 'pageview' || ev.eventType === 'session') {
        cur.impressions += 1;
      }
      if (ev.eventType === 'smartlink_click' || ev.eventName.toLowerCase().includes('click')) {
        cur.clicks += 1;
        cur.interactions += 1;
      } else if (ev.eventType === 'event') {
        cur.interactions += 1;
      }
      dayHits.set(d, cur);
    }

    return Array.from(dayHits.entries())
      .map(([date, stats]) => {
        const visitors = dayVisitors.get(date)?.size ?? 0;
        return {
          date,
          impressions: stats.impressions,
          reach: visitors,
          followers: visitors,
          interactions: stats.interactions,
          clicks: stats.clicks
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  async listRecentBrandEvents(blogIds: number[], limit = 15): Promise<WebEventRow[]> {
    await this.ensureReady();
    if (blogIds.length === 0) return [];
    const allowed = new Set(blogIds);
    return this.data.webEvents.filter((e) => allowed.has(e.blogId)).slice(0, limit);
  }

  async countUniqueVisitorsSince(blogId: number, sinceIso: string): Promise<number> {
    await this.ensureReady();
    const visitors = new Set<string>();
    for (const ev of this.data.webEvents) {
      if (ev.blogId === blogId && ev.createdAt >= sinceIso) {
        visitors.add(ev.visitorId);
      }
    }
    return visitors.size;
  }

  async listVisitorEvents(blogIds: number[], visitorId: string, limit = 50): Promise<WebEventRow[]> {
    await this.ensureReady();
    if (blogIds.length === 0) return [];
    const allowed = new Set(blogIds);
    return this.data.webEvents
      .filter((e) => allowed.has(e.blogId) && e.visitorId === visitorId)
      .slice(0, limit);
  }

  async saveOAuthState(row: OAuthStateRow): Promise<void> {
    await this.ensureReady();
    this.data.oauthStates = this.data.oauthStates.filter((s) => s.state !== row.state);
    this.data.oauthStates.push({ ...row });
    await this.flush();
  }

  async consumeOAuthState(state: string): Promise<OAuthStateRow | null> {
    await this.ensureReady();
    const cutoffIso = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const idx = this.data.oauthStates.findIndex((s) => s.state === state);
    if (idx === -1) return null;
    const [hit] = this.data.oauthStates.splice(idx, 1);
    await this.flush();
    if (hit.createdAt <= cutoffIso) return null;
    return hit;
  }

  async saveOAuthCredential(row: OAuthCredentialRow): Promise<void> {
    await this.ensureReady();
    this.data.oauthCredentials = this.data.oauthCredentials.filter(
      (c) => !(c.blogId === row.blogId && c.network === row.network)
    );
    this.data.oauthCredentials.push({ ...row });
    await this.flush();
  }

  async getOAuthCredential(blogId: number, network: NetworkKey): Promise<OAuthCredentialRow | null> {
    await this.ensureReady();
    const hit = this.data.oauthCredentials.find((c) => c.blogId === blogId && c.network === network);
    return hit ? { ...hit } : null;
  }

  async listOAuthCredentialsByBlog(blogId: number): Promise<OAuthCredentialRow[]> {
    await this.ensureReady();
    return this.data.oauthCredentials
      .filter((c) => c.blogId === blogId)
      .map((c) => ({ ...c }));
  }

  async deleteOAuthCredential(blogId: number, network: NetworkKey): Promise<void> {
    await this.ensureReady();
    this.data.oauthCredentials = this.data.oauthCredentials.filter(
      (c) => !(c.blogId === blogId && c.network === network)
    );
    await this.flush();
  }

  async findOAuthCredentialByAccountId(
    network: NetworkKey,
    accountId: string
  ): Promise<OAuthCredentialRow | null> {
    await this.ensureReady();
    const cleanId = accountId.trim();
    if (!cleanId) return null;
    const hit = this.data.oauthCredentials.find(
      (c) => c.network === network && c.accountId === cleanId
    );
    return hit ? { ...hit } : null;
  }

  async listDueScheduledPosts(
    nowIso: string,
    options?: { onlyUserId?: number; staleSeconds?: number; limit?: number }
  ): Promise<ScheduledPostIndexRow[]> {
    await this.ensureReady();
    const staleSeconds = options?.staleSeconds ?? 120;
    const staleIso = new Date(Date.parse(nowIso) - staleSeconds * 1000).toISOString();
    const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
    return (this.data.scheduledPosts ?? [])
      .filter((row) => {
        if (typeof options?.onlyUserId === 'number' && row.userId !== options.onlyUserId) {
          return false;
        }
        if (row.scheduledAt > nowIso) return false;
        return (
          row.status === 'SCHEDULED' ||
          (row.status === 'PUBLISHING' && Boolean(row.claimedAt) && row.claimedAt! <= staleIso)
        );
      })
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
      .slice(0, limit)
      .map(({ claimToken: _ignored, updatedAt: _u, ...rest }) => ({ ...rest }));
  }

  async claimScheduledPost(postId: string, staleSeconds = 120): Promise<string | null> {
    await this.ensureReady();
    if (!this.data.scheduledPosts) this.data.scheduledPosts = [];
    const row = this.data.scheduledPosts.find((p) => p.postId === postId);
    if (!row) return null;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();
    const claimable =
      row.status === 'SCHEDULED' ||
      (row.status === 'PUBLISHING' && Boolean(row.claimedAt) && row.claimedAt! <= staleIso);
    if (!claimable) return null;
    const claimToken = randomToken('pub', 10);
    row.status = 'PUBLISHING';
    row.claimedAt = nowIso;
    row.claimToken = claimToken;
    row.updatedAt = nowIso;
    await this.flush();
    return claimToken;
  }

  async finalizeScheduledPost(
    postId: string,
    claimToken: string,
    finalStatus: 'PUBLISHED' | 'FAILED'
  ): Promise<void> {
    await this.ensureReady();
    const row = (this.data.scheduledPosts ?? []).find(
      (p) => p.postId === postId && p.claimToken === claimToken
    );
    if (!row) return;
    row.status = finalStatus;
    row.claimToken = null;
    row.updatedAt = new Date().toISOString();
    await this.flush();
  }

  async listDueAutoLists(
    nowIso: string,
    options?: { onlyUserId?: number; limit?: number }
  ): Promise<AutoListScheduleIndexRow[]> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
    return (this.data.autolistSchedules ?? [])
      .filter((row) => {
        if (typeof options?.onlyUserId === 'number' && row.userId !== options.onlyUserId) {
          return false;
        }
        return row.nextRunAt <= nowIso;
      })
      .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async listExpiredPlanUserIds(nowIso: string, onlyUserId?: number): Promise<number[]> {
    await this.ensureReady();
    return (this.data.userPlanExpiries ?? [])
      .filter((e) => {
        if (typeof onlyUserId === 'number' && e.userId !== onlyUserId) return false;
        return e.expiresAt <= nowIso;
      })
      .slice(0, 100)
      .map((e) => e.userId);
  }

  async claimWebhookEvent(eventKey: string, network: NetworkKey, blogId: number): Promise<boolean> {
    await this.ensureReady();
    if (!this.data.processedWebhookEvents) this.data.processedWebhookEvents = [];
    if (this.data.processedWebhookEvents.some((e) => e.eventKey === eventKey)) {
      return false;
    }
    this.data.processedWebhookEvents.push({
      eventKey,
      network,
      blogId,
      receivedAt: new Date().toISOString()
    });
    await this.flush();
    return true;
  }

  async grantBrandMemberships(rows: BrandMembershipRow[]): Promise<void> {
    await this.ensureReady();
    if (!this.data.brandMemberships) this.data.brandMemberships = [];
    for (const row of rows) {
      const idx = this.data.brandMemberships.findIndex(
        (m) => m.userId === row.userId && m.blogId === row.blogId
      );
      if (idx >= 0) this.data.brandMemberships[idx] = { ...row };
      else this.data.brandMemberships.push({ ...row });
    }
    await this.flush();
  }

  async listBrandMembershipsForUser(userId: number): Promise<BrandMembershipRow[]> {
    await this.ensureReady();
    return (this.data.brandMemberships ?? [])
      .filter((m) => m.userId === userId)
      .map((m) => ({ ...m }));
  }

  async getBrandMembership(userId: number, blogId: number): Promise<BrandMembershipRow | null> {
    await this.ensureReady();
    const hit = (this.data.brandMemberships ?? []).find(
      (m) => m.userId === userId && m.blogId === blogId
    );
    return hit ? { ...hit } : null;
  }

  async revokeBrandMembershipsByOwnerAndUser(ownerUserId: number, userId: number): Promise<void> {
    await this.ensureReady();
    if (!this.data.brandMemberships) return;
    this.data.brandMemberships = this.data.brandMemberships.filter(
      (m) => !(m.ownerUserId === ownerUserId && m.userId === userId)
    );
    await this.flush();
  }

  async saveMediaAsset(row: MediaAssetRow): Promise<void> {
    await this.ensureReady();
    this.data.mediaAssets = this.data.mediaAssets.filter((m) => m.id !== row.id);
    this.data.mediaAssets.unshift({ ...row });
    await this.flush();
  }

  async getMediaAsset(id: string): Promise<MediaAssetRow | null> {
    await this.ensureReady();
    const hit = this.data.mediaAssets.find((m) => m.id === id);
    return hit ? { ...hit } : null;
  }

  async listMediaAssets(blogId: number) {
    await this.ensureReady();
    return this.data.mediaAssets
      .filter((m) => m.blogId === blogId)
      .slice(0, 100)
      .map(({ dataBase64: _ignored, ...rest }) => rest);
  }

  async savePaymentOrder(row: PaymentOrderRow): Promise<void> {
    await this.ensureReady();
    const idx = this.data.paymentOrders.findIndex((p) => p.orderId === row.orderId);
    if (idx >= 0) this.data.paymentOrders[idx] = { ...row };
    else this.data.paymentOrders.unshift({ ...row });
    await this.flush();
  }

  async getPaymentOrder(orderId: string): Promise<PaymentOrderRow | null> {
    await this.ensureReady();
    const hit = this.data.paymentOrders.find((p) => p.orderId === orderId);
    return hit ? { ...hit } : null;
  }

  async listUserPaymentOrders(userId: number): Promise<PaymentOrderRow[]> {
    await this.ensureReady();
    return this.data.paymentOrders.filter((p) => p.userId === userId).slice(0, 50);
  }

  async claimPaymentOrderFulfillment(
    orderId: string,
    staleSeconds = 60
  ): Promise<'claimed' | 'already_paid' | 'in_progress' | 'not_found'> {
    await this.ensureReady();
    const order = this.data.paymentOrders.find((p) => p.orderId === orderId);
    if (!order) return 'not_found';
    if (order.status === 'PAID') return 'already_paid';

    if (!this.data.billingFulfillmentLocks) this.data.billingFulfillmentLocks = [];
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();
    this.data.billingFulfillmentLocks = this.data.billingFulfillmentLocks.filter(
      (l) => !(l.orderId === orderId && l.claimedAt <= staleIso)
    );

    if (this.data.billingFulfillmentLocks.some((l) => l.orderId === orderId)) {
      return 'in_progress';
    }
    this.data.billingFulfillmentLocks.push({
      orderId,
      claimToken: randomToken('clm', 10),
      claimedAt: nowIso
    });
    await this.flush();
    return 'claimed';
  }

  async completePaymentOrderFulfillment(orderId: string, paidAt: string): Promise<void> {
    await this.ensureReady();
    const order = this.data.paymentOrders.find((p) => p.orderId === orderId);
    if (order) {
      order.status = 'PAID';
      order.paidAt = paidAt;
    }
    if (this.data.billingFulfillmentLocks) {
      this.data.billingFulfillmentLocks = this.data.billingFulfillmentLocks.filter(
        (l) => l.orderId !== orderId
      );
    }
    await this.flush();
  }

  async releasePaymentOrderFulfillment(orderId: string): Promise<void> {
    await this.ensureReady();
    if (this.data.billingFulfillmentLocks) {
      this.data.billingFulfillmentLocks = this.data.billingFulfillmentLocks.filter(
        (l) => l.orderId !== orderId
      );
      await this.flush();
    }
  }

  async reserveCouponRedemption(params: {
    code: string;
    orderId: string;
    userId: number;
    maxRedemptions: number;
  }): Promise<{ reserved: boolean; count: number }> {
    await this.ensureReady();
    if (!this.data.couponRedemptions) this.data.couponRedemptions = [];
    const normalized = params.code.trim().toUpperCase();
    const existingForOrder = this.data.couponRedemptions.find((r) => r.orderId === params.orderId);
    const currentCount = this.data.couponRedemptions.filter((r) => r.couponCode === normalized).length;
    if (existingForOrder) {
      return { reserved: true, count: currentCount };
    }
    if (currentCount >= params.maxRedemptions) {
      return { reserved: false, count: currentCount };
    }
    this.data.couponRedemptions.push({
      orderId: params.orderId,
      couponCode: normalized,
      userId: params.userId,
      createdAt: new Date().toISOString()
    });
    await this.flush();
    return { reserved: true, count: currentCount + 1 };
  }

  async releaseCouponRedemption(orderId: string): Promise<void> {
    await this.ensureReady();
    if (this.data.couponRedemptions) {
      this.data.couponRedemptions = this.data.couponRedemptions.filter((r) => r.orderId !== orderId);
      await this.flush();
    }
  }

  async countCouponRedemptions(code: string): Promise<number> {
    await this.ensureReady();
    const normalized = code.trim().toUpperCase();
    return (this.data.couponRedemptions ?? []).filter((r) => r.couponCode === normalized).length;
  }

  async getGlobalMeta(): Promise<PlatformGlobalMeta> {
    await this.ensureReady();
    const copy = JSON.parse(JSON.stringify(this.data.globalMeta)) as PlatformGlobalMeta;
    const today = new Date().toISOString().slice(0, 10);
    const counter = this.data.dailyApiCounters?.[today];
    if (typeof counter === 'number') {
      copy.apiCallsDate = today;
      copy.apiCallsToday = counter;
    } else if (copy.apiCallsDate !== today) {
      copy.apiCallsDate = today;
      copy.apiCallsToday = 0;
    }
    return copy;
  }

  async saveGlobalMeta(meta: PlatformGlobalMeta): Promise<void> {
    await this.ensureReady();
    this.data.globalMeta = JSON.parse(JSON.stringify(meta));
    await this.flush();
  }

  async incrementApiCallCounter(): Promise<number> {
    await this.ensureReady();
    const today = new Date().toISOString().slice(0, 10);
    if (!this.data.dailyApiCounters) this.data.dailyApiCounters = {};
    const next = (this.data.dailyApiCounters[today] ?? 0) + 1;
    this.data.dailyApiCounters[today] = next;
    await this.flush();
    return next;
  }

  async checkRateLimit(
    bucketKey: string,
    maxHits: number,
    windowSeconds: number
  ): Promise<RateLimitResult> {
    const nowMs = Date.now();
    const existing = this.rateLimits.get(bucketKey);
    if (!existing || existing.resetAtMs <= nowMs) {
      const next = { count: 1, resetAtMs: nowMs + windowSeconds * 1000 };
      this.rateLimits.set(bucketKey, next);
      return {
        allowed: 1 <= maxHits,
        remaining: Math.max(0, maxHits - 1),
        resetAtMs: next.resetAtMs
      };
    }
    existing.count += 1;
    return {
      allowed: existing.count <= maxHits,
      remaining: Math.max(0, maxHits - existing.count),
      resetAtMs: existing.resetAtMs
    };
  }

  async pruneExpiredRecords(webEventRetentionDays = 90): Promise<PruneSummary> {
    await this.ensureReady();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const oauthCutoffIso = new Date(nowMs - 3600 * 1000).toISOString();
    const webCutoffIso = new Date(nowMs - webEventRetentionDays * 86400 * 1000).toISOString();

    const sBefore = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.expiresAt > nowIso);

    const prBefore = this.data.passwordResets.length;
    this.data.passwordResets = this.data.passwordResets.filter(
      (r) => !r.used && r.expiresAt > nowIso
    );

    const oaBefore = this.data.oauthStates.length;
    this.data.oauthStates = this.data.oauthStates.filter((o) => o.createdAt > oauthCutoffIso);

    const weBefore = this.data.webEvents.length;
    this.data.webEvents = this.data.webEvents.filter((w) => w.createdAt > webCutoffIso);

    let deletedRateLimits = 0;
    for (const [k, v] of this.rateLimits.entries()) {
      if (v.resetAtMs <= nowMs) {
        this.rateLimits.delete(k);
        deletedRateLimits += 1;
      }
    }

    const summary: PruneSummary = {
      deletedSessions: sBefore - this.data.sessions.length,
      deletedPasswordResets: prBefore - this.data.passwordResets.length,
      deletedOAuthStates: oaBefore - this.data.oauthStates.length,
      deletedWebEvents: weBefore - this.data.webEvents.length,
      deletedRateLimits
    };

    if (
      summary.deletedSessions +
        summary.deletedPasswordResets +
        summary.deletedOAuthStates +
        summary.deletedWebEvents >
      0
    ) {
      await this.flush();
    }
    return summary;
  }
}
