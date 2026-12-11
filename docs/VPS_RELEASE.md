# Primary VPS release and rollback

`voution-api.service` serves the primary app and runs scheduled work against SQLite. The media daemon has a separate service. The GitHub Actions workflow checks the build and can update the standby Cloudflare Worker.

## Release

1. On the host, inspect the unit with `systemctl cat voution-api.service`. Identify its working directory, environment file, service account, and persistent SQLite path. Record the current revision and retain its application files and built SPA for rollback.
2. Preflight `APP_ENCRYPTION_KEY` in the service environment file before restarting. Startup with `SQLITE_DB_PATH` requires `APP_ENCRYPTION_KEY` to be at least 32 characters (fail-closed unless `REQUIRE_ENCRYPTION_KEY=false` is explicitly set for local dev). If the existing key is shorter than 32 characters, generate a new random primary key (>= 32 characters) for `APP_ENCRYPTION_KEY` and place the previous non-empty key in `APP_ENCRYPTION_KEY_PREVIOUS` so existing encrypted OAuth and TOTP ciphertext remains readable while rotating. Keep `APP_ENCRYPTION_KEY_PREVIOUS` in place until the key retirement procedure below has passed.
3. Prepare a separate checkout of the intended Git commit. Use the Node 22 version supported by CI, then run `npm ci`, `npm test`, and `npm run build`. Before updating the service, take a consistent SQLite backup using SQLite’s backup API or the shell’s `.backup` command. Keep it with the existing credential-key backup.
4. Point the existing service at the validated checkout using the host’s release convention. Preserve its persistent storage path, validated encryption key configuration, and other service settings. Set `APP_REVISION` in the service environment to the checkout’s full `git rev-parse HEAD`. Set both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` when using Turnstile. Define the trusted proxy chain explicitly for the host: set `TRUSTED_PROXY_IPS` to the comma-separated reverse-proxy peer IPv4/IPv6 addresses (loopback `127.0.0.1` and `::1` are trusted by default; list any non-loopback proxy or tunnel peer explicitly) and set `TRUST_CF_CONNECTING_IP=true` only when Cloudflare proxies directly to this origin (leave it unset or `false` if traffic arrives without Cloudflare). Without these settings behind a shared reverse proxy or Cloudflare edge, all visitors resolve to the proxy IP and share a single 3-per-hour registration rate-limit bucket.
5. If you changed the unit definition, run `sudo systemctl daemon-reload`. Restart the application with `sudo systemctl restart voution-api.service`.
6. Compare the `revision` in `curl -fsS https://voution.com/api/v2/system/readiness` with the intended commit. Confirm `systemctl is-active voution-api.service` reports `active`. Check `sudo journalctl -u voution-api.service --since '5 minutes ago' --no-pager` for a `cron tick completed` entry after the restart. The first tick starts about 15 seconds after the application starts. Exercise sign-in, a read-only workspace page, and verify trusted-proxy client IP isolation (confirm two visitors from distinct networks do not share one registration rate-limit bucket, e.g. by checking separate client buckets behind the configured proxy) before declaring the release healthy.

## Retiring the previous encryption key

Do this only after the release is healthy and the service is running with the new `APP_ENCRYPTION_KEY`, so every new write already uses it.

1. Take a consistent SQLite backup as in Release step 3 and keep the old key with it.
2. From the release checkout, as the service account and with the service environment loaded (`SQLITE_DB_PATH`, `APP_ENCRYPTION_KEY`, `APP_ENCRYPTION_KEY_PREVIOUS`), run `npx tsx scripts/vps-reencrypt-credentials.ts`. It re-encrypts `oauth_credentials`, `users.totp_secret`, and the stored OAuth-app and AI-provider secrets, then tries to decrypt every one of them with the primary key only.
3. Keep every entry in `APP_ENCRYPTION_KEY_PREVIOUS` until the command exits 0 and prints `NOT on the primary key: {"oauthCredentials":0,"totpSecrets":0,"oauthApps":0}`. The "updated" counts are not that confirmation: a row whose concurrent-update retries were exhausted is skipped without an error. If the command exits 1, run it again; do not remove any fallback key.
4. After a clean result, remove `APP_ENCRYPTION_KEY_PREVIOUS`, restart the service, and run `npx tsx scripts/vps-reencrypt-credentials.ts --verify-only` (read-only). It must exit 0 again. Then confirm that a connected channel still syncs and a 2FA sign-in still works. If either fails, restore `APP_ENCRYPTION_KEY_PREVIOUS` and restart.

