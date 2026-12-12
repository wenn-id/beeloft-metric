import { randomToken } from './security/crypto.js';
import type {
  BeeloftDatabase,
  Brand,
  BrandConnection,
  FlowTemplate,
  NetworkKey,
  ReportTemplate,
  UserAccountRow,
  UserProfile
} from './types.js';

export const NETWORK_CATALOG: Array<{
  network: NetworkKey;
  label: string;
  category: BrandConnection['category'];
}> = [
  { network: 'web', label: 'Website & Blog', category: 'websites' },
  { network: 'instagram', label: 'Instagram', category: 'social' },
  { network: 'facebook', label: 'Facebook Page', category: 'social' },
  { network: 'tiktok', label: 'TikTok', category: 'social' },
  { network: 'youtube', label: 'YouTube', category: 'social' },
  { network: 'linkedin', label: 'LinkedIn', category: 'social' },
  { network: 'twitter', label: 'X (Twitter)', category: 'social' },
  { network: 'pinterest', label: 'Pinterest', category: 'social' },
  { network: 'threads', label: 'Threads', category: 'social' },
  { network: 'bluesky', label: 'Bluesky', category: 'social' },
  { network: 'twitch', label: 'Twitch', category: 'social' },
  { network: 'telegram', label: 'Telegram', category: 'social' },
  { network: 'discord', label: 'Discord', category: 'social' },
  { network: 'gmb', label: 'Google Business Profile', category: 'business' },
  { network: 'metaAds', label: 'Meta Ads', category: 'advertising' },
  { network: 'googleAds', label: 'Google Ads', category: 'advertising' },
  { network: 'tiktokAds', label: 'TikTok Ads', category: 'advertising' }
];

export function isNetworkKey(value: unknown): value is NetworkKey {
  return NETWORK_CATALOG.some((item) => item.network === value);
}

export function buildConnectionMap(
  connectedOverrides: Partial<Record<NetworkKey, string>>
): Record<NetworkKey, BrandConnection> {
  const map = Object.create(null) as Record<NetworkKey, BrandConnection>;
  const now = new Date().toISOString();
  for (const item of NETWORK_CATALOG) {
    const handle = connectedOverrides[item.network] ?? null;
    map[item.network] = {
      network: item.network,
      label: item.label,
      category: item.category,
      connected: Boolean(handle),
      accountId: handle ? `${item.network}-${handle.replace(/[^a-zA-Z0-9]/g, '')}` : null,
      accountHandle: handle,
      lastSync: handle ? now : null
    };
  }
  return map;
}

/** Backfills newly added NETWORK_CATALOG keys (e.g. telegram, discord) onto legacy D1 brand rows. */
export function ensureBrandConnectionMap(brand: Brand): Record<NetworkKey, BrandConnection> {
  if (!brand.connections) {
    brand.connections = buildConnectionMap({});
    return brand.connections;
  }
  if (Object.getPrototypeOf(brand.connections) !== null) {
    brand.connections = Object.assign(Object.create(null), brand.connections);
  }
  for (const item of NETWORK_CATALOG) {
    if (!brand.connections[item.network]) {
      brand.connections[item.network] = {
        network: item.network,
        label: item.label,
        category: item.category,
        connected: false,
        accountId: null,
        accountHandle: null,
        lastSync: null
      };
    }
  }
  return brand.connections;
}

export const NEW_USER_TRIAL_DAYS = 14;
export const NEW_USER_TRIAL_PLAN: UserProfile['plan'] = 'ADVANCED';
export const UNLIMITED_BRAND_LIMIT = 999_999;

export interface PlanQuotaSpec {
  id: UserProfile['plan'];
  label: string;
  brandLimit: number;
  monthlyScheduledPostLimit: number | null;
  priceIdr: number;
  priceUsd: number;
  allowPptxExport: boolean;
  allowWhiteLabel: boolean;
}

