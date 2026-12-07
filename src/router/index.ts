import { createRouter, createWebHistory } from 'vue-router';
import { trackAttributionEvent } from '@/services/attribution';
import { useAppStore } from '@/stores/appStore';

import LandingView from '@/views/LandingView.vue';

const PricingView = () => import('@/views/PricingView.vue');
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
      meta: { ...editorialPublic, title: 'BeeloftMetric | Social Analytics, Scheduling & 3D Telemetry' }
    },
    {
      path: '/pricing',
      component: PricingView,
      meta: { ...editorialPublic, title: 'Pricing & 7-Day Free Trial | BeeloftMetric' }
    },
    { path: '/login', component: LoginView, meta: { ...editorialPublic, title: 'Sign In | BeeloftMetric' } },
    { path: '/login/:variant', component: LoginView, meta: { ...editorialPublic, title: 'Sign In | BeeloftMetric' } },
    {
      path: '/register',
      component: RegisterView,
      meta: { ...editorialPublic, title: 'Start 7-Day Free Trial | BeeloftMetric' }
    },
    {
      path: '/activate-user',
      alias: '/verify-email',
      component: LoginView,
      meta: { ...editorialPublic, title: 'Verify Email | BeeloftMetric' }
    },
    {
      path: '/activate-collaborator',
      component: LoginView,
      meta: { ...editorialPublic, title: 'Accept Invitation | BeeloftMetric' }
    },
    {
      path: '/new-password',
      component: LoginView,
      meta: { ...editorialPublic, title: 'Reset Password | BeeloftMetric' }
    },
    { path: '/logout', redirect: '/login' },
    { path: '/oauth/:action', component: LoginView, meta: { ...editorialPublic, title: 'Connect Account | BeeloftMetric' } },
    { path: '/legal', component: LegalView, meta: { ...editorialPublic, title: 'Privacy & Terms | BeeloftMetric' } },
    { path: '/privacy', component: LegalView, meta: { ...editorialPublic, title: 'Privacy Policy | BeeloftMetric' } },
    { path: '/terms', component: LegalView, meta: { ...editorialPublic, title: 'Terms of Service | BeeloftMetric' } },
    { path: '/bio/:slug', component: PublicBioView, meta: { public: true, title: 'SmartLink Bio | BeeloftMetric' } },
    {
      path: '/public/smartlink/:slug',
      component: PublicBioView,
      meta: { public: true, title: 'SmartLink Bio | BeeloftMetric' }
    },
    {
      path: '/reporting/studio/public/:id',
      component: StudioPublicView,
      meta: { ...editorialPublic, title: 'Shared Studio Report | BeeloftMetric' }
    },

    // Analytics / Evolution
    { path: '/evolution', redirect: '/evolution/brandSummary' },
    {
      path: '/evolution/web/real-time',
      component: EvolutionView,
      meta: { title: 'Real-Time 3D Web Analytics | BeeloftMetric' }
    },
    {
      path: '/evolution/competitors',
      component: EvolutionView,
      meta: { title: 'Competitor Benchmark | BeeloftMetric' }
    },
    {
      path: '/evolution/hashtag-tracker',
      component: EvolutionView,
      meta: { title: 'Hashtag Tracker | BeeloftMetric' }
    },
    {
      path: '/evolution/hashtag-tracker/analytics',
      component: EvolutionView,
      meta: { title: 'Hashtag Analytics | BeeloftMetric' }
    },
    { path: '/evolution/settings/:tab?', redirect: (to) => `/brands/${to.params.tab || 'connections'}` },
    { path: '/evolution/reports', redirect: '/reporting' },
    { path: '/evolution/:network', component: EvolutionView, meta: { title: 'Channel Analytics | BeeloftMetric' } },

    // Reporting, Studio & Campaigns Dashboard
    { path: '/reporting', component: ReportingView, meta: { title: 'Reports & Studio | BeeloftMetric' } },
    { path: '/reporting/:section', component: ReportingView, meta: { title: 'Reports & Studio | BeeloftMetric' } },
    {
      path: '/reporting/:section/:sub',
      component: ReportingView,
      meta: { title: 'Reports & Studio | BeeloftMetric' }
    },
    { path: '/metrifacts', redirect: '/reporting/studio' },
    { path: '/metrifacts/:pathMatch(.*)*', redirect: '/reporting/studio' },

    // Inbox
    { path: '/inbox', component: InboxView, meta: { title: 'Unified Inbox | BeeloftMetric' } },

    // Planner, AutoLists, Flows, Library, Trash
    { path: '/planner', component: PlannerView, meta: { title: 'Planning Calendar & Flows | BeeloftMetric' } },
    { path: '/planner/:section', component: PlannerView, meta: { title: 'Planning Calendar & Flows | BeeloftMetric' } },

    // SmartLinks
    { path: '/smartlink', component: SmartLinkView, meta: { title: 'SmartLinks 3D Studio | BeeloftMetric' } },
    { path: '/smartlink/:section', component: SmartLinkView, meta: { title: 'SmartLinks 3D Studio | BeeloftMetric' } },

    // Advertising 5-Tab Suite
    { path: '/advertising', redirect: '/advertising/campaigns' },
    { path: '/advertising/:section', component: AdvertisingView, meta: { title: 'Paid Ads & ROAS | BeeloftMetric' } },

    // Brand Settings 6-Tab Suite
    { path: '/brands', redirect: '/brands/connections' },
    { path: '/brands/brandSettings', redirect: '/brands/configuration' },
    { path: '/brands/connections-all', redirect: '/brands/connections' },
    { path: '/brands/networks', redirect: '/brands/connections' },
    { path: '/brand-connections', redirect: '/brands/connections' },
    {
      path: '/brands/:section',
      component: ConnectionsView,
      meta: { title: 'Brand Connections & Settings | BeeloftMetric' }
    },

    // User Settings
    { path: '/user-settings', redirect: '/user-settings/account' },
    {
      path: '/user-settings/:section',
      component: UserSettingsView,
      meta: { title: 'Account, Billing & Security | BeeloftMetric' }
    },

    // My Tasks & Review Portals
    { path: '/my-tasks', component: TasksView, meta: { title: 'My Tasks & Approvals | BeeloftMetric' } },
    { path: '/my-tasks/:filter', component: TasksView, meta: { title: 'My Tasks & Approvals | BeeloftMetric' } },
    { path: '/review/post', component: TasksView, meta: { title: 'Post Review | BeeloftMetric' } },
    { path: '/review-portals', component: TasksView, meta: { title: 'Review Portals | BeeloftMetric' } },

    // Team, Users & Organization Settings
    { path: '/user-management', component: TeamOrgView, meta: { title: 'Team & Users | BeeloftMetric' } },
    { path: '/user-management/:section', component: TeamOrgView, meta: { title: 'Team & Users | BeeloftMetric' } },
    { path: '/organization-settings', component: TeamOrgView, meta: { title: 'Organization Settings | BeeloftMetric' } },
    {
      path: '/organization-settings/:section',
      component: TeamOrgView,
      meta: { title: 'Organization Settings | BeeloftMetric' }
    },
    { path: '/agencies-management/:section?', redirect: '/organization-settings' },

    // Affiliation
    { path: '/affiliation', component: AffiliationView, meta: { title: 'Affiliation Program | BeeloftMetric' } },
    {
      path: '/affiliation/:section',
      component: AffiliationView,
      meta: { title: 'Affiliation Program | BeeloftMetric' }
    },

    // Operator Backoffice (Admin only)
    {
      path: '/backoffice',
      component: BackofficeView,
      meta: { requiresAdmin: true, title: 'Operator Backoffice | BeeloftMetric' }
    },
    {
      path: '/backoffice/:section',
      component: BackofficeView,
      meta: { requiresAdmin: true, title: 'Operator Backoffice | BeeloftMetric' }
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
      const nextTitle = typeof to.meta.title === 'string' ? to.meta.title : 'BeeloftMetric';
      document.title = nextTitle;
      const canonicalEl = document.querySelector('link[rel="canonical"]');
      if (canonicalEl && to.meta.public) {
        const cleanPath = to.path === '/' ? '/' : to.path.replace(/\/+$/, '');
        canonicalEl.setAttribute('href', `https://beeloftmetric.biz.id${cleanPath}`);
      }
    }
  }
  if (!SENSITIVE_TELEMETRY_PREFIXES.some((prefix) => to.path.startsWith(prefix))) {
    trackAttributionEvent('route_view', to.path);
  }
});

export default router;
