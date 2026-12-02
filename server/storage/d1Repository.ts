import { decryptAtRest, encryptAtRest, isEncryptedValue, randomToken, sha256Hex } from '../security/crypto.js';
import { zonedLocalToUtcIso } from '../services/timezone.js';
import {
  extractExposedAuthTokensFromUrl,
  sanitizeTelemetryPath,
  sanitizeTelemetryReferrer
} from '../services/trackerScript.js';
import {
  WorkspaceConflictError,
  type AutoListScheduleIndexRow,
  type BrandIndexRow,
  type BrandMembershipRow,
  type D1DatabaseLike,
  type DailyMetricPoint,
  type InvitationRow,
  type InvoiceItem,
  type MediaAssetRow,
  type NetworkKey,
  type OAuthAppProviderKey,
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
  type TeamMember,
  type UserAccountRow,
  type WebEventRow
} from '../types.js';

const READY_PROMISES = new WeakMap<D1DatabaseLike, Promise<void>>();
const BACKFILL_META_KEY = 'index_backfill_v2';
const DEFAULT_INVITATION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    user_id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    api_token TEXT NOT NULL UNIQUE,
    totp_secret TEXT,
    totp_enabled INTEGER NOT NULL DEFAULT 0,
    plan TEXT NOT NULL DEFAULT 'FREE',
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    email_verified INTEGER NOT NULL DEFAULT 0,
    verification_token TEXT,
    role TEXT NOT NULL DEFAULT 'USER',
    workspace_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`,
  `CREATE INDEX IF NOT EXISTS idx_users_api_token ON users(api_token)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    ip TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS invitations (
    token TEXT PRIMARY KEY,
    owner_user_id INTEGER NOT NULL,
    email TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    kind TEXT NOT NULL,
    assigned_brands_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS brands_index (
    blog_id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    tracking_key TEXT NOT NULL UNIQUE,
    domain TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_brands_tracking_key ON brands_index(tracking_key)`,
  `CREATE TABLE IF NOT EXISTS public_smartlinks (
    slug TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    link_id TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS public_studio_reports (
    report_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS web_events (
    id TEXT PRIMARY KEY,
    blog_id INTEGER NOT NULL,
    visitor_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    path TEXT NOT NULL,
    event_name TEXT NOT NULL,
    utm_source TEXT,
    utm_medium TEXT,
    referrer TEXT,
    country_code TEXT,
    country_name TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_web_events_blog_time ON web_events(blog_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS oauth_states (
    state TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    network TEXT NOT NULL,
    code_verifier TEXT,
    redirect_origin TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS oauth_credentials (
    blog_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    network TEXT NOT NULL,
    access_token TEXT NOT NULL,
    refresh_token TEXT,
    expires_at TEXT,
    account_id TEXT,
    account_handle TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (blog_id, network)
  )`,
  `CREATE TABLE IF NOT EXISTS media_assets (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    r2_key TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    filename TEXT NOT NULL,
    data_base64 TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS payment_orders (
    order_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    plan TEXT NOT NULL,
    amount_idr INTEGER NOT NULL,
    amount_usd REAL NOT NULL,
    provider TEXT NOT NULL,
    provider_ref TEXT,
    checkout_url TEXT,
    status TEXT NOT NULL,
    coupon_code TEXT,
    created_at TEXT NOT NULL,
    paid_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS platform_meta (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS id_sequences (
    name TEXT PRIMARY KEY,
    current_value INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    bucket_key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    reset_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_web_events_visitor ON web_events(visitor_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_rate_limits_reset ON rate_limits(reset_at)`,
  `CREATE TABLE IF NOT EXISTS user_revisions (
    user_id INTEGER PRIMARY KEY,
    version INTEGER NOT NULL DEFAULT 1,
    write_token TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS daily_api_counters (
    day TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS coupon_redemptions (
    order_id TEXT PRIMARY KEY,
    coupon_code TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_code ON coupon_redemptions(coupon_code)`,
  `CREATE TABLE IF NOT EXISTS billing_fulfillment_locks (
    order_id TEXT PRIMARY KEY,
    claim_token TEXT NOT NULL,
    claimed_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS scheduled_posts (
    post_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    scheduled_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'SCHEDULED',
    claimed_at TEXT,
    claim_token TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_scheduled_posts_due ON scheduled_posts(status, scheduled_at)`,
  `CREATE INDEX IF NOT EXISTS idx_scheduled_posts_user ON scheduled_posts(user_id, status)`,
  `CREATE TABLE IF NOT EXISTS user_plan_expiries (
    user_id INTEGER PRIMARY KEY,
    expires_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_plan_expiries_at ON user_plan_expiries(expires_at)`,
  `CREATE TABLE IF NOT EXISTS processed_webhook_events (
    event_key TEXT PRIMARY KEY,
    network TEXT NOT NULL,
    blog_id INTEGER NOT NULL,
    received_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_processed_webhook_received ON processed_webhook_events(received_at)`,
  `CREATE TABLE IF NOT EXISTS brand_memberships (
    user_id INTEGER NOT NULL,
    owner_user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, blog_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_brand_memberships_owner ON brand_memberships(owner_user_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_oauth_credentials_account ON oauth_credentials(network, account_id)`,
  `CREATE TABLE IF NOT EXISTS autolist_schedules (
    autolist_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    next_run_at TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_autolist_schedules_due ON autolist_schedules(active, next_run_at)`,
  `CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,
    order_id TEXT UNIQUE,
    user_id INTEGER,
    date TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    plan TEXT NOT NULL,
    amount_usd REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'PAID',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_invoices_created ON invoices(created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS invitation_links (
    member_id TEXT PRIMARY KEY,
    owner_user_id INTEGER NOT NULL,
    token TEXT NOT NULL UNIQUE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_invitation_links_owner ON invitation_links(owner_user_id, token)`,
  `CREATE TABLE IF NOT EXISTS webhook_event_completions (
    event_key TEXT PRIMARY KEY,
    completed_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_webhook_completions_at ON webhook_event_completions(completed_at)`
];

function defaultGlobalMeta(): PlatformGlobalMeta {
  return {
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
  };
}

async function mapUserRow(
  raw: Record<string, unknown>,
  encryptionKey?: string
): Promise<UserAccountRow> {
  const workspace = JSON.parse(String(raw.workspace_json));
  const rawTotp = raw.totp_secret ? String(raw.totp_secret) : null;
  const totpSecret = rawTotp ? await decryptAtRest(rawTotp, encryptionKey) : null;
  return {
    userId: Number(raw.user_id),
    email: String(raw.email),
    name: String(raw.name),
    passwordHash: String(raw.password_hash),
    passwordSalt: String(raw.password_salt),
    apiToken: String(raw.api_token),
    totpSecret,
    totpEnabled: Boolean(raw.totp_enabled),
    plan: String(raw.plan) as UserAccountRow['plan'],
    status: String(raw.status) as UserAccountRow['status'],
    emailVerified: Boolean(raw.email_verified),
    verificationToken: raw.verification_token ? String(raw.verification_token) : null,
    role: String(raw.role) === 'ADMIN' ? 'ADMIN' : 'USER',
    workspace,
    version: Number(raw.row_version ?? raw.version ?? 0),
    createdAt: String(raw.created_at),
    updatedAt: String(raw.updated_at)
  };
}

export class D1PlatformRepository implements PlatformRepository {
  readonly driver = 'd1' as const;
  private encryptionKey?: string;
  private requireEncryptionKey: boolean;

  constructor(
    private readonly db: D1DatabaseLike,
    options?: { encryptionKey?: string; requireEncryptionKey?: boolean }
  ) {
    this.encryptionKey = options?.encryptionKey?.trim() || undefined;
    this.requireEncryptionKey = Boolean(options?.requireEncryptionKey);
  }

  setEncryptionKey(key?: string): void {
    const clean = key?.trim();
    if (clean) {
      this.encryptionKey = clean;
    }
  }

  setRequireEncryptionKey(required: boolean): void {
    this.requireEncryptionKey = required;
  }

  async reencryptStoredCredentials(newKey?: string): Promise<{
    oauthCredentialsUpdated: number;
    totpSecretsUpdated: number;
    oauthAppsUpdated: number;
  }> {
    await this.ensureReady();
    const targetKey = (newKey?.trim() || this.encryptionKey || '').trim();
    if (!targetKey) {
      throw new Error('APP_ENCRYPTION_KEY is required to encrypt or rotate stored credentials.');
    }
    const rotating = Boolean(newKey?.trim() && newKey.trim() !== this.encryptionKey);
    const oldKey = this.encryptionKey;
    let oauthCredentialsUpdated = 0;
    let totpSecretsUpdated = 0;
    let oauthAppsUpdated = 0;

    const creds = await this.db
      .prepare('SELECT blog_id, network, access_token, refresh_token FROM oauth_credentials')
      .all<Record<string, unknown>>();
    for (const row of creds.results) {
      const rawAccess = String(row.access_token || '');
      const rawRefresh = row.refresh_token ? String(row.refresh_token) : null;
      const needsUpdate =
        rotating ||
        (Boolean(rawAccess) && !isEncryptedValue(rawAccess)) ||
        (Boolean(rawRefresh) && !isEncryptedValue(rawRefresh));
      if (!needsUpdate) continue;
      const plainAccess = await decryptAtRest(rawAccess, oldKey);
      const plainRefresh = rawRefresh ? await decryptAtRest(rawRefresh, oldKey) : null;
      const encAccess = await encryptAtRest(plainAccess, targetKey, { requireKey: true });
      const encRefresh = plainRefresh
        ? await encryptAtRest(plainRefresh, targetKey, { requireKey: true })
        : null;
      await this.db
        .prepare('UPDATE oauth_credentials SET access_token = ?, refresh_token = ? WHERE blog_id = ? AND network = ?')
        .bind(encAccess, encRefresh, Number(row.blog_id), String(row.network))
        .run();
      oauthCredentialsUpdated += 1;
    }

    const users = await this.db
      .prepare('SELECT user_id, totp_secret FROM users WHERE totp_secret IS NOT NULL')
      .all<{ user_id: number; totp_secret: string }>();
    for (const u of users.results) {
      if (!rotating && isEncryptedValue(u.totp_secret)) continue;
      const plain = await decryptAtRest(u.totp_secret, oldKey);
      const enc = await encryptAtRest(plain, targetKey, { requireKey: true });
      await this.db
        .prepare('UPDATE users SET totp_secret = ? WHERE user_id = ?')
        .bind(enc, Number(u.user_id))
        .run();
      totpSecretsUpdated += 1;
    }

    const metaRow = await this.db
      .prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
      .first<{ value_json: string }>();
    if (metaRow?.value_json) {
      const parsed = JSON.parse(metaRow.value_json) as PlatformGlobalMeta;
      if (parsed.oauthAppConfig) {
        let dirty = false;
        for (const provider of Object.keys(parsed.oauthAppConfig) as OAuthAppProviderKey[]) {
          const pair = parsed.oauthAppConfig[provider];
          if (!pair?.clientSecret) continue;
          if (!rotating && isEncryptedValue(pair.clientSecret)) continue;
          const plain = await decryptAtRest(pair.clientSecret, oldKey);
          pair.clientSecret = await encryptAtRest(plain, targetKey, { requireKey: true });
          oauthAppsUpdated += 1;
          dirty = true;
        }
        if (dirty) {
          await this.db
            .prepare("INSERT OR REPLACE INTO platform_meta (key, value_json) VALUES ('global', ?)")
            .bind(JSON.stringify(parsed))
            .run();
        }
      }
    }

    this.encryptionKey = targetKey;
    return { oauthCredentialsUpdated, totpSecretsUpdated, oauthAppsUpdated };
  }

  async ensureReady(): Promise<void> {
    const existing = READY_PROMISES.get(this.db);
    if (existing) {
      await existing;
      return;
    }
    const initPromise = (async () => {
      await this.db.batch(SCHEMA_STATEMENTS.map((sql) => this.db.prepare(sql)));
      const marker = await this.db
        .prepare('SELECT value_json FROM platform_meta WHERE key = ?')
        .bind(BACKFILL_META_KEY)
        .first<{ value_json: string }>();
      if (!marker?.value_json) {
        await this.runBackfillDerivedIndexesInternal();
        await this.runScrubHistoricalTelemetryInternal();
        await this.db
          .prepare('INSERT OR REPLACE INTO platform_meta (key, value_json) VALUES (?, ?)')
          .bind(BACKFILL_META_KEY, JSON.stringify({ completedAt: new Date().toISOString() }))
          .run();
      }
    })();
    READY_PROMISES.set(this.db, initPromise);
    try {
      await initPromise;
    } catch (err) {
      READY_PROMISES.delete(this.db);
      throw err;
    }
  }

  private async runBackfillDerivedIndexesInternal(): Promise<{
    scheduledPosts: number;
    autolists: number;
    memberships: number;
    invoices: number;
    planExpiries: number;
  }> {
    const nowIso = new Date().toISOString();
    const usersRes = await this.db
      .prepare('SELECT user_id, email, plan, status, role, workspace_json, created_at FROM users')
      .all<Record<string, unknown>>();

    const emailToUserId = new Map<string, number>();
    const parsedUsers: Array<{
      userId: number;
      email: string;
      plan: string;
      status: string;
      role: string;
      createdAt: string;
      workspace: UserAccountRow['workspace'];
    }> = [];

    for (const row of usersRes.results) {
      const userId = Number(row.user_id);
      const email = String(row.email || '').trim().toLowerCase();
      emailToUserId.set(email, userId);
      try {
        const workspace = JSON.parse(String(row.workspace_json || '{}')) as UserAccountRow['workspace'];
        parsedUsers.push({
          userId,
          email,
          plan: String(row.plan || 'FREE'),
          status: String(row.status || 'ACTIVE'),
          role: String(row.role || 'USER'),
          createdAt: String(row.created_at || nowIso),
          workspace
        });
      } catch {
        // Skip malformed legacy row
      }
    }

    const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [];
    let scheduledPosts = 0;
    let autolists = 0;
    let memberships = 0;
    let invoices = 0;
    let planExpiries = 0;

    for (const u of parsedUsers) {
      const brands = Array.isArray(u.workspace.brands) ? u.workspace.brands : [];
      const brandTzMap = new Map<number, string>();
      const activeBrandIds = new Set<number>();
      for (const b of brands) {
        brandTzMap.set(b.blogId, b.timezone || 'UTC');
        if (!b.deleted) activeBrandIds.add(b.blogId);
      }

      // 1. Backfill scheduled_posts without touching active PUBLISHING/finalized rows
      const plannerPosts = Array.isArray(u.workspace.plannerPosts) ? u.workspace.plannerPosts : [];
      for (const post of plannerPosts) {
        if (post.status !== 'SCHEDULED') continue;
        const normalizedIso =
          zonedLocalToUtcIso(post.scheduledAt, brandTzMap.get(post.blogId) || 'UTC') ||
          post.scheduledAt;
        stmts.push(
          this.db
            .prepare(
              `INSERT OR IGNORE INTO scheduled_posts (
                 post_id, user_id, blog_id, scheduled_at, status, claimed_at, claim_token, updated_at
               ) VALUES (?, ?, ?, ?, 'SCHEDULED', NULL, NULL, ?)`
            )
            .bind(post.id, u.userId, post.blogId, normalizedIso, nowIso)
        );
        scheduledPosts += 1;
      }

      // 2. Backfill autolist_schedules
      const userAutoLists = Array.isArray(u.workspace.autolists) ? u.workspace.autolists : [];
      for (const al of userAutoLists) {
        if (!al.active || (al.entries?.length ?? 0) === 0 || !al.nextRunAt) continue;
        stmts.push(
          this.db
            .prepare(
              `INSERT OR IGNORE INTO autolist_schedules (
                 autolist_id, user_id, blog_id, next_run_at, active, updated_at
               ) VALUES (?, ?, ?, ?, 1, ?)`
            )
            .bind(al.id, u.userId, al.blogId, al.nextRunAt, nowIso)
        );
        autolists += 1;
      }

      // 3. Backfill user_plan_expiries
      if (u.role !== 'ADMIN' && u.plan !== 'FREE' && u.status === 'ACTIVE') {
        const expiresAt =
          u.workspace.user?.trialActive && u.workspace.user?.trialEndsAt
            ? u.workspace.user.trialEndsAt
            : u.workspace.user?.validUntil || '2099-12-31T23:59:59.000Z';
        stmts.push(
          this.db
            .prepare('INSERT OR IGNORE INTO user_plan_expiries (user_id, expires_at) VALUES (?, ?)')
            .bind(u.userId, expiresAt)
        );
        planExpiries += 1;
      }

      // 4. Backfill brand_memberships from active collaborator roster entries
      const teamMembers = Array.isArray(u.workspace.teamMembers) ? u.workspace.teamMembers : [];
      for (const member of teamMembers) {
        if (member.status !== 'ACTIVE' || member.role === 'OWNER') continue;
        const collabUserId =
          typeof member.collaboratorUserId === 'number' && Number.isFinite(member.collaboratorUserId)
            ? member.collaboratorUserId
            : emailToUserId.get(String(member.email || '').trim().toLowerCase());
        if (!collabUserId || collabUserId === u.userId) continue;
        const assigned = Array.isArray(member.assignedBrands) ? member.assignedBrands : [];
        for (const blogId of assigned) {
          if (!activeBrandIds.has(blogId)) continue;
          stmts.push(
            this.db
              .prepare(
                `INSERT OR IGNORE INTO brand_memberships (user_id, owner_user_id, blog_id, role, created_at)
                 VALUES (?, ?, ?, ?, ?)`
              )
              .bind(collabUserId, u.userId, blogId, member.role, nowIso)
          );
          memberships += 1;
        }
      }
    }

    // 5. Backfill legacy platform_meta.invoices into normalized invoices table
    const metaRow = await this.db
      .prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
      .first<{ value_json: string }>();
    if (metaRow?.value_json) {
      try {
        const parsedMeta = JSON.parse(metaRow.value_json) as Partial<PlatformGlobalMeta>;
        if (Array.isArray(parsedMeta.invoices)) {
          for (const inv of parsedMeta.invoices) {
            if (!inv?.id) continue;
            const inferredOrderId =
              inv.orderId ?? (inv.id.startsWith('INV-') ? inv.id.slice(4) : null);
            stmts.push(
              this.db
                .prepare(
                  `INSERT INTO invoices (
                     id, order_id, user_id, date, customer_email, plan, amount_usd, status, created_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT DO NOTHING`
                )
                .bind(
                  inv.id,
                  inferredOrderId,
                  inv.userId ?? null,
                  inv.date || nowIso.slice(0, 10),
                  inv.customerEmail || '',
                  inv.plan || 'STARTER',
                  Number(inv.amountUsd || 0),
                  inv.status === 'REFUNDED' ? 'REFUNDED' : 'PAID',
                  inv.createdAt || (inv.date ? `${inv.date}T00:00:00.000Z` : nowIso)
                )
            );
            invoices += 1;
          }
        }
      } catch {
        // Ignore malformed meta JSON
      }
    }

    // Execute in safe chunks so large datasets never exceed D1 batch limits
    for (let i = 0; i < stmts.length; i += 80) {
      await this.db.batch(stmts.slice(i, i + 80));
    }

    return { scheduledPosts, autolists, memberships, invoices, planExpiries };
  }

  private async runScrubHistoricalTelemetryInternal(): Promise<{
    scrubbedWebEvents: number;
    scrubbedWorkspaces: number;
    invalidatedTokens: number;
  }> {
    let scrubbedWebEvents = 0;
    let scrubbedWorkspaces = 0;
    const exposedTokens: Array<{ kind: 'verification' | 'reset' | 'invite'; token: string }> = [];

    const eventsRes = await this.db
      .prepare(
        `SELECT id, path, referrer FROM web_events
         WHERE path LIKE '%?%' OR path LIKE '%#%'
            OR LOWER(path) LIKE '/new-password%'
            OR LOWER(path) LIKE '/activate-%'
            OR LOWER(path) LIKE '/verify-email%'
            OR LOWER(path) LIKE '/oauth%'
            OR LOWER(path) LIKE '/api/v2/auth%'
            OR LOWER(path) LIKE '/api/v2/oauth%'
            OR referrer LIKE '%?%' OR referrer LIKE '%#%'
            OR LOWER(referrer) LIKE '%/new-password%'
            OR LOWER(referrer) LIKE '%/activate-%'
            OR LOWER(referrer) LIKE '%/verify-email%'`
      )
      .all<{ id: string; path: string; referrer: string | null }>();

    const eventUpdates: ReturnType<D1DatabaseLike['prepare']>[] = [];
    for (const row of eventsRes.results) {
      exposedTokens.push(...extractExposedAuthTokensFromUrl(row.path));
      exposedTokens.push(...extractExposedAuthTokensFromUrl(row.referrer));
      const cleanPath = sanitizeTelemetryPath(row.path);
      const cleanRef = sanitizeTelemetryReferrer(row.referrer);
      if (cleanPath !== row.path || cleanRef !== row.referrer) {
        eventUpdates.push(
          this.db
            .prepare('UPDATE web_events SET path = ?, referrer = ? WHERE id = ?')
            .bind(cleanPath, cleanRef, row.id)
        );
        scrubbedWebEvents += 1;
      }
    }
    for (let i = 0; i < eventUpdates.length; i += 80) {
      await this.db.batch(eventUpdates.slice(i, i + 80));
    }

    const usersRes = await this.db
      .prepare('SELECT user_id, workspace_json FROM users')
      .all<{ user_id: number; workspace_json: string }>();

    for (const row of usersRes.results) {
      let ws: UserAccountRow['workspace'];
      try {
        ws = JSON.parse(String(row.workspace_json)) as UserAccountRow['workspace'];
      } catch {
        continue;
      }
      if (!Array.isArray(ws.attributionEvents) || ws.attributionEvents.length === 0) continue;
      let changed = false;
      for (const ev of ws.attributionEvents) {
        exposedTokens.push(...extractExposedAuthTokensFromUrl(ev.path));
        exposedTokens.push(...extractExposedAuthTokensFromUrl(ev.referral));
        const cleanPath = sanitizeTelemetryPath(ev.path);
        const cleanRef = sanitizeTelemetryReferrer(ev.referral);
        if (cleanPath !== ev.path || cleanRef !== ev.referral) {
          ev.path = cleanPath;
          ev.referral = cleanRef;
          changed = true;
        }
      }
      if (changed) {
        await this.db
          .prepare('UPDATE users SET workspace_json = ? WHERE user_id = ?')
          .bind(JSON.stringify(ws), Number(row.user_id))
          .run();
        scrubbedWorkspaces += 1;
      }
    }

    let invalidatedTokens = 0;
    const seenTokens = new Set<string>();
    for (const item of exposedTokens) {
      const dedupKey = `${item.kind}:${item.token}`;
      if (seenTokens.has(dedupKey)) continue;
      seenTokens.add(dedupKey);
      if (item.kind === 'verification') {
        const hit = await this.db
          .prepare('SELECT user_id FROM users WHERE verification_token = ?')
          .bind(item.token)
          .first<{ user_id: number }>();
        if (hit) {
          await this.db
            .prepare('UPDATE users SET verification_token = NULL WHERE user_id = ?')
            .bind(Number(hit.user_id))
            .run();
          invalidatedTokens += 1;
        }
      } else if (item.kind === 'reset') {
        const tokenHash = await sha256Hex(item.token);
        const hit = await this.db
          .prepare('SELECT token_hash FROM password_resets WHERE token_hash = ? AND used = 0')
          .bind(tokenHash)
          .first<{ token_hash: string }>();
        if (hit) {
          await this.db
            .prepare('UPDATE password_resets SET used = 1 WHERE token_hash = ?')
            .bind(tokenHash)
            .run();
          invalidatedTokens += 1;
        }
      } else if (item.kind === 'invite') {
        const hit = await this.db
          .prepare("SELECT token FROM invitations WHERE token = ? AND status = 'PENDING'")
          .bind(item.token)
          .first<{ token: string }>();
        if (hit) {
          await this.db
            .prepare("UPDATE invitations SET status = 'REVOKED' WHERE token = ? AND status = 'PENDING'")
            .bind(item.token)
            .run();
          invalidatedTokens += 1;
        }
      }
    }

    return { scrubbedWebEvents, scrubbedWorkspaces, invalidatedTokens };
  }

  async backfillDerivedIndexes() {
    await this.db.batch(SCHEMA_STATEMENTS.map((sql) => this.db.prepare(sql)));
    const result = await this.runBackfillDerivedIndexesInternal();
    await this.db
      .prepare('INSERT OR REPLACE INTO platform_meta (key, value_json) VALUES (?, ?)')
      .bind(BACKFILL_META_KEY, JSON.stringify({ completedAt: new Date().toISOString() }))
      .run();
    return result;
  }

  async scrubHistoricalTelemetry() {
    await this.ensureReady();
    return this.runScrubHistoricalTelemetryInternal();
  }

  async countUsers(): Promise<number> {
    await this.ensureReady();
    const row = await this.db.prepare('SELECT COUNT(*) as cnt FROM users').first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  }

  async listUsers() {
    await this.ensureReady();
    const res = await this.db
      .prepare('SELECT user_id, email, name, plan, status, role, created_at FROM users ORDER BY user_id ASC')
      .all<Record<string, unknown>>();
    return res.results.map((r) => ({
      userId: Number(r.user_id),
      email: String(r.email),
      name: String(r.name),
      plan: String(r.plan) as UserAccountRow['plan'],
      status: String(r.status) as UserAccountRow['status'],
      role: (String(r.role) === 'ADMIN' ? 'ADMIN' : 'USER') as 'ADMIN' | 'USER',
      createdAt: String(r.created_at)
    }));
  }

  async getUserById(userId: number): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT u.*, COALESCE(r.version, 0) AS row_version
         FROM users u
         LEFT JOIN user_revisions r ON r.user_id = u.user_id
         WHERE u.user_id = ?`
      )
      .bind(userId)
      .first<Record<string, unknown>>();
    return row ? mapUserRow(row, this.encryptionKey) : null;
  }

  async getUserByEmail(email: string): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT u.*, COALESCE(r.version, 0) AS row_version
         FROM users u
         LEFT JOIN user_revisions r ON r.user_id = u.user_id
         WHERE u.email = ?`
      )
      .bind(email.trim().toLowerCase())
      .first<Record<string, unknown>>();
    return row ? mapUserRow(row, this.encryptionKey) : null;
  }

  async getUserByApiToken(apiToken: string): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT u.*, COALESCE(r.version, 0) AS row_version
         FROM users u
         LEFT JOIN user_revisions r ON r.user_id = u.user_id
         WHERE u.api_token = ?`
      )
      .bind(apiToken.trim())
      .first<Record<string, unknown>>();
    return row ? mapUserRow(row, this.encryptionKey) : null;
  }

  async getUserByVerificationToken(token: string): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT u.*, COALESCE(r.version, 0) AS row_version
         FROM users u
         LEFT JOIN user_revisions r ON r.user_id = u.user_id
         WHERE u.verification_token = ?`
      )
      .bind(token.trim())
      .first<Record<string, unknown>>();
    return row ? mapUserRow(row, this.encryptionKey) : null;
  }

  private async nextSequenceValue(
    seqName: 'user_id' | 'blog_id',
    floor: number,
    existingMaxSql: string
  ): Promise<number> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO id_sequences (name, current_value)
         VALUES (?, MAX(?, COALESCE((${existingMaxSql}), ?)))`
      )
      .bind(seqName, floor, floor)
      .run();

    const updated = await this.db
      .prepare(
        `UPDATE id_sequences
         SET current_value = current_value + 1
         WHERE name = ?
         RETURNING current_value`
      )
      .bind(seqName)
      .first<{ current_value: number }>();

    if (updated?.current_value) {
      return Number(updated.current_value);
    }
    return floor + 1;
  }

  async allocateIds(): Promise<{ userId: number; blogId: number }> {
    const [userId, blogId] = await Promise.all([
      this.nextSequenceValue('user_id', 100000, 'SELECT MAX(user_id) FROM users'),
      this.nextSequenceValue('blog_id', 900000, 'SELECT MAX(blog_id) FROM brands_index')
    ]);
    return { userId, blogId };
  }

  async allocateBlogId(): Promise<number> {
    return this.nextSequenceValue('blog_id', 900000, 'SELECT MAX(blog_id) FROM brands_index');
  }

  async saveUser(user: UserAccountRow): Promise<void> {
    await this.ensureReady();
    const now = new Date().toISOString();
    const expectedVersion =
      typeof user.version === 'number' && Number.isFinite(user.version) ? user.version : 0;
    const nextVersion = expectedVersion + 1;
    const writeToken = randomToken('rev', 12);

    user.updatedAt = now;
    user.workspace.user.email = user.email;
    user.workspace.user.name = user.name;
    user.workspace.user.plan = user.plan;
    user.workspace.user.status = user.status;
    user.workspace.user.apiToken = user.apiToken;
    user.workspace.user.totpEnabled = user.totpEnabled;
    user.workspace.user.emailVerified = user.emailVerified;
    user.workspace.user.role = user.role;

    for (const brand of user.workspace.brands) {
      if (!brand.trackingKey) {
        brand.trackingKey = randomToken('bm_trk', 12);
      }
    }

    const emailLower = user.email.trim().toLowerCase();
    const workspaceJson = JSON.stringify(user.workspace);
    const storedTotpSecret = user.totpSecret
      ? await encryptAtRest(user.totpSecret, this.encryptionKey, {
          requireKey: this.requireEncryptionKey
        })
      : null;
    const revStmt =
      expectedVersion === 0
        ? this.db
            .prepare(
              `INSERT OR IGNORE INTO user_revisions (user_id, version, write_token, updated_at)
               VALUES (?, 1, ?, ?)`
            )
            .bind(user.userId, writeToken, now)
        : this.db
            .prepare(
              `UPDATE user_revisions
               SET version = ?, write_token = ?, updated_at = ?
               WHERE user_id = ? AND version = ?`
            )
            .bind(nextVersion, writeToken, now, user.userId, expectedVersion);

    const stmts = [
      revStmt,
      this.db
        .prepare(
          `INSERT OR IGNORE INTO users (
            user_id, email, name, password_hash, password_salt, api_token, totp_secret, totp_enabled,
            plan, status, email_verified, verification_token, role, workspace_json, created_at, updated_at
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
        )
        .bind(
          user.userId,
          emailLower,
          user.name,
          user.passwordHash,
          user.passwordSalt,
          user.apiToken,
          storedTotpSecret,
          user.totpEnabled ? 1 : 0,
          user.plan,
          user.status,
          user.emailVerified ? 1 : 0,
          user.verificationToken,
          user.role,
          workspaceJson,
          user.createdAt,
          now,
          user.userId,
          writeToken
        ),
      this.db
        .prepare(
          `UPDATE users SET
            email = ?,
            name = ?,
            password_hash = ?,
            password_salt = ?,
            api_token = ?,
            totp_secret = ?,
            totp_enabled = ?,
            plan = ?,
            status = ?,
            email_verified = ?,
            verification_token = ?,
            role = ?,
            workspace_json = ?,
            updated_at = ?
          WHERE user_id = ?
            AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
        )
        .bind(
          emailLower,
          user.name,
          user.passwordHash,
          user.passwordSalt,
          user.apiToken,
          storedTotpSecret,
          user.totpEnabled ? 1 : 0,
          user.plan,
          user.status,
          user.emailVerified ? 1 : 0,
          user.verificationToken,
          user.role,
          workspaceJson,
          now,
          user.userId,
          user.userId,
          writeToken
        ),
      this.db
        .prepare(
          `DELETE FROM public_smartlinks
           WHERE user_id = ?
             AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
        )
        .bind(user.userId, user.userId, writeToken),
      this.db
        .prepare(
          `DELETE FROM public_studio_reports
           WHERE user_id = ?
             AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
        )
        .bind(user.userId, user.userId, writeToken)
    ];

    for (const brand of user.workspace.brands) {
      stmts.push(
        this.db
          .prepare(
            `INSERT OR IGNORE INTO brands_index (blog_id, user_id, tracking_key, domain, updated_at)
             SELECT ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
          )
          .bind(
            brand.blogId,
            user.userId,
            brand.trackingKey,
            brand.websiteDomain || null,
            now,
            user.userId,
            writeToken
          ),
        this.db
          .prepare(
            `UPDATE brands_index
             SET tracking_key = ?, domain = ?, updated_at = ?
             WHERE blog_id = ? AND user_id = ?
               AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
          )
          .bind(
            brand.trackingKey,
            brand.websiteDomain || null,
            now,
            brand.blogId,
            user.userId,
            user.userId,
            writeToken
          )
      );
    }

    for (const link of user.workspace.smartLinks) {
      const normalizedSlug = link.slug.trim().toLowerCase();
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO public_smartlinks (slug, user_id, blog_id, link_id, updated_at)
             SELECT ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)
             ON CONFLICT(slug) DO UPDATE SET
               blog_id = excluded.blog_id,
               link_id = excluded.link_id,
               updated_at = excluded.updated_at
             WHERE public_smartlinks.user_id = excluded.user_id`
          )
          .bind(normalizedSlug, user.userId, link.blogId, link.id, now, user.userId, writeToken)
      );
    }

    for (const rep of user.workspace.studioReports) {
      if (rep.publicEnabled) {
        stmts.push(
          this.db
            .prepare(
              `INSERT INTO public_studio_reports (report_id, user_id, blog_id, updated_at)
               SELECT ?, ?, ?, ?
               WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)
               ON CONFLICT(report_id) DO UPDATE SET
                 blog_id = excluded.blog_id,
                 updated_at = excluded.updated_at
               WHERE public_studio_reports.user_id = excluded.user_id`
            )
            .bind(rep.id, user.userId, rep.blogId, now, user.userId, writeToken)
        );
      }
    }

    // Sync lightweight autolist_schedules index so cron only loads accounts with due evergreen AutoLists
    stmts.push(
      this.db
        .prepare(
          `DELETE FROM autolist_schedules
           WHERE user_id = ?
             AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
        )
        .bind(user.userId, user.userId, writeToken)
    );
    for (const al of user.workspace.autolists) {
      const entryCount = al.entries?.length ?? 0;
      if (!al.active || entryCount === 0 || !al.nextRunAt) continue;
      stmts.push(
        this.db
          .prepare(
            `INSERT OR REPLACE INTO autolist_schedules (
               autolist_id, user_id, blog_id, next_run_at, active, updated_at
             )
             SELECT ?, ?, ?, ?, 1, ?
             WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
          )
          .bind(al.id, user.userId, al.blogId, al.nextRunAt, now, user.userId, writeToken)
      );
    }

    // Sync lightweight scheduled_posts index (never overwrite active PUBLISHING claims)
    stmts.push(
      this.db
        .prepare(
          `DELETE FROM scheduled_posts
           WHERE user_id = ? AND status != 'PUBLISHING'
             AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
        )
        .bind(user.userId, user.userId, writeToken)
    );

    const brandTzMap = new Map<number, string>();
    for (const brand of user.workspace.brands) {
      brandTzMap.set(brand.blogId, brand.timezone || 'UTC');
    }
    for (const post of user.workspace.plannerPosts) {
      if (post.status !== 'SCHEDULED') continue;
      const normalizedIso =
        zonedLocalToUtcIso(post.scheduledAt, brandTzMap.get(post.blogId) || 'UTC') ||
        post.scheduledAt;
      stmts.push(
        this.db
          .prepare(
            `INSERT OR REPLACE INTO scheduled_posts (
               post_id, user_id, blog_id, scheduled_at, status, claimed_at, claim_token, updated_at
             )
             SELECT ?, ?, ?, ?, 'SCHEDULED', NULL, NULL, ?
             WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)
               AND NOT EXISTS (SELECT 1 FROM scheduled_posts WHERE post_id = ? AND status = 'PUBLISHING')`
          )
          .bind(
            post.id,
            user.userId,
            post.blogId,
            normalizedIso,
            now,
            user.userId,
            writeToken,
            post.id
          )
      );
    }

    // Sync user_plan_expiries index so cron only loads accounts with due expirations
    if (user.role !== 'ADMIN' && user.plan !== 'FREE' && user.status === 'ACTIVE') {
      const expiresAt =
        user.workspace.user.trialActive && user.workspace.user.trialEndsAt
          ? user.workspace.user.trialEndsAt
          : user.workspace.user.validUntil || '2099-12-31T23:59:59.000Z';
      stmts.push(
        this.db
          .prepare(
            `INSERT OR REPLACE INTO user_plan_expiries (user_id, expires_at)
             SELECT ?, ?
             WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
          )
          .bind(user.userId, expiresAt, user.userId, writeToken)
      );
    } else {
      stmts.push(
        this.db
          .prepare(
            `DELETE FROM user_plan_expiries
             WHERE user_id = ?
               AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
          )
          .bind(user.userId, user.userId, writeToken)
      );
    }

    stmts.push(
      this.db
        .prepare('SELECT version, write_token FROM user_revisions WHERE user_id = ?')
        .bind(user.userId)
    );

    const batchResults = await this.db.batch(stmts);
    const verifyRes = batchResults[batchResults.length - 1] as
      | { results?: Array<{ version?: number; write_token?: string }> }
      | undefined;
    const committed = verifyRes?.results?.[0];
    if (!committed || String(committed.write_token) !== writeToken) {
      throw new WorkspaceConflictError(user.userId);
    }

    user.version = Number(committed.version ?? nextVersion);
  }

  async createSession(session: SessionRow): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO sessions (token_hash, user_id, expires_at, ip, user_agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(
        session.tokenHash,
        session.userId,
        session.expiresAt,
        session.ip,
        session.userAgent,
        session.createdAt
      )
      .run();
  }

  async getSession(tokenHash: string): Promise<SessionRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM sessions WHERE token_hash = ?')
      .bind(tokenHash)
      .first<Record<string, unknown>>();
    if (!row) return null;
    if (String(row.expires_at) <= new Date().toISOString()) {
      await this.deleteSession(tokenHash);
      return null;
    }
    return {
      tokenHash: String(row.token_hash),
      userId: Number(row.user_id),
      expiresAt: String(row.expires_at),
      ip: row.ip ? String(row.ip) : null,
      userAgent: row.user_agent ? String(row.user_agent) : null,
      createdAt: String(row.created_at)
    };
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.ensureReady();
    await this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  }

  async deleteUserSessions(userId: number): Promise<void> {
    await this.ensureReady();
    await this.db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
  }

  async createPasswordReset(reset: PasswordResetRow): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO password_resets (token_hash, user_id, expires_at, used, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(reset.tokenHash, reset.userId, reset.expiresAt, reset.used ? 1 : 0, reset.createdAt)
      .run();
  }

  async getPasswordReset(tokenHash: string): Promise<PasswordResetRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM password_resets WHERE token_hash = ?')
      .bind(tokenHash)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      tokenHash: String(row.token_hash),
      userId: Number(row.user_id),
      expiresAt: String(row.expires_at),
      used: Boolean(row.used),
      createdAt: String(row.created_at)
    };
  }

  async markPasswordResetUsed(tokenHash: string): Promise<void> {
    await this.ensureReady();
    await this.db.prepare('UPDATE password_resets SET used = 1 WHERE token_hash = ?').bind(tokenHash).run();
  }

  async createInvitation(inv: InvitationRow, memberId?: string): Promise<void> {
    await this.ensureReady();
    const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [
      this.db
        .prepare(
          `INSERT OR REPLACE INTO invitations (token, owner_user_id, email, name, role, kind, assigned_brands_json, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          inv.token,
          inv.ownerUserId,
          inv.email.toLowerCase(),
          inv.name,
          inv.role,
          inv.kind,
          JSON.stringify(inv.assignedBrands),
          inv.status,
          inv.createdAt
        )
    ];
    const resolvedMemberId = memberId ?? inv.memberId;
    if (resolvedMemberId) {
      stmts.push(
        this.db
          .prepare(
            `INSERT OR REPLACE INTO invitation_links (member_id, owner_user_id, token)
             VALUES (?, ?, ?)`
          )
          .bind(resolvedMemberId, inv.ownerUserId, inv.token)
      );
    }
    await this.db.batch(stmts);
  }

  async getInvitation(token: string): Promise<InvitationRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT i.*, l.member_id
         FROM invitations i
         LEFT JOIN invitation_links l ON l.token = i.token
         WHERE i.token = ?`
      )
      .bind(token)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const rawStatus = String(row.status);
    const status: InvitationRow['status'] =
      rawStatus === 'ACCEPTED' || rawStatus === 'ACCEPTING' || rawStatus === 'REVOKED'
        ? rawStatus
        : 'PENDING';
    return {
      token: String(row.token),
      ownerUserId: Number(row.owner_user_id),
      email: String(row.email),
      name: String(row.name),
      role: String(row.role) as InvitationRow['role'],
      kind: String(row.kind) as InvitationRow['kind'],
      assignedBrands: JSON.parse(String(row.assigned_brands_json || '[]')),
      status,
      createdAt: String(row.created_at),
      memberId: row.member_id ? String(row.member_id) : null
    };
  }

  async claimInvitationAcceptance(
    token: string,
    maxAgeMs = DEFAULT_INVITATION_MAX_AGE_MS
  ): Promise<'claimed' | 'not_found' | 'already_accepted' | 'revoked' | 'expired' | 'in_progress'> {
    await this.ensureReady();
    const cutoffIso = new Date(Date.now() - maxAgeMs).toISOString();
    const claimedRow = await this.db
      .prepare(
        `UPDATE invitations
         SET status = 'ACCEPTING'
         WHERE token = ? AND status = 'PENDING' AND created_at > ?
         RETURNING token`
      )
      .bind(token, cutoffIso)
      .first<{ token: string }>();
    if (claimedRow?.token) return 'claimed';

    const existing = await this.db
      .prepare('SELECT status, created_at FROM invitations WHERE token = ?')
      .bind(token)
      .first<{ status: string; created_at: string }>();
    if (!existing) return 'not_found';
    if (existing.status === 'ACCEPTED') return 'already_accepted';
    if (existing.status === 'REVOKED') return 'revoked';
    if (existing.status === 'ACCEPTING') return 'in_progress';
    if (existing.created_at <= cutoffIso) return 'expired';
    return 'in_progress';
  }

  async releaseInvitationClaim(token: string): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare("UPDATE invitations SET status = 'PENDING' WHERE token = ? AND status = 'ACCEPTING'")
      .bind(token)
      .run();
  }

  async markInvitationAccepted(token: string): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare("UPDATE invitations SET status = 'ACCEPTED' WHERE token = ? AND status IN ('PENDING', 'ACCEPTING')")
      .bind(token)
      .run();
  }

  async revokeInvitation(token: string): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare("UPDATE invitations SET status = 'REVOKED' WHERE token = ? AND status IN ('PENDING', 'ACCEPTING')")
      .bind(token)
      .run();
  }

  async revokeInvitationsForMember(
    ownerUserId: number,
    memberId: string,
    email: string
  ): Promise<number> {
    await this.ensureReady();
    const normalizedEmail = email.trim().toLowerCase();
    const res = await this.db
      .prepare(
        `UPDATE invitations
         SET status = 'REVOKED'
         WHERE owner_user_id = ?
           AND status IN ('PENDING', 'ACCEPTING')
           AND (
             LOWER(email) = ?
             OR token IN (SELECT token FROM invitation_links WHERE member_id = ? AND owner_user_id = ?)
           )
         RETURNING token`
      )
      .bind(ownerUserId, normalizedEmail, memberId, ownerUserId)
      .all<{ token: string }>();
    return res.results.length;
  }

  async getBrandOwner(blogId: number): Promise<BrandIndexRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM brands_index WHERE blog_id = ?')
      .bind(blogId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      blogId: Number(row.blog_id),
      userId: Number(row.user_id),
      trackingKey: String(row.tracking_key),
      domain: row.domain ? String(row.domain) : null,
      updatedAt: String(row.updated_at)
    };
  }

  async getBrandByTrackingKey(trackingKey: string): Promise<BrandIndexRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM brands_index WHERE tracking_key = ?')
      .bind(trackingKey)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      blogId: Number(row.blog_id),
      userId: Number(row.user_id),
      trackingKey: String(row.tracking_key),
      domain: row.domain ? String(row.domain) : null,
      updatedAt: String(row.updated_at)
    };
  }

  async getPublicSmartLinkOwner(slug: string) {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM public_smartlinks WHERE slug = ?')
      .bind(slug.toLowerCase())
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      userId: Number(row.user_id),
      blogId: Number(row.blog_id),
      linkId: String(row.link_id)
    };
  }

  async getPublicStudioReportOwner(reportId: string) {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM public_studio_reports WHERE report_id = ?')
      .bind(reportId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      userId: Number(row.user_id),
      blogId: Number(row.blog_id)
    };
  }

  async insertWebEvent(ev: WebEventRow): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT INTO web_events (
          id, blog_id, visitor_id, session_id, event_type, path, event_name,
          utm_source, utm_medium, referrer, country_code, country_name, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        ev.id,
        ev.blogId,
        ev.visitorId,
        ev.sessionId,
        ev.eventType,
        ev.path,
        ev.eventName,
        ev.utmSource,
        ev.utmMedium,
        ev.referrer,
        ev.countryCode,
        ev.countryName,
        ev.createdAt
      )
      .run();
  }

  async hasBrandWebEvents(blogId: number): Promise<boolean> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT 1 AS hit FROM web_events WHERE blog_id = ? LIMIT 1')
      .bind(blogId)
      .first<{ hit: number }>();
    return Boolean(row?.hit);
  }

  async listWebEventsSince(blogId: number, sinceIso: string, limit = 500): Promise<WebEventRow[]> {
    await this.ensureReady();
    const res = await this.db
      .prepare(
        `SELECT * FROM web_events WHERE blog_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT ?`
      )
      .bind(blogId, sinceIso, limit)
      .all<Record<string, unknown>>();
    return res.results.map(mapWebEventRow);
  }

  async aggregateRealtimeWebEvents(
    blogId: number,
    since30mIso: string,
    since5mIso: string
  ): Promise<RealtimeAggregation> {
    await this.ensureReady();
    const batchResults = await this.db.batch([
      this.db
        .prepare(
          `SELECT
             COUNT(DISTINCT CASE WHEN created_at >= ? THEN visitor_id END) AS active_visitors,
             COALESCE(SUM(CASE WHEN event_type IN ('pageview', 'session', 'smartlink_click') THEN 1 ELSE 0 END), 0) AS page_views_30m
           FROM web_events
           WHERE blog_id = ? AND created_at >= ?`
        )
        .bind(since5mIso, blogId, since30mIso),
      this.db
        .prepare(
          `SELECT
             COALESCE(NULLIF(path, ''), '/') AS path,
             COUNT(DISTINCT visitor_id) AS visitors
           FROM web_events
           WHERE blog_id = ? AND created_at >= ?
           GROUP BY COALESCE(NULLIF(path, ''), '/')
           ORDER BY visitors DESC, path ASC
           LIMIT 8`
        )
        .bind(blogId, since30mIso),
      this.db
        .prepare(
          `SELECT source, COUNT(DISTINCT visitor_id) AS visitors
           FROM (
             SELECT
               visitor_id,
               CASE
                 WHEN is_utm = 1 THEN raw_source
                 WHEN raw_source IS NULL OR raw_source = '' THEN 'Direct / None'
                 ELSE lower(
                   CASE
                     WHEN instr(host_and_port, ':') > 0 THEN substr(host_and_port, 1, instr(host_and_port, ':') - 1)
                     ELSE host_and_port
                   END
                 )
               END AS source
             FROM (
               SELECT
                 visitor_id,
                 is_utm,
                 raw_source,
                 CASE
                   WHEN raw_source IS NULL THEN ''
                   WHEN instr(raw_source, '/') > 0 THEN substr(raw_source, 1, instr(raw_source, '/') - 1)
                   ELSE raw_source
                 END AS host_and_port
               FROM (
                 SELECT
                   visitor_id,
                   CASE
                     WHEN utm_source IS NOT NULL AND trim(utm_source) != '' AND lower(trim(utm_source)) != 'direct' THEN 1
                     ELSE 0
                   END AS is_utm,
                   CASE
                     WHEN utm_source IS NOT NULL AND trim(utm_source) != '' AND lower(trim(utm_source)) != 'direct'
                       THEN trim(utm_source)
                     WHEN referrer IS NOT NULL AND trim(referrer) != ''
                       THEN CASE
                         WHEN instr(referrer, '://') > 0 THEN substr(referrer, instr(referrer, '://') + 3)
                         ELSE trim(referrer)
                       END
                     ELSE NULL
                   END AS raw_source
                 FROM web_events
                 WHERE blog_id = ? AND created_at >= ?
               )
             )
           )
           GROUP BY source
           ORDER BY visitors DESC, source ASC
           LIMIT 8`
        )
        .bind(blogId, since30mIso),
      this.db
        .prepare(
          `SELECT
             COALESCE(NULLIF(country_code, ''), 'UN') AS code,
             COALESCE(NULLIF(MAX(country_name), ''), 'Unknown') AS country,
             COUNT(DISTINCT visitor_id) AS visitors
           FROM web_events
           WHERE blog_id = ? AND created_at >= ?
           GROUP BY COALESCE(NULLIF(country_code, ''), 'UN')
           ORDER BY visitors DESC, code ASC
           LIMIT 8`
        )
        .bind(blogId, since30mIso)
    ]);

    const summaryRes = batchResults[0] as { results?: Array<Record<string, unknown>> } | undefined;
    const pagesRes = batchResults[1] as { results?: Array<Record<string, unknown>> } | undefined;
    const refsRes = batchResults[2] as { results?: Array<Record<string, unknown>> } | undefined;
    const countriesRes = batchResults[3] as { results?: Array<Record<string, unknown>> } | undefined;

    const summaryRow = summaryRes?.results?.[0];
    return {
      activeVisitors: Number(summaryRow?.active_visitors ?? 0),
      pageViewsLast30m: Number(summaryRow?.page_views_30m ?? 0),
      topActivePages: (pagesRes?.results ?? []).map((r) => ({
        path: String(r.path || '/'),
        visitors: Number(r.visitors ?? 0)
      })),
      topReferrers: (refsRes?.results ?? []).map((r) => ({
        source: String(r.source || 'Direct / None'),
        visitors: Number(r.visitors ?? 0)
      })),
      countries: (countriesRes?.results ?? []).map((r) => ({
        country: String(r.country || 'Unknown'),
        code: String(r.code || 'UN'),
        visitors: Number(r.visitors ?? 0)
      }))
    };
  }

  async aggregateWebDailyMetrics(
    blogId: number,
    sinceIso: string,
    untilIso: string
  ): Promise<DailyMetricPoint[]> {
    await this.ensureReady();
    const res = await this.db
      .prepare(
        `SELECT
           substr(created_at, 1, 10) AS date,
           COALESCE(SUM(CASE WHEN event_type IN ('pageview', 'session') THEN 1 ELSE 0 END), 0) AS impressions,
           COUNT(DISTINCT visitor_id) AS reach,
           COUNT(DISTINCT visitor_id) AS followers,
           COALESCE(SUM(CASE WHEN event_type = 'smartlink_click' OR instr(lower(event_name), 'click') > 0 OR event_type = 'event' THEN 1 ELSE 0 END), 0) AS interactions,
           COALESCE(SUM(CASE WHEN event_type = 'smartlink_click' OR instr(lower(event_name), 'click') > 0 THEN 1 ELSE 0 END), 0) AS clicks
         FROM web_events
         WHERE blog_id = ? AND created_at >= ? AND created_at <= ?
         GROUP BY substr(created_at, 1, 10)
         ORDER BY date ASC`
      )
      .bind(blogId, sinceIso, untilIso)
      .all<Record<string, unknown>>();

    return res.results.map((r) => ({
      date: String(r.date),
      impressions: Number(r.impressions ?? 0),
      reach: Number(r.reach ?? 0),
      followers: Number(r.followers ?? 0),
      interactions: Number(r.interactions ?? 0),
      clicks: Number(r.clicks ?? 0)
    }));
  }

  async listRecentBrandEvents(blogIds: number[], limit = 15): Promise<WebEventRow[]> {
    await this.ensureReady();
    if (blogIds.length === 0) return [];
    const placeholders = blogIds.map(() => '?').join(', ');
    const res = await this.db
      .prepare(
        `SELECT * FROM web_events WHERE blog_id IN (${placeholders}) ORDER BY created_at DESC LIMIT ?`
      )
      .bind(...blogIds, limit)
      .all<Record<string, unknown>>();
    return res.results.map(mapWebEventRow);
  }

  async countUniqueVisitorsSince(blogId: number, sinceIso: string): Promise<number> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT COUNT(DISTINCT visitor_id) as cnt FROM web_events WHERE blog_id = ? AND created_at >= ?`
      )
      .bind(blogId, sinceIso)
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  }

  async listVisitorEvents(blogIds: number[], visitorId: string, limit = 50): Promise<WebEventRow[]> {
    await this.ensureReady();
    if (blogIds.length === 0) return [];
    const placeholders = blogIds.map(() => '?').join(', ');
    const res = await this.db
      .prepare(
        `SELECT * FROM web_events WHERE visitor_id = ? AND blog_id IN (${placeholders}) ORDER BY created_at DESC LIMIT ?`
      )
      .bind(visitorId, ...blogIds, limit)
      .all<Record<string, unknown>>();
    return res.results.map(mapWebEventRow);
  }

  async saveOAuthState(row: OAuthStateRow): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO oauth_states (state, user_id, blog_id, network, code_verifier, redirect_origin, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        row.state,
        row.userId,
        row.blogId,
        row.network,
        row.codeVerifier,
        row.redirectOrigin,
        row.createdAt
      )
      .run();
  }

  async consumeOAuthState(state: string): Promise<OAuthStateRow | null> {
    await this.ensureReady();
    const cutoffIso = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const row = await this.db
      .prepare(
        `DELETE FROM oauth_states
         WHERE state = ? AND created_at > ?
         RETURNING state, user_id, blog_id, network, code_verifier, redirect_origin, created_at`
      )
      .bind(state, cutoffIso)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      state: String(row.state),
      userId: Number(row.user_id),
      blogId: Number(row.blog_id),
      network: String(row.network) as NetworkKey,
      codeVerifier: row.code_verifier ? String(row.code_verifier) : null,
      redirectOrigin: String(row.redirect_origin),
      createdAt: String(row.created_at)
    };
  }

  async saveOAuthCredential(row: OAuthCredentialRow): Promise<void> {
    await this.ensureReady();
    const storedAccessToken = await encryptAtRest(row.accessToken, this.encryptionKey, {
      requireKey: this.requireEncryptionKey
    });
    const storedRefreshToken = row.refreshToken
      ? await encryptAtRest(row.refreshToken, this.encryptionKey, {
          requireKey: this.requireEncryptionKey
        })
      : null;
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO oauth_credentials (
          blog_id, user_id, network, access_token, refresh_token, expires_at, account_id, account_handle, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        row.blogId,
        row.userId,
        row.network,
        storedAccessToken,
        storedRefreshToken,
        row.expiresAt,
        row.accountId,
        row.accountHandle,
        row.updatedAt
      )
      .run();
  }

  async getOAuthCredential(blogId: number, network: NetworkKey): Promise<OAuthCredentialRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM oauth_credentials WHERE blog_id = ? AND network = ?')
      .bind(blogId, network)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const accessToken = await decryptAtRest(String(row.access_token), this.encryptionKey);
    const refreshToken = row.refresh_token
      ? await decryptAtRest(String(row.refresh_token), this.encryptionKey)
      : null;
    return {
      blogId: Number(row.blog_id),
      userId: Number(row.user_id),
      network: String(row.network) as NetworkKey,
      accessToken,
      refreshToken,
      expiresAt: row.expires_at ? String(row.expires_at) : null,
      accountId: row.account_id ? String(row.account_id) : null,
      accountHandle: row.account_handle ? String(row.account_handle) : null,
      updatedAt: String(row.updated_at)
    };
  }

  async listOAuthCredentialsByBlog(blogId: number): Promise<OAuthCredentialRow[]> {
    await this.ensureReady();
    const res = await this.db
      .prepare('SELECT * FROM oauth_credentials WHERE blog_id = ?')
      .bind(blogId)
      .all<Record<string, unknown>>();
    return Promise.all(
      res.results.map(async (row) => {
        const accessToken = await decryptAtRest(String(row.access_token), this.encryptionKey);
        const refreshToken = row.refresh_token
          ? await decryptAtRest(String(row.refresh_token), this.encryptionKey)
          : null;
        return {
          blogId: Number(row.blog_id),
          userId: Number(row.user_id),
          network: String(row.network) as NetworkKey,
          accessToken,
          refreshToken,
          expiresAt: row.expires_at ? String(row.expires_at) : null,
          accountId: row.account_id ? String(row.account_id) : null,
          accountHandle: row.account_handle ? String(row.account_handle) : null,
          updatedAt: String(row.updated_at)
        };
      })
    );
  }

  async deleteOAuthCredential(blogId: number, network: NetworkKey): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare('DELETE FROM oauth_credentials WHERE blog_id = ? AND network = ?')
      .bind(blogId, network)
      .run();
  }

  async findOAuthCredentialByAccountId(
    network: NetworkKey,
    accountId: string
  ): Promise<OAuthCredentialRow | null> {
    await this.ensureReady();
    const cleanId = accountId.trim();
    if (!cleanId) return null;
    const row = await this.db
      .prepare('SELECT * FROM oauth_credentials WHERE network = ? AND account_id = ? LIMIT 1')
      .bind(network, cleanId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const accessToken = await decryptAtRest(String(row.access_token), this.encryptionKey);
    const refreshToken = row.refresh_token
      ? await decryptAtRest(String(row.refresh_token), this.encryptionKey)
      : null;
    return {
      blogId: Number(row.blog_id),
      userId: Number(row.user_id),
      network: String(row.network) as NetworkKey,
      accessToken,
      refreshToken,
      expiresAt: row.expires_at ? String(row.expires_at) : null,
      accountId: row.account_id ? String(row.account_id) : null,
      accountHandle: row.account_handle ? String(row.account_handle) : null,
      updatedAt: String(row.updated_at)
    };
  }

  async listDueScheduledPosts(
    nowIso: string,
    options?: { onlyUserId?: number; staleSeconds?: number; limit?: number }
  ): Promise<ScheduledPostIndexRow[]> {
    await this.ensureReady();
    const staleSeconds = options?.staleSeconds ?? 120;
    const staleIso = new Date(Date.parse(nowIso) - staleSeconds * 1000).toISOString();
    const limit = Math.max(1, Math.min(200, options?.limit ?? 50));

    const res =
      typeof options?.onlyUserId === 'number'
        ? await this.db
            .prepare(
              `SELECT post_id, user_id, blog_id, scheduled_at, status, claimed_at
               FROM scheduled_posts
               WHERE user_id = ?
                 AND scheduled_at <= ?
                 AND (status = 'SCHEDULED' OR (status = 'PUBLISHING' AND claimed_at <= ?))
               ORDER BY scheduled_at ASC
               LIMIT ?`
            )
            .bind(options.onlyUserId, nowIso, staleIso, limit)
            .all<Record<string, unknown>>()
        : await this.db
            .prepare(
              `SELECT post_id, user_id, blog_id, scheduled_at, status, claimed_at
               FROM scheduled_posts
               WHERE scheduled_at <= ?
                 AND (status = 'SCHEDULED' OR (status = 'PUBLISHING' AND claimed_at <= ?))
               ORDER BY scheduled_at ASC
               LIMIT ?`
            )
            .bind(nowIso, staleIso, limit)
            .all<Record<string, unknown>>();

    return res.results.map((r) => ({
      postId: String(r.post_id),
      userId: Number(r.user_id),
      blogId: Number(r.blog_id),
      scheduledAt: String(r.scheduled_at),
      status: String(r.status) as ScheduledPostIndexRow['status'],
      claimedAt: r.claimed_at ? String(r.claimed_at) : null
    }));
  }

  async claimScheduledPost(postId: string, staleSeconds = 120): Promise<string | null> {
    await this.ensureReady();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();
    const claimToken = randomToken('pub', 10);

    const results = await this.db.batch([
      this.db
        .prepare(
          `UPDATE scheduled_posts
           SET status = 'PUBLISHING', claimed_at = ?, claim_token = ?, updated_at = ?
           WHERE post_id = ?
             AND (status = 'SCHEDULED' OR (status = 'PUBLISHING' AND claimed_at <= ?))`
        )
        .bind(nowIso, claimToken, nowIso, postId, staleIso),
      this.db
        .prepare('SELECT claim_token FROM scheduled_posts WHERE post_id = ?')
        .bind(postId)
    ]);

    const checkRes = results[1] as { results?: Array<{ claim_token?: string }> } | undefined;
    return String(checkRes?.results?.[0]?.claim_token || '') === claimToken ? claimToken : null;
  }

  async claimManualPostPublish(params: {
    postId: string;
    userId: number;
    blogId: number;
    scheduledAt: string;
    staleSeconds?: number;
  }): Promise<string | null> {
    await this.ensureReady();
    const staleSeconds = params.staleSeconds ?? 120;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();
    const claimToken = randomToken('pub', 10);

    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT OR IGNORE INTO scheduled_posts (
             post_id, user_id, blog_id, scheduled_at, status, claimed_at, claim_token, updated_at
           ) VALUES (?, ?, ?, ?, 'FAILED', NULL, NULL, ?)`
        )
        .bind(params.postId, params.userId, params.blogId, params.scheduledAt, nowIso),
      this.db
        .prepare(
          `UPDATE scheduled_posts
           SET status = 'PUBLISHING', claimed_at = ?, claim_token = ?, updated_at = ?
           WHERE post_id = ?
             AND status != 'PUBLISHED'
             AND (status != 'PUBLISHING' OR claimed_at <= ?)`
        )
        .bind(nowIso, claimToken, nowIso, params.postId, staleIso),
      this.db
        .prepare('SELECT claim_token FROM scheduled_posts WHERE post_id = ?')
        .bind(params.postId)
    ]);

    const checkRes = results[2] as { results?: Array<{ claim_token?: string }> } | undefined;
    return String(checkRes?.results?.[0]?.claim_token || '') === claimToken ? claimToken : null;
  }

  async finalizeScheduledPost(
    postId: string,
    claimToken: string,
    finalStatus: 'PUBLISHED' | 'FAILED'
  ): Promise<void> {
    await this.ensureReady();
    const nowIso = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE scheduled_posts
         SET status = ?, claim_token = NULL, updated_at = ?
         WHERE post_id = ? AND claim_token = ?`
      )
      .bind(finalStatus, nowIso, postId, claimToken)
      .run();
  }

  async listDueAutoLists(
    nowIso: string,
    options?: { onlyUserId?: number; limit?: number }
  ): Promise<AutoListScheduleIndexRow[]> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
    const res =
      typeof options?.onlyUserId === 'number'
        ? await this.db
            .prepare(
              `SELECT autolist_id, user_id, blog_id, next_run_at
               FROM autolist_schedules
               WHERE user_id = ? AND active = 1 AND next_run_at <= ?
               ORDER BY next_run_at ASC
               LIMIT ?`
            )
            .bind(options.onlyUserId, nowIso, limit)
            .all<Record<string, unknown>>()
        : await this.db
            .prepare(
              `SELECT autolist_id, user_id, blog_id, next_run_at
               FROM autolist_schedules
               WHERE active = 1 AND next_run_at <= ?
               ORDER BY next_run_at ASC
               LIMIT ?`
            )
            .bind(nowIso, limit)
            .all<Record<string, unknown>>();

    return res.results.map((r) => ({
      autolistId: String(r.autolist_id),
      userId: Number(r.user_id),
      blogId: Number(r.blog_id),
      nextRunAt: String(r.next_run_at)
    }));
  }

  async listExpiredPlanUserIds(nowIso: string, onlyUserId?: number): Promise<number[]> {
    await this.ensureReady();
    const res =
      typeof onlyUserId === 'number'
        ? await this.db
            .prepare('SELECT user_id FROM user_plan_expiries WHERE user_id = ? AND expires_at <= ?')
            .bind(onlyUserId, nowIso)
            .all<{ user_id: number }>()
        : await this.db
            .prepare('SELECT user_id FROM user_plan_expiries WHERE expires_at <= ? LIMIT 100')
            .bind(nowIso)
            .all<{ user_id: number }>();
    return res.results.map((r) => Number(r.user_id));
  }

  async claimWebhookEvent(
    eventKey: string,
    network: NetworkKey,
    blogId: number,
    staleSeconds = 60
  ): Promise<boolean> {
    await this.ensureReady();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();

    const results = await this.db.batch([
      this.db
        .prepare(
          `DELETE FROM processed_webhook_events
           WHERE event_key = ?
             AND received_at <= ?
             AND NOT EXISTS (SELECT 1 FROM webhook_event_completions WHERE event_key = ?)`
        )
        .bind(eventKey, staleIso, eventKey),
      this.db
        .prepare(
          `INSERT INTO processed_webhook_events (event_key, network, blog_id, received_at)
           SELECT ?, ?, ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM webhook_event_completions WHERE event_key = ?)
           ON CONFLICT(event_key) DO NOTHING
           RETURNING event_key`
        )
        .bind(eventKey, network, blogId, nowIso, eventKey)
    ]);

    const insertRes = results[1] as { results?: Array<{ event_key?: string }> } | undefined;
    return Boolean(insertRes?.results?.[0]?.event_key);
  }

  async completeWebhookEvent(eventKey: string): Promise<void> {
    await this.ensureReady();
    const nowIso = new Date().toISOString();
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO webhook_event_completions (event_key, completed_at)
         VALUES (?, ?)`
      )
      .bind(eventKey, nowIso)
      .run();
  }

  async releaseWebhookEvent(eventKey: string): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `DELETE FROM processed_webhook_events
         WHERE event_key = ?
           AND NOT EXISTS (SELECT 1 FROM webhook_event_completions WHERE event_key = ?)`
      )
      .bind(eventKey, eventKey)
      .run();
  }

  async grantBrandMemberships(rows: BrandMembershipRow[]): Promise<void> {
    await this.ensureReady();
    if (rows.length === 0) return;
    await this.db.batch(
      rows.map((r) =>
        this.db
          .prepare(
            `INSERT INTO brand_memberships (user_id, owner_user_id, blog_id, role, created_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(user_id, blog_id) DO UPDATE SET
               owner_user_id = excluded.owner_user_id,
               role = excluded.role`
          )
          .bind(r.userId, r.ownerUserId, r.blogId, r.role, r.createdAt)
      )
    );
  }

  async listBrandMembershipsForUser(userId: number): Promise<BrandMembershipRow[]> {
    await this.ensureReady();
    const res = await this.db
      .prepare(
        `SELECT user_id, owner_user_id, blog_id, role, created_at
         FROM brand_memberships
         WHERE user_id = ?
         ORDER BY created_at ASC`
      )
      .bind(userId)
      .all<Record<string, unknown>>();
    return res.results.map((r) => ({
      userId: Number(r.user_id),
      ownerUserId: Number(r.owner_user_id),
      blogId: Number(r.blog_id),
      role: String(r.role) as TeamMember['role'],
      createdAt: String(r.created_at)
    }));
  }

  async getBrandMembership(userId: number, blogId: number): Promise<BrandMembershipRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT user_id, owner_user_id, blog_id, role, created_at
         FROM brand_memberships
         WHERE user_id = ? AND blog_id = ?`
      )
      .bind(userId, blogId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      userId: Number(row.user_id),
      ownerUserId: Number(row.owner_user_id),
      blogId: Number(row.blog_id),
      role: String(row.role) as TeamMember['role'],
      createdAt: String(row.created_at)
    };
  }

  async revokeBrandMembershipsByOwnerAndUser(ownerUserId: number, userId: number): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare('DELETE FROM brand_memberships WHERE owner_user_id = ? AND user_id = ?')
      .bind(ownerUserId, userId)
      .run();
  }

  async saveMediaAsset(row: MediaAssetRow): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO media_assets (
          id, user_id, blog_id, r2_key, mime_type, size_bytes, filename, data_base64, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        row.id,
        row.userId,
        row.blogId,
        row.r2Key,
        row.mimeType,
        row.sizeBytes,
        row.filename,
        row.dataBase64,
        row.createdAt
      )
      .run();
  }

  async getMediaAsset(id: string): Promise<MediaAssetRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM media_assets WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      id: String(row.id),
      userId: Number(row.user_id),
      blogId: Number(row.blog_id),
      r2Key: String(row.r2_key),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      filename: String(row.filename),
      dataBase64: row.data_base64 ? String(row.data_base64) : null,
      createdAt: String(row.created_at)
    };
  }

  async listMediaAssets(blogId: number) {
    await this.ensureReady();
    const res = await this.db
      .prepare(
        'SELECT id, user_id, blog_id, r2_key, mime_type, size_bytes, filename, created_at FROM media_assets WHERE blog_id = ? ORDER BY created_at DESC LIMIT 100'
      )
      .bind(blogId)
      .all<Record<string, unknown>>();
    return res.results.map((row) => ({
      id: String(row.id),
      userId: Number(row.user_id),
      blogId: Number(row.blog_id),
      r2Key: String(row.r2_key),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      filename: String(row.filename),
      createdAt: String(row.created_at)
    }));
  }

  async savePaymentOrder(row: PaymentOrderRow): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO payment_orders (
          order_id, user_id, plan, amount_idr, amount_usd, provider, provider_ref, checkout_url, status, coupon_code, created_at, paid_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        row.orderId,
        row.userId,
        row.plan,
        row.amountIdr,
        row.amountUsd,
        row.provider,
        row.providerRef,
        row.checkoutUrl,
        row.status,
        row.couponCode,
        row.createdAt,
        row.paidAt
      )
      .run();
  }

  async getPaymentOrder(orderId: string): Promise<PaymentOrderRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM payment_orders WHERE order_id = ?')
      .bind(orderId)
      .first<Record<string, unknown>>();
    return row ? mapPaymentRow(row) : null;
  }

  async listUserPaymentOrders(userId: number): Promise<PaymentOrderRow[]> {
    await this.ensureReady();
    const res = await this.db
      .prepare('SELECT * FROM payment_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
      .bind(userId)
      .all<Record<string, unknown>>();
    return res.results.map(mapPaymentRow);
  }

  async claimPaymentOrderFulfillment(
    orderId: string,
    staleSeconds = 60
  ): Promise<'claimed' | 'already_paid' | 'in_progress' | 'not_found'> {
    await this.ensureReady();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();
    const claimToken = randomToken('clm', 10);

    const results = await this.db.batch([
      this.db
        .prepare('DELETE FROM billing_fulfillment_locks WHERE order_id = ? AND claimed_at <= ?')
        .bind(orderId, staleIso),
      this.db
        .prepare(
          `INSERT OR IGNORE INTO billing_fulfillment_locks (order_id, claim_token, claimed_at)
           SELECT order_id, ?, ?
           FROM payment_orders
           WHERE order_id = ? AND status != 'PAID'`
        )
        .bind(claimToken, nowIso, orderId),
      this.db.prepare('SELECT status FROM payment_orders WHERE order_id = ?').bind(orderId),
      this.db
        .prepare('SELECT claim_token FROM billing_fulfillment_locks WHERE order_id = ?')
        .bind(orderId)
    ]);

    const orderRes = results[2] as { results?: Array<{ status?: string }> } | undefined;
    const lockRes = results[3] as { results?: Array<{ claim_token?: string }> } | undefined;
    const orderRow = orderRes?.results?.[0];
    if (!orderRow) return 'not_found';
    if (String(orderRow.status) === 'PAID') return 'already_paid';
    if (String(lockRes?.results?.[0]?.claim_token || '') === claimToken) return 'claimed';
    return 'in_progress';
  }

  async completePaymentOrderFulfillment(orderId: string, paidAt: string): Promise<void> {
    await this.ensureReady();
    await this.db.batch([
      this.db
        .prepare("UPDATE payment_orders SET status = 'PAID', paid_at = ? WHERE order_id = ?")
        .bind(paidAt, orderId),
      this.db.prepare('DELETE FROM billing_fulfillment_locks WHERE order_id = ?').bind(orderId)
    ]);
  }

  async releasePaymentOrderFulfillment(orderId: string): Promise<void> {
    await this.ensureReady();
    await this.db.prepare('DELETE FROM billing_fulfillment_locks WHERE order_id = ?').bind(orderId).run();
  }

  async reserveCouponRedemption(params: {
    code: string;
    orderId: string;
    userId: number;
    maxRedemptions: number;
  }): Promise<{ reserved: boolean; count: number }> {
    await this.ensureReady();
    const normalized = params.code.trim().toUpperCase();
    const nowIso = new Date().toISOString();
    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT OR IGNORE INTO coupon_redemptions (order_id, coupon_code, user_id, created_at)
           SELECT ?, ?, ?, ?
           WHERE (SELECT COUNT(*) FROM coupon_redemptions WHERE coupon_code = ?) < ?`
        )
        .bind(params.orderId, normalized, params.userId, nowIso, normalized, params.maxRedemptions),
      this.db
        .prepare('SELECT order_id FROM coupon_redemptions WHERE order_id = ?')
        .bind(params.orderId),
      this.db
        .prepare('SELECT COUNT(*) AS cnt FROM coupon_redemptions WHERE coupon_code = ?')
        .bind(normalized)
    ]);
    const ownRes = results[1] as { results?: Array<{ order_id?: string }> } | undefined;
    const cntRes = results[2] as { results?: Array<{ cnt?: number }> } | undefined;
    return {
      reserved: Boolean(ownRes?.results?.[0]?.order_id),
      count: Number(cntRes?.results?.[0]?.cnt ?? 0)
    };
  }

  async releaseCouponRedemption(orderId: string): Promise<void> {
    await this.ensureReady();
    await this.db.prepare('DELETE FROM coupon_redemptions WHERE order_id = ?').bind(orderId).run();
  }

  async countCouponRedemptions(code: string): Promise<number> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT COUNT(*) AS cnt FROM coupon_redemptions WHERE coupon_code = ?')
      .bind(code.trim().toUpperCase())
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  }

  async recordInvoice(invoice: InvoiceItem): Promise<void> {
    await this.ensureReady();
    const nowIso = new Date().toISOString();
    const orderId =
      invoice.orderId ?? (invoice.id.startsWith('INV-') ? invoice.id.slice(4) : null);
    await this.db
      .prepare(
        `INSERT INTO invoices (
           id, order_id, user_id, date, customer_email, plan, amount_usd, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`
      )
      .bind(
        invoice.id,
        orderId,
        invoice.userId ?? null,
        invoice.date || nowIso.slice(0, 10),
        invoice.customerEmail,
        invoice.plan,
        invoice.amountUsd,
        invoice.status === 'REFUNDED' ? 'REFUNDED' : 'PAID',
        invoice.createdAt || nowIso
      )
      .run();
  }

  async listInvoices(limit = 200): Promise<InvoiceItem[]> {
    await this.ensureReady();
    const safeLimit = Math.max(1, Math.min(500, limit));
    const res = await this.db
      .prepare(
        `SELECT id, order_id, user_id, date, customer_email, plan, amount_usd, status, created_at
         FROM invoices
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .bind(safeLimit)
      .all<Record<string, unknown>>();
    return res.results.map((r) => ({
      id: String(r.id),
      orderId: r.order_id ? String(r.order_id) : null,
      userId: r.user_id !== null && r.user_id !== undefined ? Number(r.user_id) : null,
      date: String(r.date),
      customerEmail: String(r.customer_email),
      plan: String(r.plan),
      amountUsd: Number(r.amount_usd),
      status: String(r.status) === 'REFUNDED' ? 'REFUNDED' : 'PAID',
      createdAt: String(r.created_at)
    }));
  }

  async getGlobalMeta(): Promise<PlatformGlobalMeta> {
    await this.ensureReady();
    const today = new Date().toISOString().slice(0, 10);
    const [row, counterRow, invoiceRows, couponCountsRes] = await Promise.all([
      this.db
        .prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
        .first<{ value_json: string }>(),
      this.db
        .prepare('SELECT count FROM daily_api_counters WHERE day = ?')
        .bind(today)
        .first<{ count: number }>(),
      this.listInvoices(200),
      this.db
        .prepare('SELECT coupon_code, COUNT(*) AS cnt FROM coupon_redemptions GROUP BY coupon_code')
        .all<{ coupon_code: string; cnt: number }>()
    ]);
    let meta: PlatformGlobalMeta;
    if (!row?.value_json) {
      meta = defaultGlobalMeta();
      await this.saveGlobalMeta(meta);
    } else {
      meta = { ...defaultGlobalMeta(), ...JSON.parse(row.value_json) };
    }
    if (meta.oauthAppConfig) {
      for (const provider of Object.keys(meta.oauthAppConfig) as OAuthAppProviderKey[]) {
        const pair = meta.oauthAppConfig[provider];
        if (pair?.clientSecret) {
          pair.clientSecret = await decryptAtRest(pair.clientSecret, this.encryptionKey);
        }
      }
    }
    const couponMap = new Map<string, number>();
    for (const c of couponCountsRes.results) {
      couponMap.set(String(c.coupon_code).toUpperCase(), Number(c.cnt));
    }
    for (const cpn of meta.coupons) {
      const liveCount = couponMap.get(cpn.code.toUpperCase());
      if (typeof liveCount === 'number' && liveCount > cpn.redemptions) {
        cpn.redemptions = liveCount;
      }
    }
    const mergedInvoices = [...invoiceRows];
    const seenIds = new Set(mergedInvoices.map((i) => i.id));
    for (const legacyInv of meta.invoices ?? []) {
      if (!legacyInv?.id || seenIds.has(legacyInv.id)) continue;
      seenIds.add(legacyInv.id);
      mergedInvoices.push(legacyInv);
    }
    meta.invoices = mergedInvoices;

    const prevDate = meta.apiCallsDate;
    meta.apiCallsDate = today;
    meta.apiCallsToday =
      counterRow !== null && counterRow !== undefined
        ? Number(counterRow.count)
        : prevDate === today
          ? Number(meta.apiCallsToday || 0)
          : 0;
    return meta;
  }

  async saveGlobalMeta(meta: PlatformGlobalMeta): Promise<void> {
    await this.ensureReady();
    const toStore: PlatformGlobalMeta = JSON.parse(JSON.stringify(meta));
    if (Array.isArray(toStore.invoices) && toStore.invoices.length > 0) {
      for (const inv of toStore.invoices) {
        if (inv?.id) {
          await this.recordInvoice(inv);
        }
      }
    }
    toStore.invoices = [];
    if (toStore.oauthAppConfig) {
      for (const provider of Object.keys(toStore.oauthAppConfig) as OAuthAppProviderKey[]) {
        const pair = toStore.oauthAppConfig[provider];
        if (pair?.clientSecret) {
          pair.clientSecret = await encryptAtRest(pair.clientSecret, this.encryptionKey, {
            requireKey: this.requireEncryptionKey
          });
        }
      }
    }
    await this.db
      .prepare("INSERT OR REPLACE INTO platform_meta (key, value_json) VALUES ('global', ?)")
      .bind(JSON.stringify(toStore))
      .run();
  }

  async incrementApiCallCounter(): Promise<number> {
    await this.ensureReady();
    const today = new Date().toISOString().slice(0, 10);
    const row = await this.db
      .prepare(
        `INSERT INTO daily_api_counters (day, count)
         VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET count = daily_api_counters.count + 1
         RETURNING count`
      )
      .bind(today)
      .first<{ count: number }>();
    return Number(row?.count ?? 1);
  }

  async checkRateLimit(
    bucketKey: string,
    maxHits: number,
    windowSeconds: number
  ): Promise<RateLimitResult> {
    await this.ensureReady();
    const nowMs = Date.now();
    const nextResetMs = nowMs + windowSeconds * 1000;
    const row = await this.db
      .prepare(
        `INSERT INTO rate_limits (bucket_key, count, reset_at)
         VALUES (?, 1, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET
           count = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
           reset_at = CASE WHEN rate_limits.reset_at <= ? THEN excluded.reset_at ELSE rate_limits.reset_at END
         RETURNING count, reset_at`
      )
      .bind(bucketKey, nextResetMs, nowMs, nowMs)
      .first<{ count: number; reset_at: number }>();

    const count = Number(row?.count ?? 1);
    const resetAtMs = Number(row?.reset_at ?? nextResetMs);
    return {
      allowed: count <= maxHits,
      remaining: Math.max(0, maxHits - count),
      resetAtMs
    };
  }

  async pruneExpiredRecords(webEventRetentionDays = 90): Promise<PruneSummary> {
    await this.ensureReady();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const oauthCutoffIso = new Date(nowMs - 3600 * 1000).toISOString();
    const webCutoffIso = new Date(nowMs - webEventRetentionDays * 86400 * 1000).toISOString();

    const [sCnt, prCnt, oaCnt, weCnt, rlCnt] = await Promise.all([
      this.db.prepare('SELECT COUNT(*) as c FROM sessions WHERE expires_at <= ?').bind(nowIso).first<{ c: number }>(),
      this.db
        .prepare('SELECT COUNT(*) as c FROM password_resets WHERE used = 1 OR expires_at <= ?')
        .bind(nowIso)
        .first<{ c: number }>(),
      this.db
        .prepare('SELECT COUNT(*) as c FROM oauth_states WHERE created_at <= ?')
        .bind(oauthCutoffIso)
        .first<{ c: number }>(),
      this.db
        .prepare('SELECT COUNT(*) as c FROM web_events WHERE created_at <= ?')
        .bind(webCutoffIso)
        .first<{ c: number }>(),
      this.db
        .prepare('SELECT COUNT(*) as c FROM rate_limits WHERE reset_at <= ?')
        .bind(nowMs)
        .first<{ c: number }>()
    ]);

    const thirtyDaysAgoIso = new Date(nowMs - 30 * 86400 * 1000).toISOString();
    await this.db.batch([
      this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(nowIso),
      this.db.prepare('DELETE FROM password_resets WHERE used = 1 OR expires_at <= ?').bind(nowIso),
      this.db.prepare('DELETE FROM oauth_states WHERE created_at <= ?').bind(oauthCutoffIso),
      this.db.prepare('DELETE FROM web_events WHERE created_at <= ?').bind(webCutoffIso),
      this.db.prepare('DELETE FROM rate_limits WHERE reset_at <= ?').bind(nowMs),
      this.db
        .prepare('DELETE FROM processed_webhook_events WHERE received_at <= ?')
        .bind(thirtyDaysAgoIso),
      this.db
        .prepare('DELETE FROM webhook_event_completions WHERE completed_at <= ?')
        .bind(thirtyDaysAgoIso),
      this.db
        .prepare(
          "DELETE FROM scheduled_posts WHERE status IN ('PUBLISHED', 'FAILED') AND updated_at <= ?"
        )
        .bind(thirtyDaysAgoIso)
    ]);

    return {
      deletedSessions: Number(sCnt?.c ?? 0),
      deletedPasswordResets: Number(prCnt?.c ?? 0),
      deletedOAuthStates: Number(oaCnt?.c ?? 0),
      deletedWebEvents: Number(weCnt?.c ?? 0),
      deletedRateLimits: Number(rlCnt?.c ?? 0)
    };
  }
}

function mapWebEventRow(r: Record<string, unknown>): WebEventRow {
  return {
    id: String(r.id),
    blogId: Number(r.blog_id),
    visitorId: String(r.visitor_id),
    sessionId: String(r.session_id),
    eventType: String(r.event_type) as WebEventRow['eventType'],
    path: String(r.path),
    eventName: String(r.event_name),
    utmSource: r.utm_source ? String(r.utm_source) : null,
    utmMedium: r.utm_medium ? String(r.utm_medium) : null,
    referrer: r.referrer ? String(r.referrer) : null,
    countryCode: r.country_code ? String(r.country_code) : null,
    countryName: r.country_name ? String(r.country_name) : null,
    createdAt: String(r.created_at)
  };
}

function mapPaymentRow(r: Record<string, unknown>): PaymentOrderRow {
  return {
    orderId: String(r.order_id),
    userId: Number(r.user_id),
    plan: String(r.plan) as PaymentOrderRow['plan'],
    amountIdr: Number(r.amount_idr),
    amountUsd: Number(r.amount_usd),
    provider: String(r.provider) as PaymentOrderRow['provider'],
    providerRef: r.provider_ref ? String(r.provider_ref) : null,
    checkoutUrl: r.checkout_url ? String(r.checkout_url) : null,
    status: String(r.status) as PaymentOrderRow['status'],
    couponCode: r.coupon_code ? String(r.coupon_code) : null,
    createdAt: String(r.created_at),
    paidAt: r.paid_at ? String(r.paid_at) : null
  };
}