export const PLAN_QUOTAS: Record<UserProfile['plan'], PlanQuotaSpec> = {
  FREE: {
    id: 'FREE',
    label: 'Free',
    brandLimit: 1,
    monthlyScheduledPostLimit: 20,
    priceIdr: 0,
    priceUsd: 0,
    allowPptxExport: false,
    allowWhiteLabel: false
  },
  STARTER: {
    id: 'STARTER',
    label: 'Creator',
    brandLimit: 2,
    monthlyScheduledPostLimit: null,
    priceIdr: 49_000,
    priceUsd: 5,
    allowPptxExport: false,
    allowWhiteLabel: false
  },
  ADVANCED: {
    id: 'ADVANCED',
    label: 'Growth',
    brandLimit: 8,
    monthlyScheduledPostLimit: null,
    priceIdr: 199_000,
    priceUsd: 19,
    allowPptxExport: false,
    allowWhiteLabel: false
  },
  ENTERPRISE_CUSTOM: {
    id: 'ENTERPRISE_CUSTOM',
    label: 'Agency',
    brandLimit: 30,
    monthlyScheduledPostLimit: null,
    priceIdr: 649_000,
    priceUsd: 59,
    allowPptxExport: false,
    allowWhiteLabel: true
  }
};

export const SYSTEM_REPORT_TEMPLATES: ReportTemplate[] = [
  {
    id: 'tpl-monthly',
    name: 'Monthly Cross-Channel Performance',
    description: 'Executive summary of reach, impressions, follower growth, and top posts across connected channels.',
    kind: 'system',
    sections: ['Brand Summary KPIs', 'Daily Evolution Curve', 'Top Performing Posts', 'Channel Breakdown']
  },
  {
    id: 'tpl-ads-roi',
    name: 'Paid Campaigns & Attribution Review',
    description:
      'Spend, clicks, revenue and ROAS per currency for imported campaigns measured over exactly the report dates. Ad groups, SmartLink clicks and web attribution are not part of the PDF yet.',
    kind: 'system',
    sections: ['Campaign Spend & ROAS', 'Ad Groups & Keywords', 'SmartLink Clicks', 'Web Attribution']
  }
];

export const SYSTEM_FLOW_TEMPLATES: FlowTemplate[] = [
  {
    id: 'ftpl-keyword-guide',
    name: 'Keyword Resource Delivery',
    description: 'Reply publicly to comments containing a trigger keyword and send the resource URL via DM.',
    network: 'instagram',
    commentTrigger: 'withKeywords',
    keywords: ['GUIDE', 'INFO', 'LINK'],
    publicReplies: ['Sent to your DM, check your inbox.', 'Just messaged you the link.'],
    dmText: 'Thanks for commenting. Here is the direct link you requested:',
    buttonText: 'Open resource'
  },
  {
    id: 'ftpl-launch-waitlist',
    name: 'Product Launch Registration DM',
    description: 'Automatically DM anyone commenting on release announcements with your registration SmartLink.',
    network: 'instagram',
    commentTrigger: 'withKeywords',
    keywords: ['JOIN', 'ACCESS'],
    publicReplies: ['Details are in your inbox.'],
    dmText: 'Welcome aboard. Tap below to complete your registration:',
    buttonText: 'Register now'
  }
];

export function createBrandRecord(params: {
  blogId: number;
  userId: number;
  name: string;
  timezone?: string;
  currency?: string;
}): Brand {
  const cleanName = params.name.trim() || 'Primary Workspace';
  return {
    blogId: params.blogId,
    userId: params.userId,
    name: cleanName,
    timezone: params.timezone || 'Asia/Jakarta',
    currency: params.currency || 'IDR',
    isSample: false,
    trackingKey: randomToken('bm_trk', 12),
    websiteDomain: '',
    engagementRatioMode: 'REACH',
    tags: [],
    whiteLabel: {
      enabled: false,
      logoText: cleanName,
      primaryColor: '#5d2a1a',
      footerNote: ''
    },
    aiConfig: {
      tone: 'Clear, direct, practitioner-focused',
      targetAudience: '',
      brandVoice: '',
      bannedWords: ''
    },
    integrations: {
      canva: false,
      googleDrive: false,
      slack: false,
      zapier: false,
      adobeExpress: false,
      lookerStudio: false
    },
    connections: buildConnectionMap({})
  };
}

