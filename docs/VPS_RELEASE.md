# Primary VPS release and rollback

`voution-api.service` serves the primary app and runs scheduled work against SQLite. The media daemon has a separate service. The GitHub Actions workflow checks the build and can update the standby Cloudflare Worker.

## Release

1. On the host, inspect the unit with `systemctl cat voution-api.service`. Identify its working directory, environment file, service account, and persistent SQLite path. Record the current revision and retain its application files and built SPA for rollback.
2. Prepare a separate checkout of the intended Git commit. Use the Node 22 version supported by CI, then run `npm ci`, `npm test`, and `npm run build`. Before updating the service, take a consistent SQLite backup using SQLite’s backup API or the shell’s `.backup` command. Keep it with the existing credential-key backup.
3. Point the existing service at the validated checkout using the host’s release convention. Preserve its persistent storage path, current encryption key, and other service settings. Set `APP_REVISION` in the service environment to the checkout’s full `git rev-parse HEAD`. Set both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` when using Turnstile.
4. If you changed the unit definition, run `sudo systemctl daemon-reload`. Restart the application with `sudo systemctl restart voution-api.service`.
5. Compare the `revision` in `curl -fsS https://voution.com/api/v2/system/readiness` with the intended commit. Confirm `systemctl is-active voution-api.service` reports `active`. Check `sudo journalctl -u voution-api.service --since '5 minutes ago' --no-pager` for a `cron tick completed` entry after the restart. The first tick starts about 15 seconds after the application starts. Exercise sign-in and a read-only workspace page before declaring the release healthy.

## Rollback

If readiness, sign-in, or the scheduler check fails, return the service to the previous checkout and its matching `APP_REVISION`, then restart and repeat the verification. Check schema compatibility before starting the previous build against the current database. If database restoration is required, coordinate the data cutover and preserve the current database for reconciliation before restoring the consistent backup. Review orders and publishing receipts created after that backup before resuming the scheduler.
