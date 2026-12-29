import 'dotenv/config';
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startFixtureStreamServer } from './src/core/fixture-server.ts';
import { parseRegionalEndpointsEnv } from './src/core/regions.ts';
import { runHealthScan } from './src/core/runner.ts';
import { validateExternalUrl } from './src/core/security.ts';
import type { HealthReport, RegionCode, ScanConfig, ScanProgress } from './src/core/types.ts';

const ROOT_DIR = path.resolve(process.cwd());
const GENERATED_DIR = path.join(ROOT_DIR, 'generated');
const PUBLIC_GENERATED_DIR = path.join(ROOT_DIR, 'public', 'generated');
const HISTORY_PATH = path.join(ROOT_DIR, 'data', 'history.json');
const README_PATH = path.join(ROOT_DIR, 'README.md');

const ALLOWED_DOWNLOAD_FILES: Record<string, { filePath: string; contentType: string }> = {
  'Hikaru-IPTV(Working).m3u': {
    filePath: path.join(GENERATED_DIR, 'Hikaru-IPTV(Working).m3u'),
    contentType: 'audio/x-mpegurl; charset=utf-8',
  },
  'Hikaru-IPTV(All).m3u': {
    filePath: path.join(GENERATED_DIR, 'Hikaru-IPTV(All).m3u'),
    contentType: 'audio/x-mpegurl; charset=utf-8',
  },
  'Hikaru-IPTV(Inconsistent).m3u': {
    filePath: path.join(GENERATED_DIR, 'Hikaru-IPTV(Inconsistent).m3u'),
    contentType: 'audio/x-mpegurl; charset=utf-8',
  },
  'Hikaru-IPTV(Unavailable).m3u': {
    filePath: path.join(GENERATED_DIR, 'Hikaru-IPTV(Unavailable).m3u'),
    contentType: 'audio/x-mpegurl; charset=utf-8',
  },
  'playlist.m3u': {
    filePath: path.join(GENERATED_DIR, 'playlist.m3u'),
    contentType: 'audio/x-mpegurl; charset=utf-8',
  },
  'full-playlist.m3u': {
    filePath: path.join(GENERATED_DIR, 'full-playlist.m3u'),
    contentType: 'audio/x-mpegurl; charset=utf-8',
  },
  'health.json': {
    filePath: path.join(GENERATED_DIR, 'health.json'),
    contentType: 'application/json; charset=utf-8',
  },
  'report.csv': {
    filePath: path.join(GENERATED_DIR, 'report.csv'),
    contentType: 'text/csv; charset=utf-8',
  },
  'README.md': {
    filePath: README_PATH,
    contentType: 'text/markdown; charset=utf-8',
  },
};

const REPO_TEMPLATE_FILES = [
  '.github/workflows/scan.yml',
  '.github/workflows/pages.yml',
  '.github/workflows/regional-verify.yml',
  '.github/workflows/ci.yml',
  '.coderabbit.yaml',
  '.sourcery.yaml',
  'docs/RESEARCH.md',
  'docs/CONFIGURATION.md',
  'scripts/cli.ts',
  'scripts/merge-shards.ts',
  'scripts/check-region.ts',
  '.env.example',
];

let activeAbortController: AbortController | null = null;
let currentProgress: ScanProgress = {
  active: false,
  scanId: null,
  phase: 'idle',
  totalChannels: 0,
  checkedChannels: 0,
  workingCount: 0,
  failedCount: 0,
  startedAt: null,
  error: null,
};

