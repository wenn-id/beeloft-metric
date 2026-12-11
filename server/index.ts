import fs from 'node:fs';
import path from 'node:path';
import { buildApp, envFromNodeProcess } from './app.js';
import { runScheduledJobs } from './jobs/scheduler.js';
import { MIN_ENCRYPTION_KEY_LENGTH } from './security/crypto.js';
import { D1PlatformRepository } from './storage/d1Repository.js';
import { NodeFilePlatformRepository } from './storage/nodeFileRepository.js';
import { createFileSqliteD1Adapter, type FileSqliteD1Handle } from './storage/sqliteD1Adapter.js';
import type { PlatformRepository } from './types.js';

const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || '127.0.0.1';
const SQLITE_DB_PATH = (process.env.SQLITE_DB_PATH || '').trim();
const CRON_INTERVAL_MS = Math.max(60_000, Number(process.env.CRON_INTERVAL_MS || 5 * 60 * 1000));
const ENABLE_CRON = process.env.ENABLE_CRON !== 'false';
const SERVE_SPA = process.env.SERVE_SPA !== 'false';

async function start() {
  const env = envFromNodeProcess();
  let sqliteHandle: FileSqliteD1Handle | null = null;
  let repo: PlatformRepository;

  if (SQLITE_DB_PATH) {
    const requireEncryptionKey = process.env.REQUIRE_ENCRYPTION_KEY !== 'false';
    const trimmedKey = (env.APP_ENCRYPTION_KEY || '').trim();
    if (requireEncryptionKey && trimmedKey.length < MIN_ENCRYPTION_KEY_LENGTH) {
      throw new Error(
        `[voution-api] Refusing to start with SQLITE_DB_PATH without a valid APP_ENCRYPTION_KEY (minimum ${MIN_ENCRYPTION_KEY_LENGTH} characters). Set APP_ENCRYPTION_KEY or explicitly opt out for local dev with REQUIRE_ENCRYPTION_KEY=false.`
      );
    }
    if (!requireEncryptionKey && trimmedKey.length < MIN_ENCRYPTION_KEY_LENGTH) {
      console.warn(
        '[voution-api] WARNING: REQUIRE_ENCRYPTION_KEY=false is set without a valid APP_ENCRYPTION_KEY. Credentials at rest will NOT be encrypted. Never use this in production.'
      );
    }
    const previousKeys = (env.APP_ENCRYPTION_KEY_PREVIOUS || '')
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    sqliteHandle = createFileSqliteD1Adapter(SQLITE_DB_PATH);
    repo = new D1PlatformRepository(sqliteHandle.db, {
      encryptionKey: trimmedKey || undefined,
      previousEncryptionKeys: previousKeys,
      requireEncryptionKey
    });
  } else {
    repo = new NodeFilePlatformRepository();
  }

  const distDir = path.resolve(process.cwd(), process.env.SPA_DIST_DIR || 'dist');
  const serveSpaDistDir = SERVE_SPA && fs.existsSync(path.join(distDir, 'index.html')) ? distDir : undefined;

  const app = await buildApp(repo, env, { serveSpaDistDir });
  await app.listen({ port: PORT, host: HOST });
  console.log(
    `[voution-api] listening at http://${HOST}:${PORT} (driver=${repo.driver}${SQLITE_DB_PATH ? ` path=${SQLITE_DB_PATH}` : ''}${serveSpaDistDir ? ` spa=${serveSpaDistDir}` : ''})`
  );

  let cronTimer: ReturnType<typeof setTimeout> | null = null;
  let shuttingDown = false;

  if (ENABLE_CRON && SQLITE_DB_PATH) {
    const runTick = async () => {
      let delay = CRON_INTERVAL_MS;
      try {
        const summary = await runScheduledJobs(repo, env, { pruneExpired: true, runtime: 'vps' });
        if (summary.hasDuePostBacklog) delay = 1_000;
        console.log('[voution-api] cron tick completed:', summary.executedAt,
          'published', summary.publishedCount, 'failed', summary.failedCount);
      } catch (err) {
        console.error('[voution-api] cron error:', err);
      } finally {
        if (!shuttingDown) {
          cronTimer = setTimeout(runTick, delay);
          cronTimer.unref();
        }
      }
    };
    cronTimer = setTimeout(runTick, 15_000);
    cronTimer.unref();
  }

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[voution-api] received ${signal}, shutting down cleanly...`);
    if (cronTimer) clearTimeout(cronTimer);
    try {
      await app.close();
    } catch (err) {
      console.error('[voution-api] error closing HTTP server:', err);
    }
    sqliteHandle?.checkpointAndClose();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