export function createCleanUserWorkspace(params: {
  userId: number;
  blogId: number;
  email: string;
  name: string;
  apiToken: string;
  plan?: UserProfile['plan'];
  startTrial?: boolean;
  isAdmin?: boolean;
  emailVerified?: boolean;
  origin?: string;
}): BeeloftDatabase {
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const useTrial = !params.isAdmin && params.startTrial !== false;
  const plan: UserProfile['plan'] = params.isAdmin
    ? 'ENTERPRISE_CUSTOM'
    : useTrial
      ? NEW_USER_TRIAL_PLAN
      : params.plan || 'FREE';
  const trialEndsAt = useTrial
    ? new Date(nowMs + NEW_USER_TRIAL_DAYS * 86400000).toISOString()
    : null;
  const validUntil = params.isAdmin
    ? '2099-12-31T23:59:59.000Z'
    : (trialEndsAt ?? new Date(nowMs + 365 * 86400000).toISOString());
  const quota = PLAN_QUOTAS[plan];
  const effectiveBrandLimit = params.isAdmin ? UNLIMITED_BRAND_LIMIT : quota.brandLimit;
  const baseOrigin = (params.origin || 'https://voution.com').replace(/\/+$/, '');
  const brandName = `${params.name.trim() || 'My'} Workspace`;
  const primaryBrand = createBrandRecord({
    blogId: params.blogId,
    userId: params.userId,
    name: brandName,
    timezone: 'Asia/Jakarta',
    currency: 'IDR'
  });

  const referralCode = `BM${params.userId}`;
  const authorities = ['ROLE_USER'];
  if (plan === 'ENTERPRISE_CUSTOM') authorities.push('ROLE_ENTERPRISE');
  if (params.isAdmin) authorities.push('ROLE_ADMIN');

  return {
    user: {
      userId: params.userId,
      email: params.email.trim().toLowerCase(),
      name: params.name.trim(),
      passwordHash: 'redacted',
      registered: now,
      trialUsed: useTrial,
      trialDays: NEW_USER_TRIAL_DAYS,
      trialActive: useTrial,
      trialEndsAt,
      trialDaysRemaining: useTrial ? NEW_USER_TRIAL_DAYS : 0,
      plan,
      status: 'ACTIVE',
      emailVerified: Boolean(params.emailVerified || params.isAdmin),
      role: params.isAdmin ? 'ADMIN' : 'USER',
      validUntil,
      brandLimit: effectiveBrandLimit,
      apiToken: params.apiToken,
      totpEnabled: false,
      approvedMcpScopes: ['mcp:evolution:read', 'mcp:planner:write', 'mcp:reports:read'],
      features: {
        HIDE_HASHTAG_TRACKER: false,
        ENABLE_AI_TEXT: true,
        ENABLE_STUDIO: true,
        ENABLE_FLOWS: true,
        ENABLE_BACKOFFICE: Boolean(params.isAdmin)
      },
      authorities
    },
    brands: [primaryBrand],
    metricsSeries: {},
    topPosts: [],
    hashtags: [],
    competitors: [],
    systemTemplates: SYSTEM_REPORT_TEMPLATES,
    customTemplates: [],
    reportsHistory: [],
    studioReports: [],
    campaignsDashboard: [],
    inboxThreads: [],
    plannerPosts: [],
    deletedPosts: [],
    libraryPosts: [],
    flows: [],
    flowTemplates: SYSTEM_FLOW_TEMPLATES,
    reviewTasks: [],
    autolists: [],
    smartLinks: [],
    adCampaigns: [],
    adGroups: [],
    adCreatives: [],
    adKeywords: [],
    adRecommendations: [],
    teamMembers: [
      {
        id: `tm-owner-${params.userId}`,
        name: params.name.trim(),
        email: params.email.trim().toLowerCase(),
        role: 'OWNER',
        kind: 'user',
        assignedBrands: [params.blogId],
        status: 'ACTIVE'
      }
    ],
    agencySettings: {
      id: `org-${params.userId}`,
      organizationName: brandName,
      customDomain: 'voution.com',
      defaultLocale: 'id',
      smtpHost: '',
      smtpPort: 587,
      smtpUser: '',
      senderEmail: params.email.trim().toLowerCase(),
      lastTestStatus: null
    },
    affiliation: {
      referralCode,
      referralUrl: `${baseOrigin}/register?ref=${referralCode}`,
      payoutEmail: params.email.trim().toLowerCase(),
      commissionRatePct: 20,
      clicks: 0,
      signups: 0,
      paidConversions: 0,
      pendingCommissionUsd: 0,
      paidCommissionUsd: 0,
      payouts: []
    },
    coupons: [],
    invoices: [],
    attributionEvents: [],
    notifications: [
      {
        id: `ntf-welcome-${params.userId}`,
        title: params.isAdmin
          ? 'Unlimited Owner Workspace Active'
          : useTrial
            ? '14-day Growth free trial active'
            : 'Workspace ready on Voution',
        body: params.isAdmin
          ? 'All Voution features, brands, scheduled posts, PDF reports, White Label branding, and Operator Backoffice are permanently unlocked without limits.'
          : useTrial
            ? `Your 14-day Growth free trial is active until ${trialEndsAt!.slice(0, 10)} (up to 8 brands, unlimited scheduled posts, Paid Ads ROAS, PDF reports, and Remote MCP).`
            : 'Connect your website tracker or social channels in Brand Connections to start recording live telemetry.',
        category: 'update',
        createdAt: now,
        read: false
      }
    ]
  };
}

