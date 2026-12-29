import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { updateChannelHistory } from '../src/core/classifier.ts';
import { fetchPlaylistFromUrl, loadPlaylistFromFile } from '../src/core/fetcher.ts';
import {
  buildGeneratedArtifacts,
  loadHistoryStore,
  saveHistoryStore,
  updateReadmeStatus,
  writeGeneratedArtifacts,
} from '../src/core/outputs.ts';
import { mergeShardReports } from '../src/core/sharding.ts';
import type { HealthReport, RegionCode, ShardScanResult } from '../src/core/types.ts';

function parseArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

async function loadShardFilesRecursively(dir: string): Promise<ShardScanResult[]> {
  const found: ShardScanResult[] = [];
  async function walk(current: string) {
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.json') && entry.name.includes('shard')) {
        try {
          const raw = await fs.readFile(fullPath, 'utf8');
          const parsed = JSON.parse(raw) as ShardScanResult;
          if (parsed && Array.isArray(parsed.channels) && typeof parsed.shardIndex === 'number') {
            found.push(parsed);
          }
        } catch (err) {
          console.warn(
            `Skipping unreadable shard file ${entry.name}: ${err instanceof Error ? err.message : 'invalid JSON'}`
          );
        }
      }
    }
  }
  await walk(dir);
  return found;
}

async function readPreviousReport(healthJsonPath: string): Promise<HealthReport | null> {
  try {
    const raw = await fs.readFile(healthJsonPath, 'utf8');
    const parsed = JSON.parse(raw) as HealthReport;
    return parsed && Array.isArray(parsed.channels) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Merges one or more shard JSON artifacts into the latest generated/health.json,
 * regenerating playlist.m3u, full-playlist.m3u, health.json, report.csv, data/history.json,
 * and README.md atomically without losing results from unaffected shards.
 */
async function main() {
  const args = process.argv.slice(2);
  const fixturePath = parseArg(args, '--fixture');
  const sourceUrl =
    parseArg(args, '--source') ??
    process.env.IPTV_SOURCE_URL ??
    'https://iptv-org.github.io/iptv/index.m3u';
  const shardsDir = path.resolve(parseArg(args, '--shards-dir') ?? 'incoming-shards');
  const outDir = path.resolve(parseArg(args, '--out-dir') ?? 'generated');
  const mirrorPublic = hasFlag(args, '--mirror-public');
  const historyPath = path.resolve(parseArg(args, '--history') ?? 'data/history.json');
  const readmePath = hasFlag(args, '--update-readme')
    ? path.resolve(parseArg(args, '--readme') ?? 'README.md')
    : undefined;
  const repoSlug = parseArg(args, '--repo-slug') ?? process.env.GITHUB_REPOSITORY;

  const includeSlowInHealthyPlaylist =
    (process.env.HIKARU_INCLUDE_SLOW ?? 'true').toLowerCase() === 'true';
  const includeRegionRestrictedInHealthyPlaylist =
    (process.env.HIKARU_INCLUDE_REGION_RESTRICTED ?? 'false').toLowerCase() === 'true';

  const shards = await loadShardFilesRecursively(shardsDir);
  if (shards.length === 0) {
    throw new Error(`No valid shard JSON files found inside ${shardsDir}. Preserving previous outputs.`);
  }

  const loaded = fixturePath
    ? await loadPlaylistFromFile(path.resolve(fixturePath))
    : await fetchPlaylistFromUrl({ url: sourceUrl, timeoutMs: 20000 });

  const previousReport = await readPreviousReport(path.join(outDir, 'health.json'));
  const nowIso = new Date().toISOString();
  const scanId = `merge-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

  const merged = mergeShardReports({
    sourceChannels: loaded.playlist.channels,
    previousReport,
    shards,
    includeSlowInHealthyPlaylist,
    includeRegionRestrictedInHealthyPlaylist,
    sourceLabel: fixturePath ? path.basename(fixturePath) : new URL(sourceUrl).hostname,
    sourceKind: fixturePath ? 'fixture' : 'remote',
    primaryRegion: (process.env.HIKARU_PRIMARY_REGION ?? 'us') as RegionCode,
    scanId,
    startedAt: shards[0].startedAt ?? nowIso,
    completedAt: nowIso,
  });

  const artifacts = buildGeneratedArtifacts(loaded.playlist, merged.report, {
    includeSlowInHealthyPlaylist,
    includeRegionRestrictedInHealthyPlaylist,
  });
  merged.report.contentHash = artifacts.contentHash;

  const changed = !previousReport?.contentHash || previousReport.contentHash !== artifacts.contentHash;
  const outDirs = mirrorPublic ? [outDir, path.resolve('public/generated')] : [outDir];
  await writeGeneratedArtifacts(outDirs, artifacts);

  // Update history with newly scanned channels only.
  const history = await loadHistoryStore(historyPath);
  for (const shard of shards) {
    for (const ch of shard.channels) {
      history.channels[ch.id] = updateChannelHistory(
        history.channels[ch.id],
        ch.id,
        ch.status,
        ch.responseTimeMs,
        ch.lastCheckedAt
      );
    }
  }
  const s = merged.report.summary;
  history.updatedAt = nowIso;
  history.snapshots = [
    ...history.snapshots,
    {
      timestamp: nowIso,
      total: s.total,
      working: s.working,
      slow: s.slow,
      unstable: s.unstable,
      regionRestricted: s.regionRestricted,
      unavailable: s.unavailable,
      inconclusive: s.inconclusive,
      avgResponseTimeMs: s.avgResponseTimeMs,
    },
  ].slice(-60);
  await saveHistoryStore(historyPath, history);

  let readmeUpdated = false;
  if (readmePath) {
    readmeUpdated = await updateReadmeStatus(readmePath, merged.report, repoSlug);
  }

  console.log(
    `Merged ${shards.length} shard(s): updated=${merged.updatedFromShards}, preserved=${merged.preservedFromPrevious}, pending=${merged.pendingUnchecked}`
  );
  console.log(
    `Totals: Total=${s.total} WORKING=${s.working} SLOW=${s.slow} UNSTABLE=${s.unstable} ` +
      `REGION_RESTRICTED=${s.regionRestricted} UNAVAILABLE=${s.unavailable} INCONCLUSIVE=${s.inconclusive} ` +
      `WorkingM3U=${s.workingPlaylistCount ?? s.working + s.slow} ` +
      `InconsistentM3U=${s.inconsistentPlaylistCount ?? s.inconclusive + s.unstable} ` +
      `UnavailableM3U=${s.unavailablePlaylistCount ?? s.unavailable}`
  );
  console.log(`Content hash: ${artifacts.contentHash} (changed=${changed}, readmeUpdated=${readmeUpdated})`);
}

main().catch((err) => {
  console.error(`Merge failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
  process.exit(1);
});
