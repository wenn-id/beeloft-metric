# Contributing to Voution

Thank you for your interest in Voution. Please review [LICENSE](./LICENSE) before submitting code or opening derivative work.

## Development Workflow

1. Install dependencies (Node.js 22 recommended):
   ```bash
   npm ci
   ```
2. Start local Fastify API + Vite dev server:
   ```bash
   npm run dev
   ```
3. Run verification checks before opening any pull request:
   ```bash
   npx vue-tsc --noEmit
   npx vite build
   npm test
   ```

## Engineering Standards

- **Strict data honesty:** Never turn `null` or unavailable provider metrics into `0`. Separate organic and paid metrics.
- **Zero hardcoded secrets:** Never commit API keys, OAuth client secrets, webhook secrets, or `bm_live_*` tokens.
- **CSS & dark mode hygiene:** Use semantic `--bm-*` CSS variables; do not add `:global([data-theme='dark'])` overrides inside Vue views.
- **Boundary validation:** Validate auth, RBAC, tenant isolation, file magic bytes, and external URLs at every endpoint.
- **Backwards-compatible D1 writes:** Keep existing worker bindings (`DB`, `AI`, `ASSETS`, optional `MEDIA_BUCKET`) and workspace JSON shapes non-breaking for existing tenants.
- **Small, focused PRs:** One feature or fix per PR with matching Vitest coverage under `server/__tests__/`.