export function evaluateUserTrialStatus(user: UserAccountRow, nowMs = Date.now()): boolean {
  const u = user.workspace.user;
  if (user.role === 'ADMIN') {
    u.trialDaysRemaining = 0;
    return false;
  }

  if (u.trialActive && u.trialEndsAt) {
    const endMs = Date.parse(u.trialEndsAt);
    if (!Number.isFinite(endMs)) {
      u.trialActive = false;
      u.trialDaysRemaining = 0;
      return true;
    }

    if (nowMs >= endMs) {
      user.plan = 'FREE';
      u.plan = 'FREE';
      u.trialActive = false;
      u.trialDaysRemaining = 0;
      u.brandLimit = PLAN_QUOTAS.FREE.brandLimit;
      user.workspace.notifications.unshift({
        id: `ntf-trial-ended-${user.userId}-${nowMs}`,
        title: '7-day free trial ended',
        body: 'Your 7-day Starter free trial has ended and your workspace is now on the Free plan. Upgrade anytime in Subscription & Plan.',
        category: 'unread',
        createdAt: new Date(nowMs).toISOString(),
        read: false
      });
      user.workspace.notifications = user.workspace.notifications.slice(0, 50);
      return true;
    }

    u.trialDaysRemaining = Math.max(1, Math.ceil((endMs - nowMs) / 86400000));
    return false;
  }

  u.trialDaysRemaining = 0;

  if (user.plan !== 'FREE') {
    const validMs = Date.parse(u.validUntil || '');
    if (Number.isFinite(validMs) && nowMs >= validMs) {
      const previousPlan = PLAN_QUOTAS[user.plan]?.label || user.plan;
      user.plan = 'FREE';
      u.plan = 'FREE';
      u.brandLimit = PLAN_QUOTAS.FREE.brandLimit;
      user.workspace.notifications.unshift({
        id: `ntf-plan-expired-${user.userId}-${nowMs}`,
        title: `${previousPlan} plan expired`,
        body: `Your ${previousPlan} subscription term ended and your workspace has moved to the Free plan. Renew anytime in Subscription & Plan.`,
        category: 'unread',
        createdAt: new Date(nowMs).toISOString(),
        read: false
      });
      user.workspace.notifications = user.workspace.notifications.slice(0, 50);
      return true;
    }
  }

  return false;
}

export function applyAdminEntitlements(user: UserAccountRow): void {
  user.role = 'ADMIN';
  user.plan = 'ENTERPRISE_CUSTOM';
  user.workspace.user.role = 'ADMIN';
  user.workspace.user.plan = 'ENTERPRISE_CUSTOM';
  user.workspace.user.trialActive = false;
  user.workspace.user.trialEndsAt = null;
  user.workspace.user.trialDaysRemaining = 0;
  user.workspace.user.brandLimit = UNLIMITED_BRAND_LIMIT;
  user.workspace.user.validUntil = '2099-12-31T23:59:59.000Z';
  user.workspace.user.features.ENABLE_BACKOFFICE = true;
  const auths = new Set(user.workspace.user.authorities);
  auths.add('ROLE_ADMIN');
  user.workspace.user.authorities = Array.from(auths);
}
