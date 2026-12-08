# Voutio Media Server (Oracle VPS / Self-Hosted S3-Free Origin)

Zero-dependency Node.js ESM media origin storing images, videos (up to **1 GB** via chunked multipart), `.mov`, and `.pdf` carousels on a dedicated block volume (`/mnt/voutio-media`).

## Key Properties
- **Zero npm dependencies:** runs directly on Node 18+ or Node 22+.
- **Zero full-file RAM buffering:** chunk uploads, multipart assembly, and `GET/HEAD /m/:id` (`206 Partial Content` HTTP Range) stream through Node `fs.createReadStream` / `fs.createWriteStream`.
- **Hard volume isolation:** caps stored objects at `85 GB` (configurable via `MEDIA_MAX_STORAGE_BYTES`) and always preserves `>= 5 GB` free headroom (`507 Insufficient Storage` before filling the disk).
- **Cryptographic security:** internal `/internal/*` routes require `X-Voutio-Media-Secret` (`timingSafeEqual`). Direct browser chunk uploads (`PUT /multipart/:uploadId/part/:partNumber`) verify stateless HMAC-SHA256 `X-Upload-Token` signatures plus Part 1 binary magic bytes.
- **Friendly extension URLs:** serves `/m/<id>` and `/m/<id>.<ext>` (e.g. `/m/med_abc123.mp4`) for external APIs like TikTok, Instagram, Facebook, and Telegram.
- **Automatic cleanup:** background sweeper runs every 30 minutes to delete abandoned multipart upload directories older than 3 hours (and optionally objects older than `MEDIA_RETENTION_DAYS`).

## Environment Variables (`/etc/voutio-media.env`, mode `0600`)
```ini
MEDIA_BIND_HOST=127.0.0.1
MEDIA_BIND_PORT=8790
MEDIA_ROOT=/mnt/voutio-media
MEDIA_SERVER_SECRET=<64-hex-random-secret>
MEDIA_MAX_STORAGE_BYTES=91268055040
MEDIA_RETENTION_DAYS=0
MEDIA_ALLOWED_ORIGINS=https://beeloftmetric.biz.id,https://www.beeloftmetric.biz.id,https://voutio.app,https://www.voutio.app
```

Configure the matching secret and public URL on the Cloudflare Worker:
```powershell
npx wrangler secret put MEDIA_SERVER_SECRET
# wrangler.toml [vars]:
# MEDIA_SERVER_URL = "https://media.beeloftmetric.biz.id"
```
