# Security Policy

## Supported Versions

Security fixes are deployed continuously to the production Cloudflare Edge runtime tracking the `main` branch.

| Version / Branch | Supported |
|---|---|
| `main` (production) | Yes |
| Older commits | No |

## Architecture Security Guarantees

- **Credential Encryption at Rest:** OAuth tokens, Telegram bot tokens, Discord webhook URLs, TOTP 2FA secrets, and admin OAuth client secrets stored in Cloudflare D1 are encrypted with AES-256-GCM (`enc:v1:`) using `APP_ENCRYPTION_KEY`. Production D1 secret writes fail closed if `APP_ENCRYPTION_KEY` is missing.
- **6-Gate Human-in-the-Loop AI Publishing:** Remote MCP (`/mcp`) and REST API tokens (`bm_live_...`) can never self-approve or execute live external writes (`PUBLISHED` posts, outbound Inbox replies, Ad campaign edits). Every high-impact action requires:
  1. Explicit opt-in MCP scope toggled from a signed-in browser session (`PUT /api/v2/settings/users/mcp-scopes` rejects API tokens).
  2. Brand write RBAC (`CLIENT_REVIEWER` collaborators are blocked).
  3. Matching `ReviewTask` in `APPROVED` status.
  4. Real browser session approval (`approvedVia: "human_session"`; API tokens receive `403 HUMAN_SESSION_REQUIRED`).
  5. Exact SHA-256 `contentRevision` hash match (including `networkOverrides` and attachments).
  6. Single-use execution (`consumedAt` lock; replay returns `APPROVAL_ALREADY_CONSUMED`).
- **Fail-Closed Webhooks & SSRF Protection:** Inbound Stripe, Midtrans, and Meta webhooks verify cryptographic signatures. Outbound alert webhooks reject loopback/private/metadata IP ranges; Discord webhooks strictly enforce official Discord webhook hostnames (`discord.com`, `discordapp.com`, `canary.discord.com`, `ptb.discord.com`).
- **Stateless Signed Multipart Uploads:** Cloudflare R2 multipart video/PDF uploads bind `uploadId`, `r2Key`, `blogId`, `userId`, `mimeType`, and expiry inside an HMAC-SHA256 `uploadToken` and validate binary magic bytes on Part 1.
- **No Secrets in Git:** Do not commit `.env`, API keys, OAuth client secrets, or live `bm_live_*` tokens.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead:
1. Use GitHub **Private Vulnerability Reporting** under the **Security** tab of `wenn-id/voution` (if enabled), or
2. Contact `support@beeloftmetric.biz.id` with reproduction steps, affected endpoint/file, and impact assessment.

We aim to acknowledge reports within 48 hours and deploy fixes as quickly as verified.