## Re-approval after the destination-account pinning release

From this release the approval digest of a post includes the provider account ID of each connected destination. Approvals recorded before the upgrade do not carry it and are deliberately not accepted, because they cannot prove which account was connected at review time. Nothing publishes without approval, but plan for the following right after deploy:

- A pending review task linked to a planner post whose destinations have a connected account returns `STALE_REVIEW_REVISION` when approved. This applies to every linked post regardless of who wrote it: posts authored in a browser session as well as posts written by an API token or AI agent. Submit a fresh review request for it. A draft that was waiting on that approval stays a draft until the new request is approved, so its planned publish time can pass.
- A scheduled post last written by an API token or AI agent and approved before the upgrade is returned to DRAFT with a notification when it comes due, instead of publishing. Re-approve it (or schedule it from a browser session) before its publish time.
- Posts already scheduled from a browser session keep publishing on time. A pending review task linked to such a post still goes stale as described above.

Before deploying, review:

- the scheduled queue for posts last written by an API token or AI agent, and
- every pending review task linked to a planner post on a brand with a connected destination account, whether the post was authored in a browser session or by an API token or AI agent.

Re-request approval for each of them after the upgrade so no publish time is missed. Review tasks that are not linked to a planner post are not affected by this change.

## Approval reservation release record (schema addition)

When an approval-gated ad campaign update or inbox reply ends with a confirmed no-write outcome but the save that releases its reservation fails, the attempt's claim time, reservation marker, and operation token are now stored in the database table `approval_nowrite_releases` (local-file storage: `approvalNoWriteReleases` in the JSON file) in addition to process memory. A signed-in operator can then release the reservation with `PATCH /api/v2/tasks/:id` and `releaseUnfinishedReservation=true` after a restart or from another instance. The release is still refused when there is no record, or when the record does not match the exact attempt that holds the reservation; in-flight and unconfirmed attempts never get a record and need a fresh approval. Records are kept for 30 days.

- Primary VPS (SQLite): no manual migration step. The table is created on first use, and a fresh database gets it from the built-in schema.
- Cloudflare D1: apply `migrations/0011_approval_nowrite_releases.sql` before deploying (`scripts/cloudflare-deploy.mjs` applies every file in `migrations/`). The migration is idempotent and changes no existing data. If it has not been applied, the table is created on first use.
- Rollback: an older checkout ignores the table, so no schema rollback is needed. It reads only its in-process record, so reservations recorded by the newer release stay held on the older one until a fresh approval is requested.

## Rollback

If readiness, sign-in, or the scheduler check fails, check schema and credential-format compatibility before switching checkouts against a retained database. Starting with the SEC-16 hashed-token release, workspace saves and newly issued verification/invitation flows store API tokens, pending email verification tokens, and invitations as `sha256:` hashes; readers on SEC-16+ releases accept both legacy plaintext and `sha256:` hashes, while pre-SEC-16 checkouts match raw tokens only and cannot authenticate or redeem hashed credentials. Roll back in-place against a retained database only to a target revision that already supports `sha256:` credential verification. If rolling back to a pre-SEC-16 revision, restore the consistent pre-upgrade SQLite backup taken in Release step 3 (preserving the current database for reconciliation first) and review orders and publishing receipts created after that backup before resuming the scheduler. Otherwise, return the service to the previous compatible checkout and its matching `APP_REVISION`, then restart and repeat the verification.