function safeResolveUnderRoot(relativePath: string): string | null {
  const resolved = path.resolve(ROOT_DIR, relativePath);
  if (!resolved.startsWith(ROOT_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

async function readJsonSafe<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  // Serve generated outputs directly under /generated/* (matches GitHub Pages paths)
  app.get('/generated/:name', async (req, res) => {
    const name = req.params.name;
    const entry = ALLOWED_DOWNLOAD_FILES[name];
    if (!entry || name === 'README.md') {
      res.status(404).json({ error: 'Generated file not found.' });
      return;
    }
    try {
      const content = await fs.readFile(entry.filePath, 'utf8');
      res.setHeader('Content-Type', entry.contentType);
      res.setHeader('Cache-Control', 'no-store');
      res.send(content);
    } catch {
      res.status(404).json({ error: 'Generated file has not been produced yet.' });
    }
  });

  app.get('/api/health', async (_req, res) => {
    const report = await readJsonSafe<HealthReport>(path.join(GENERATED_DIR, 'health.json'));
    if (!report) {
      res.status(404).json({ error: 'No scan report found yet. Run a scan to generate outputs.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(report);
  });

  app.get('/api/history', async (_req, res) => {
    const history = await readJsonSafe(HISTORY_PATH);
    if (!history) {
      res.json({ schemaVersion: '1.0.0', updatedAt: null, snapshots: [], channels: {} });
      return;
    }
    res.json(history);
  });

  app.get('/api/files/:name', async (req, res) => {
    const name = req.params.name;
    const entry = ALLOWED_DOWNLOAD_FILES[name];
    if (!entry) {
      res.status(404).json({ error: 'File not available.' });
      return;
    }
    try {
      const content = await fs.readFile(entry.filePath, 'utf8');
      res.setHeader('Content-Type', entry.contentType);
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
      }
      res.send(content);
    } catch {
      res.status(404).json({ error: 'File has not been generated yet.' });
    }
  });

  app.get('/api/repo-files', async (_req, res) => {
    const files: Array<{ path: string; sizeBytes: number; content: string }> = [];
    for (const rel of REPO_TEMPLATE_FILES) {
      const resolved = safeResolveUnderRoot(rel);
      if (!resolved) continue;
      try {
        const content = await fs.readFile(resolved, 'utf8');
        files.push({ path: rel, sizeBytes: Buffer.byteLength(content, 'utf8'), content });
      } catch {
        // Skip files not present on disk.
      }
    }
    res.json({ repositoryName: process.env.GITHUB_REPO_NAME || 'Hikaru-IPTV', files });
  });

  app.get('/api/scan/status', (_req, res) => {
    res.json(currentProgress);
  });

  app.post('/api/scan/cancel', (_req, res) => {
    if (!activeAbortController) {
      res.json({ cancelled: false, message: 'No active scan is running.' });
      return;
    }
    activeAbortController.abort();
    res.json({ cancelled: true, message: 'Cancellation signal sent.' });
  });

  app.post('/api/scan', async (req, res) => {
    if (currentProgress.active) {
      res.status(409).json({ error: 'A health scan is already in progress.' });
      return;
    }

    const body = (req.body ?? {}) as {
      mode?: 'fixture' | 'remote';
      sourceUrl?: string;
      concurrency?: number;
      connectTimeoutMs?: number;
      streamTimeoutMs?: number;
      retries?: number;
      slowThresholdMs?: number;
      maxChannels?: number;
      useFfprobe?: boolean;
      primaryRegion?: RegionCode;
      includeSlowInHealthyPlaylist?: boolean;
    };

    const mode = body.mode === 'remote' ? 'remote' : 'fixture';
    const allowedRegions: RegionCode[] = ['bd', 'in', 'sg', 'us', 'eu'];
    const primaryRegion: RegionCode =
      body.primaryRegion && allowedRegions.includes(body.primaryRegion)
        ? body.primaryRegion
        : 'us';

    let validatedSourceUrl: string | undefined;
    if (mode === 'remote') {
      const rawUrl = (body.sourceUrl ?? '').trim() || process.env.IPTV_SOURCE_URL || '';
      if (!rawUrl) {
        res.status(400).json({ error: 'Provide a valid HTTP or HTTPS playlist URL.' });
        return;
      }
      try {
        validatedSourceUrl = validateExternalUrl(rawUrl, false).toString();
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Invalid playlist URL.',
        });
        return;
      }
    }

    const clamp = (val: unknown, min: number, max: number, fallback: number) => {
      const num = typeof val === 'number' ? val : Number.parseInt(String(val ?? ''), 10);
      if (!Number.isFinite(num)) return fallback;
      return Math.min(max, Math.max(min, Math.round(num)));
    };

    const controller = new AbortController();
    activeAbortController = controller;

    currentProgress = {
      active: true,
      scanId: null,
      phase: 'fetching',
      totalChannels: 0,
      checkedChannels: 0,
      workingCount: 0,
      failedCount: 0,
      startedAt: new Date().toISOString(),
      error: null,
    };

    const previousReport = await readJsonSafe<HealthReport>(path.join(GENERATED_DIR, 'health.json'));

    // Start async execution and respond immediately so the client can poll progress smoothly.
    res.status(202).json({ started: true, mode });

    void (async () => {
      let fixture: Awaited<ReturnType<typeof startFixtureStreamServer>> | null = null;
      try {
        if (mode === 'fixture') {
          fixture = await startFixtureStreamServer({ slowDelayMs: 950, hangDelayMs: 4500 });
        }

        const config: ScanConfig = {
          sourceUrl: validatedSourceUrl,
          sourceKind: mode,
          sourceLabel:
            mode === 'fixture'
              ? 'Multi-Region Verification Fixture'
              : new URL(validatedSourceUrl!).hostname,
          primaryRegion,
          concurrency: clamp(body.concurrency, 1, 24, 6),
          connectTimeoutMs: clamp(body.connectTimeoutMs, 500, 20000, mode === 'fixture' ? 1800 : 8000),
          streamTimeoutMs: clamp(body.streamTimeoutMs, 500, 25000, mode === 'fixture' ? 2200 : 12000),
          retries: clamp(body.retries, 0, 5, mode === 'fixture' ? 1 : 2),
          backoffBaseMs: mode === 'fixture' ? 60 : 400,
          rateLimitMs: mode === 'fixture' ? 15 : 150,
          slowThresholdMs: clamp(body.slowThresholdMs, 100, 15000, mode === 'fixture' ? 700 : 2500),
          maxBytesPerProbe: 64 * 1024,
          useFfprobe: mode === 'fixture' ? false : body.useFfprobe !== false,
          maxChannels: clamp(body.maxChannels, 0, 500, mode === 'remote' ? 40 : 0),
          includeSlowInHealthyPlaylist: body.includeSlowInHealthyPlaylist !== false,
          includeRegionRestrictedInHealthyPlaylist: false,
          allowLocalNetwork: mode === 'fixture',
          regionalEndpoints: parseRegionalEndpointsEnv(process.env.HIKARU_REGIONAL_ENDPOINTS_JSON),
          regionalAuthToken: process.env.HIKARU_REGIONAL_AUTH_TOKEN || undefined,
          signal: controller.signal,
        };

        await runHealthScan({
          config,
          playlistOverride: fixture?.playlist,
          outDirs: [GENERATED_DIR, PUBLIC_GENERATED_DIR],
          historyPath: HISTORY_PATH,
          readmePath: README_PATH,
          previousHash: previousReport?.contentHash,
          regionalResultsOverride: fixture?.regionalOverrides,
          onProgress: (p) => {
            currentProgress = p;
          },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Scan failed.';
        currentProgress = {
          ...currentProgress,
          active: false,
          phase: controller.signal.aborted ? 'cancelled' : 'failed',
          error: message,
        };
      } finally {
        if (fixture) {
          await fixture.close().catch(() => {});
        }
        activeAbortController = null;
      }
    })();
  });

  // Server-only GitHub publishing status (never leaks token value)
  app.get('/api/github/status', async (_req, res) => {
    const tokenConfigured = Boolean(process.env.GITHUB_TOKEN?.trim());
    const repoOwner = process.env.GITHUB_REPO_OWNER?.trim() || null;
    const repoName = process.env.GITHUB_REPO_NAME?.trim() || 'Hikaru-IPTV';

    let username: string | null = null;
    if (tokenConfigured) {
      try {
        const ghResp = await fetch('https://api.github.com/user', {
          headers: {
            Authorization: `Bearer ${process.env.GITHUB_TOKEN!.trim()}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'Hikaru-IPTV-Monitor/1.0',
          },
        });
        if (ghResp.ok) {
          const user = (await ghResp.json()) as { login?: string };
          username = user.login ?? null;
        }
      } catch {
        username = null;
      }
    }

    res.json({
      tokenConfigured,
      repoOwner: repoOwner ?? username,
      repoName,
      authenticatedUser: username,
    });
  });

  app.post('/api/github/publish', async (req, res) => {
    const token = process.env.GITHUB_TOKEN?.trim();
    if (!token) {
      res.status(503).json({
        error:
          'GITHUB_TOKEN is not configured in the server environment. Add it via Secrets to enable direct publishing to the standalone Hikaru-IPTV repository.',
      });
      return;
    }

    const triggerScan = Boolean((req.body as { triggerScan?: boolean } | undefined)?.triggerScan);
    const repoName = (process.env.GITHUB_REPO_NAME?.trim() || 'Hikaru-IPTV').replace(
      /[^A-Za-z0-9._-]/g,
      ''
    );
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Hikaru-IPTV-Monitor/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    };

    try {
      const userResp = await fetch('https://api.github.com/user', { headers });
      if (!userResp.ok) {
        res.status(401).json({ error: 'Configured GITHUB_TOKEN could not authenticate with GitHub API.' });
        return;
      }
      const user = (await userResp.json()) as { login: string };
      const owner = process.env.GITHUB_REPO_OWNER?.trim() || user.login;
      const repoSlug = `${owner}/${repoName}`;
      const apiBase = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`;

      // Ensure repository exists (create public standalone repo if 404).
      let repoResp = await fetch(apiBase, { headers });
      let createdRepo = false;
      if (repoResp.status === 404) {
        repoResp = await fetch('https://api.github.com/user/repos', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: repoName,
            description:
              'Automated multi-region IPTV playlist health monitoring system with lossless metadata preservation, M3U/JSON/CSV outputs, and GitHub Pages dashboard.',
            private: false,
            auto_init: true,
            has_issues: true,
            has_pages: true,
          }),
        });
        if (!repoResp.ok) {
          const detail = await repoResp.text().catch(() => '');
          res.status(502).json({
            error: `Failed to create repository ${repoSlug} (HTTP ${repoResp.status}). ${detail.slice(0, 180)}`,
          });
          return;
        }
        createdRepo = true;
        // Brief pause for GitHub to finish initializing default branch commit.
        await new Promise((r) => setTimeout(r, 1500));
      } else if (!repoResp.ok) {
        res.status(502).json({ error: `Failed to inspect repository ${repoSlug} (HTTP ${repoResp.status}).` });
        return;
      }

      const repoInfo = (await repoResp.json()) as { default_branch?: string };
      const defaultBranch = repoInfo.default_branch || 'main';

      // Preserve live remote scan outputs on GitHub when the local workspace only contains a fixture report.
      const localReport = await readJsonSafe<HealthReport>(path.join(GENERATED_DIR, 'health.json'));
      const preserveRemoteDataOption = (req.body as { preserveRemoteData?: boolean } | undefined)?.preserveRemoteData;
      let preserveRemoteData = false;
      let readmeReport: HealthReport | null = localReport;

      if (!createdRepo && preserveRemoteDataOption !== false && localReport?.sourceKind !== 'remote') {
        try {
          const remoteHealthResp = await fetch(
            `https://raw.githubusercontent.com/${repoSlug}/${encodeURIComponent(defaultBranch)}/generated/health.json`,
            { signal: AbortSignal.timeout(8000) }
          );
          if (remoteHealthResp.ok) {
            const remoteReport = (await remoteHealthResp.json()) as HealthReport;
            if (remoteReport?.sourceKind === 'remote' && Array.isArray(remoteReport.channels)) {
              preserveRemoteData = true;
              readmeReport = remoteReport;
            }
          }
        } catch {
          // If remote report cannot be read, fall back cleanly to local report.
        }
      }

      // Refresh README status links with the real GitHub raw & Pages URLs before publishing.
      if (readmeReport) {
        const { updateReadmeStatus } = await import('./src/core/outputs.ts');
        await updateReadmeStatus(README_PATH, readmeReport, repoSlug);
      }

      // Collect standalone repository files strictly excluding secrets, lockfiles, node_modules, dist, .git.
      const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist']);
      const SKIP_FILES = new Set(['.env', '.env.local', '.env.production', 'bun.lock', 'bun.lockb', 'metadata.json']);

      const collected: Array<{ relPath: string; content: Buffer }> = [];
      async function walk(dir: string, prefix: string) {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (
            preserveRemoteData &&
            (relPath === 'generated' ||
              relPath === 'public/generated' ||
              relPath === 'data/history.json')
          ) {
            continue;
          }
          if (entry.isDirectory()) {
            if (SKIP_DIRS.has(entry.name)) continue;
            await walk(path.join(dir, entry.name), relPath);
          } else if (entry.isFile()) {
            if (SKIP_FILES.has(entry.name) || (entry.name.startsWith('.env.') && entry.name !== '.env.example')) {
              continue;
            }
            const fullPath = path.join(dir, entry.name);
            const buf = await fs.readFile(fullPath);
            collected.push({ relPath, content: buf });
          }
        }
      }
      await walk(ROOT_DIR, '');

      // Fetch current HEAD ref commit & tree (if branch exists).
      const refResp = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(defaultBranch)}`, { headers });
      let parentSha: string | null = null;
      let baseTreeSha: string | null = null;
      if (refResp.ok) {
        const refData = (await refResp.json()) as { object?: { sha?: string } };
        parentSha = refData.object?.sha ?? null;
        if (parentSha) {
          const commitResp = await fetch(`${apiBase}/git/commits/${parentSha}`, { headers });
          if (commitResp.ok) {
            const commitData = (await commitResp.json()) as { tree?: { sha?: string } };
            baseTreeSha = commitData.tree?.sha ?? null;
          }
        }
      }

      // Upload blobs in small batches.
      const treeItems: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];
      const failedFiles: string[] = [];
      for (const file of collected) {
        const blobResp = await fetch(`${apiBase}/git/blobs`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            content: file.content.toString('base64'),
            encoding: 'base64',
          }),
        });
        if (!blobResp.ok) {
          failedFiles.push(`${file.relPath} (HTTP ${blobResp.status})`);
          continue;
        }
        const blobData = (await blobResp.json()) as { sha: string };
        treeItems.push({
          path: file.relPath,
          mode: '100644',
          type: 'blob',
          sha: blobData.sha,
        });
      }

      if (treeItems.length === 0) {
        res.status(502).json({
          error: `No files could be uploaded to ${repoSlug}. Check token permissions (Contents: Read and write).`,
          failedFiles,
        });
        return;
      }

      const treePayload: Record<string, unknown> = { tree: treeItems };
      if (baseTreeSha) treePayload.base_tree = baseTreeSha;
      const treeResp = await fetch(`${apiBase}/git/trees`, {
        method: 'POST',
        headers,
        body: JSON.stringify(treePayload),
      });
      if (!treeResp.ok) {
        const detail = await treeResp.text().catch(() => '');
        res.status(502).json({
          error: `Failed to create Git tree on ${repoSlug} (HTTP ${treeResp.status}). ${detail.slice(0, 180)}`,
        });
        return;
      }
      const treeData = (await treeResp.json()) as { sha: string };

      const commitPayload: Record<string, unknown> = {
        message: createdRepo
          ? 'feat: initial standalone Hikaru-IPTV health monitoring repository'
          : 'chore(sync): update Hikaru-IPTV source, workflows, reports, and README',
        tree: treeData.sha,
      };
      if (parentSha) commitPayload.parents = [parentSha];

      const newCommitResp = await fetch(`${apiBase}/git/commits`, {
        method: 'POST',
        headers,
        body: JSON.stringify(commitPayload),
      });
      if (!newCommitResp.ok) {
        res.status(502).json({ error: `Failed to create commit on ${repoSlug} (HTTP ${newCommitResp.status}).` });
        return;
      }
      const newCommit = (await newCommitResp.json()) as { sha: string };

      // Update or create branch ref.
      const updateRefResp = parentSha
        ? await fetch(`${apiBase}/git/refs/heads/${encodeURIComponent(defaultBranch)}`, {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ sha: newCommit.sha, force: false }),
          })
        : await fetch(`${apiBase}/git/refs`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ref: `refs/heads/${defaultBranch}`, sha: newCommit.sha }),
          });

      if (!updateRefResp.ok) {
        const detail = await updateRefResp.text().catch(() => '');
        res.status(502).json({
          error: `Failed to update branch ${defaultBranch} (HTTP ${updateRefResp.status}). ${detail.slice(0, 180)}`,
        });
        return;
      }

      // Best-effort: enable Actions write permissions so scheduled scans can commit back.
      let actionsWriteEnabled = false;
      try {
        const wfPermResp = await fetch(`${apiBase}/actions/permissions/workflow`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ default_workflow_permissions: 'write', can_approve_pull_request_reviews: false }),
        });
        actionsWriteEnabled = wfPermResp.ok;
      } catch {
        actionsWriteEnabled = false;
      }

      // Best-effort: enable GitHub Pages via GitHub Actions.
      let pagesEnabled = false;
      let pagesUrl = `https://${owner.toLowerCase()}.github.io/${repoName}/`;
      try {
        const pagesResp = await fetch(`${apiBase}/pages`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ build_type: 'workflow' }),
        });
        if (pagesResp.ok) {
          const pagesData = (await pagesResp.json()) as { html_url?: string };
          pagesUrl = pagesData.html_url || pagesUrl;
          pagesEnabled = true;
        } else if (pagesResp.status === 409) {
          pagesEnabled = true;
        }
      } catch {
        pagesEnabled = false;
      }

      // Optional: dispatch initial scan.yml workflow right away.
      let scanDispatched = false;
      if (triggerScan) {
        try {
          const dispResp = await fetch(`${apiBase}/actions/workflows/scan.yml/dispatches`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ref: defaultBranch }),
          });
          scanDispatched = dispResp.ok;
        } catch {
          scanDispatched = false;
        }
      }

      res.json({
        ok: true,
        createdRepo,
        repositoryUrl: `https://github.com/${repoSlug}`,
        branch: defaultBranch,
        commitSha: newCommit.sha,
        uploadedCount: treeItems.length,
        failedFiles,
        actionsWriteEnabled,
        pagesEnabled,
        pagesUrl,
        scanDispatched,
        preservedRemoteData: preserveRemoteData,
        rawUrls: {
          workingPlaylistM3u: `https://raw.githubusercontent.com/${repoSlug}/${defaultBranch}/generated/Hikaru-IPTV(Working).m3u`,
          allPlaylistM3u: `https://raw.githubusercontent.com/${repoSlug}/${defaultBranch}/generated/Hikaru-IPTV(All).m3u`,
          inconsistentPlaylistM3u: `https://raw.githubusercontent.com/${repoSlug}/${defaultBranch}/generated/Hikaru-IPTV(Inconsistent).m3u`,
          unavailablePlaylistM3u: `https://raw.githubusercontent.com/${repoSlug}/${defaultBranch}/generated/Hikaru-IPTV(Unavailable).m3u`,
          playlistM3u: `https://raw.githubusercontent.com/${repoSlug}/${defaultBranch}/generated/playlist.m3u`,
          fullPlaylistM3u: `https://raw.githubusercontent.com/${repoSlug}/${defaultBranch}/generated/full-playlist.m3u`,
          healthJson: `https://raw.githubusercontent.com/${repoSlug}/${defaultBranch}/generated/health.json`,
          reportCsv: `https://raw.githubusercontent.com/${repoSlug}/${defaultBranch}/generated/report.csv`,
        },
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'GitHub API request failed.',
      });
    }
  });

  // Mount Vite middleware in development, static dist/ in production.
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

const PORT = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;

createApp()
  .then((app) => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Hikaru-IPTV server listening on http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Failed to start Hikaru-IPTV server:', err);
    process.exit(1);
  });
