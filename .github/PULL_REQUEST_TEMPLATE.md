## Summary
- What changed and why:

## Verification
- [ ] `npx vue-tsc --noEmit` exits `0`
- [ ] `npx vite build` exits `0`
- [ ] `npm test` passes (note exact file/test counts)
- [ ] No hardcoded secrets, API keys, or `bm_live_*` tokens added
- [ ] No `:global([data-theme='dark'])` added inside Vue views

## Live / Deployment Notes
- Any new Cloudflare Worker secrets, bindings (e.g. `MEDIA_BUCKET`), or D1 migrations required:
