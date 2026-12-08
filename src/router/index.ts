import { createRouter, createWebHistory } from 'vue-router';
import { trackAttributionEvent } from '@/services/attribution';
import { useAppStore } from '@/stores/appStore';

import { BRAND_NAME, resolveLiveOrigin } from '@/config/brand';
import LandingView from '@/views/LandingView.vue';

const PricingView = () => import('@/views/PricingView.vue');
const DocsView = () => import('@/views/DocsView.vue');
const ChangelogView = () => import('@/views/ChangelogView.vue');
const LoginView = () => import('@/views/LoginView.vue');
const RegisterView = () => import('@/views/RegisterView.vue');
const PublicBioView = () => import('@/views/PublicBioView.vue');
const LegalView = () => import('@/views/LegalView.vue');
const StudioPublicView = () => import('@/views/StudioPublicView.vue');

const EvolutionView = () => import('@/views/app/EvolutionView.vue');
const ReportingView = () => import('@/views/app/ReportingView.vue');
const InboxView = () => import('@/views/app/InboxView.vue');
const PlannerView = () => import('@/views/app/PlannerView.vue');
const SmartLinkView = () => import('@/views/app/SmartLinkView.vue');
const AdvertisingView = () => import('@/views/app/AdvertisingView.vue');
const ConnectionsView = () => import('@/views/app/ConnectionsView.vue');
const UserSettingsView = () => import('@/views/app/UserSettingsView.vue');
const TasksView = () => import('@/views/app/TasksView.vue');
const TeamOrgView = () => import('@/views/app/TeamOrgView.vue');
const AffiliationView = () => import('@/views/app/AffiliationView.vue');
const BackofficeView = () => import('@/views/app/BackofficeView.vue');

const editorialPublic = { public: true, editorial: true };

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) return savedPosition;
    if (to.hash) return { el: to.hash, top: 96, behavior: 'smooth' };
    if (to.meta.editorial && to.path !== from.path) return { top: 0 };
    return false;
  },
  routes: [
    // Public & Auth
    {
      path: '/',
      component: LandingView,
      meta: { ...editorialPublic, title: 'Voutio | AI-Ready Social Analytics, Publishing & Human-Approved MCP' }
    },
    {
      path: '/pricing',
      component: PricingView,
      meta: { ...editorialPublic, title: 'Pricing & 14-Day Free Trial | Voutio' }
    },
    {
      path: '/docs',
      component: DocsView,
      meta: { ...editorialPublic, title: 'API & MCP Docs | Voutio' }
    },
    {
      path: '/changelog',
      component: ChangelogView,
      meta: { ...editorialPublic, title: 'Changelog | Voutio' }
    },
    { path: '/login', component: LoginView, meta: { ...editorialPublic, title: 'Sign In | Voutio' } },
    { path: '/login/:variant', component: LoginView, meta: { ...editorialPublic, title: 'Sign In | Voutio' } },
    {
      path: '/register',
      component: RegisterView,
      meta: { ...editorialPublic, title: 'Start 14-Day Free Trial | Voutio' }
    },
    {
      path: '/activate-user',
      alias: '/verify-email',
      component: LoginView,
      meta: { ...editorialPublic, title: 'Verify Email | Voutio' }
    },
    {
      path: '/activate-collaborator',
      component: LoginView,
      meta: { ...editorialPublic, title: 'Accept Invitation | Voutio' }
    },
    {
      path: '/new-password',
      component: LoginView,
      meta: { ...editorialPublic, title: 'Reset Password | Voutio' }
    },
    { path: '/logout', redirect: '/login' },
    { path: '/oauth/:action', component: LoginView, meta: { ...editorialPublic, title: 'Connect Account | Voutio' } },
    { path: '/legal', component: LegalView, meta: { ...editorialPublic, title: 'Privacy & Terms | Voutio' } },
    { path: '/privacy', component: LegalView, meta: { ...editorialPublic, title: 'Privacy Policy | Voutio' } },
    { path: '/terms', component: LegalView, meta: { ...editorialPublic, title: 'Terms of Service | Voutio' } },
    { path: '/bio/:slug', component: PublicBioView, meta: { public: true, title: 'SmartLink Bio | Voutio' } },
    {
      path: '/public/smartlink/:slug',
      component: PublicBioView,
      meta: { public: true, title: 'SmartLink Bio | Voutio' }
    },
    {
      path: '/reporting/studio/public/:id',
      component: StudioPublicView,
      meta: { ...editorialPublic, title: 'Shared Studio Report | Voutio' }
    },

    // Analytics / Evolution
    { path: '/evolution', redirect: '/evolution/brandSummary' },
    {
      path: '/evolution/web/real-time',
      component: EvolutionView,
      meta: { title: 'Real-Time 3D Web Analytics | Voutio' }
    },
    {
      path: '/evolution/competitors',
      component: EvolutionView,
      meta: { title: 'Competitor Benchmark | Voutio' }
    },
    {
      path: '/evolution/hashtag-tracker',
      component: EvolutionView,
      meta: { title: 'Hashtag Tracker | Voutio' }
    },
    {
      path: '/evolution/hashtag-tracker/analytics',
      component: EvolutionView,
      meta: { title: 'Hashtag Analytics | Voutio' }
    },
    { path: '/evolution/settings/:tab?', redirect: (to) => `/brands/${to.params.tab || 'connections'}` },
    { path: '/evolution/reports', redirect: '/reporting' },
    { path: '/evolution/:network', component: EvolutionView, meta: { title: 'Channel Analytics | Voutio' } },

    // Reporting, Studio & Campaigns Dashboard
    { path: '/reporting', component: ReportingView, meta: { title: 'Reports & Studio | Voutio' } },
    { path: '/reporting/:section', component: ReportingView, meta: { title: 'Reports & Studio | Voutio' } },
    {
      path: '/reporting/:section/:sub',
      component: ReportingView,
      meta: { title: 'Reports & Studio | Voutio' }
    },
    { path: '/metrifacts', redirect: '/reporting/studio' },
    { path: '/metrifacts/:pathMatch(.*)*', redirect: '/reporting/studio' },

    // Inbox
    { path: '/inbox', component: InboxView, meta: { title: 'Unified Inbox | Voutio' } },

    // Planner, AutoLists, Flows, Library, Trash
    { path: '/planner', component: PlannerView, meta: { title: 'Planning Calendar & Flows | Voutio' } },
    { path: '/planner/:section', component: PlannerView, meta: { title: 'Planning Calendar & Flows | Voutio' } },

    // SmartLinks
    { path: '/smartlink', component: SmartLinkView, meta: { title: 'SmartLinks 3D Studio | Voutio' } },
    { path: '/smartlink/:section', component: SmartLinkView, meta: { title: 'SmartLinks 3D Studio | Voutio' } },

    // Advertising 5-Tab Suite
    { path: '/advertising', redirect: '/advertising/campaigns' },
    { path: '/advertising/:section', component: AdvertisingView, meta: { title: 'Paid Ads & ROAS | Voutio' } },

    // Brand Settings 6-Tab Suite
    { path: '/brands', redirect: '/brands/connections' },
    { path: '/brands/brandSettings', redirect: '/brands/configuration' },
    { path: '/brands/connections-all', redirect: '/brands/connections' },
    { path: '/brands/networks', redirect: '/brands/connections' },
    { path: '/brand-connections', redirect: '/brands/connections' },
    {
      path: '/brands/:section',
      component: ConnectionsView,
      meta: { title: 'Brand Connections & Settings | Voutio' }
    },

    // User Settings
    { path: '/user-settings', redirect: '/user-settings/account' },
    {
      path: '/user-settings/:section',
      component: UserSettingsView,
      meta: { title: 'Account, Billing & Security | Voutio' }
    },

    // My Tasks & Review Portals
    { path: '/my-tasks', component: TasksView, meta: { title: 'My Tasks & Approvals | Voutio' } },
    { path: '/my-tasks/:filter', component: TasksView, meta: { title: 'My Tasks & Approvals | Voutio' } },
    { path: '/review/post', component: TasksView, meta: { title: 'Post Review | Voutio' } },
    { path: '/review-portals', component: TasksView, meta: { title: 'Review Portals | Voutio' } },

    // Team, Users & Organization Settings
    { path: '/user-management', component: TeamOrgView, meta: { title: 'Team & Users | Voutio' } },
    { path: '/user-management/:section', component: TeamOrgView, meta: { title: 'Team & Users | Voutio' } },
    { path: '/organization-settings', component: TeamOrgView, meta: { title: 'Organization Settings | Voutio' } },
    {
      path: '/organization-settings/:section',
      component: TeamOrgView,
      meta: { title: 'Organization Settings | Voutio' }
    },
    { path: '/agencies-management/:section?', redirect: '/organization-settings' },

    // Affiliation
    { path: '/affiliation', component: AffiliationView, meta: { title: 'Affiliation Program | Voutio' } },
    {
      path: '/affiliation/:section',
      component: AffiliationView,
      meta: { title: 'Affiliation Program | Voutio' }
    },

    // Operator Backoffice (Admin only)
    {
      path: '/backoffice',
      component: BackofficeView,
      meta: { requiresAdmin: true, title: 'Operator Backoffice | Voutio' }
    },
    {
      path: '/backoffice/:section',
      component: BackofficeView,
      meta: { requiresAdmin: true, title: 'Operator Backoffice | Voutio' }
    },
    { path: '/notifications', redirect: '/user-settings/notifications' },

    { path: '/:pathMatch(.*)*', redirect: '/' }
  ]
});

