import fs from 'node:fs';
import path from 'node:path';
import { buildApp, envFromNodeProcess } from './app.js';
import { runScheduledJobs } from './jobs/scheduler.js';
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
    const previousKeys = (env.APP_ENCRYPTION_KEY_PREVIOUS || '')
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    sqliteHandle = createFileSqliteD1Adapter(SQLITE_DB_PATH);
    repo = new D1PlatformRepository(sqliteHandle.db, {
      encryptionKey: env.APP_ENCRYPTION_KEY,
      previousEncryptionKeys: previousKeys,
      requireEncryptionKey: process.env.REQUIRE_ENCRYPTION_KEY !== 'false' && Boolean(env.APP_ENCRYPTION_KEY)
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

  let cronTimer: ReturnType<typeof setInterval> | null = null;
  let initialTimer: ReturnType<typeof setTimeout> | null = null;
  let cronInFlight = false;

  if (ENABLE_CRON && SQLITE_DB_PATH) {
    const runTick = async () => {
      if (cronInFlight) return;
      cronInFlight = true;
      try {
        const summary = await runScheduledJobs(repo, env, { pruneExpired: true });
        if (summary.publishedCount > 0 || summary.failedCount > 0 || (summary.deliveredFlowReplies ?? 0) > 0) {
          console.log('[voution-api] cron tick:', JSON.stringify(summary));
        }
      } catch (err) {
        console.error('[voution-api] cron error:', err);
      } finally {
        cronInFlight = false;
      }
    };
    initialTimer = setTimeout(() => {
      void runTick();
    }, 15_000);
    initialTimer.unref();
    cronTimer = setInterval(() => {
      void runTick();
    }, CRON_INTERVAL_MS);
    cronTimer.unref();
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[voution-api] received ${signal}, shutting down cleanly...`);
    if (initialTimer) clearTimeout(initialTimer);
    if (cronTimer) clearInterval(cronTimer);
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