router.beforeEach(async (to) => {
  const store = useAppStore();

  if (!to.meta.public) {
    const authed = await store.ensureBootstrapped();
    if (!authed) {
      return { path: '/login', query: { next: to.fullPath } };
    }
    if (to.meta.requiresAdmin && store.user?.role !== 'ADMIN') {
      return { path: '/evolution/brandSummary' };
    }
  }

  const qBlog = Number(to.query.blogId);
  if (
    store.isAuthenticated &&
    Number.isFinite(qBlog) &&
    qBlog > 0 &&
    store.brands.some((b) => b.blogId === qBlog) &&
    store.activeBlogId !== qBlog
  ) {
    store.setActiveBrand(qBlog).catch(() => undefined);
  }

  return true;
});

const SENSITIVE_TELEMETRY_PREFIXES = [
  '/new-password',
  '/activate-user',
  '/activate-collaborator',
  '/oauth'
];

router.afterEach((to, _from, failure) => {
  if (!failure) {
    useAppStore().applyPageTheme(to.meta.public ? 'light' : 'dark');
    if (typeof document !== 'undefined') {
      const nextTitle = typeof to.meta.title === 'string' ? to.meta.title : BRAND_NAME;
      document.title = nextTitle;
      const canonicalEl = document.querySelector('link[rel="canonical"]');
      if (canonicalEl && to.meta.public) {
        const cleanPath = to.path === '/' ? '/' : to.path.replace(/\/+$/, '');
        canonicalEl.setAttribute('href', `${resolveLiveOrigin()}${cleanPath}`);
      }
    }
  }
  if (!SENSITIVE_TELEMETRY_PREFIXES.some((prefix) => to.path.startsWith(prefix))) {
    trackAttributionEvent('route_view', to.path);
  }
});

export default router;
