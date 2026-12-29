import fs from 'node:fs/promises';
import path from 'node:path';
import { parseRegionalEndpointsEnv } from '../src/core/regions.ts';
import { runHealthScan } from '../src/core/runner.ts';
import type { HealthReport, RegionCode, ScanConfig } from '../src/core/types.ts';

function parseArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function parseIntOrDefault(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

async function readPreviousHash(healthJsonPath: string): Promise<string | undefined> {
  try {
    const raw = await fs.readFile(healthJsonPath, 'utf8');
    const report = JSON.parse(raw) as Partial<HealthReport>;
    return typeof report.contentHash === 'string' ? report.contentHash : undefined;
  } catch {
    return undefined;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const fixturePath = parseArg(args, '--fixture');
  const sourceUrl =
    parseArg(args, '--source') ??
    process.env.IPTV_SOURCE_URL ??
    'https://iptv-org.github.io/iptv/index.m3u';
  const outDir = path.resolve(parseArg(args, '--out-dir') ?? 'generated');
  const mirrorPublic = hasFlag(args, '--mirror-public');
  const historyPath = path.resolve(parseArg(args, '--history') ?? 'data/history.json');
  const readmePath = hasFlag(args, '--update-readme')
    ? path.resolve(parseArg(args, '--readme') ?? 'README.md')
    : undefined;
  const skipIfUnchanged = hasFlag(args, '--skip-if-unchanged');
  const repoSlug = parseArg(args, '--repo-slug') ?? process.env.GITHUB_REPOSITORY;

  const shardIndexRaw = parseArg(args, '--shard-index') ?? process.env.HIKARU_SHARD_INDEX;
  const shardTotalRaw = parseArg(args, '--shard-total') ?? process.env.HIKARU_SHARD_TOTAL;
  const shardIndex = shardIndexRaw !== undefined && shardIndexRaw !== '' ? Number.parseInt(shardIndexRaw, 10) : undefined;
  const shardTotal = shardTotalRaw !== undefined && shardTotalRaw !== '' ? Number.parseInt(shardTotalRaw, 10) : undefined;
  const shardOutRaw = parseArg(args, '--shard-out');
  const shardOutPath = shardOutRaw
    ? path.resolve(shardOutRaw)
    : shardIndex !== undefined && shardTotal !== undefined && shardTotal > 1
      ? path.join(outDir, 'shards', `shard-${shardIndex}.json`)
      : undefined;

  const maxRuntimeMinutes = parseIntOrDefault(
    parseArg(args, '--max-runtime-minutes') ?? process.env.HIKARU_MAX_RUNTIME_MINUTES,
    0
  );
  const deadlineAtMs =
    maxRuntimeMinutes > 0 ? Date.now() + maxRuntimeMinutes * 60 * 1000 : undefined;

  const primaryRegion = (parseArg(args, '--region') ??
    process.env.HIKARU_PRIMARY_REGION ??
    'us') as RegionCode;

  const ffprobeModeRaw = (
    parseArg(args, '--ffprobe-mode') ??
    process.env.HIKARU_FFPROBE_MODE ??
    'fallback'
  ).toLowerCase();
  const ffprobeMode: 'always' | 'fallback' | 'off' =
    ffprobeModeRaw === 'always' || ffprobeModeRaw === 'off' ? ffprobeModeRaw : 'fallback';

  const config: ScanConfig = {
    sourceUrl: fixturePath ? undefined : sourceUrl,
    sourceKind: fixturePath ? 'fixture' : 'remote',
    sourceLabel: fixturePath ? path.basename(fixturePath) : new URL(sourceUrl).hostname,
    primaryRegion,
    concurrency: Math.max(
      1,
      parseIntOrDefault(parseArg(args, '--concurrency') ?? process.env.HIKARU_CONCURRENCY, 32)
    ),
    maxPerHost: Math.max(
      1,
      parseIntOrDefault(parseArg(args, '--max-per-host') ?? process.env.HIKARU_MAX_PER_HOST, 3)
    ),
    connectTimeoutMs: parseIntOrDefault(
      parseArg(args, '--timeout-ms') ?? process.env.HIKARU_CONNECT_TIMEOUT_MS,
      5000
    ),
    streamTimeoutMs: parseIntOrDefault(
      parseArg(args, '--stream-timeout-ms') ?? process.env.HIKARU_STREAM_TIMEOUT_MS,
      7000
    ),
    retries: parseIntOrDefault(parseArg(args, '--retries') ?? process.env.HIKARU_RETRIES, 1),
    backoffBaseMs: parseIntOrDefault(process.env.HIKARU_BACKOFF_BASE_MS, 250),
    rateLimitMs: parseIntOrDefault(
      parseArg(args, '--rate-limit-ms') ?? process.env.HIKARU_RATE_LIMIT_MS,
      15
    ),
    slowThresholdMs: parseIntOrDefault(process.env.HIKARU_SLOW_THRESHOLD_MS, 2500),
    maxBytesPerProbe: parseIntOrDefault(process.env.HIKARU_MAX_BYTES_PER_PROBE, 64 * 1024),
    useFfprobe:
      ffprobeMode !== 'off' &&
      (parseArg(args, '--use-ffprobe') ?? process.env.HIKARU_USE_FFPROBE ?? 'true').toLowerCase() !==
        'false',
    ffprobeMode,
    maxChannels: parseIntOrDefault(
      parseArg(args, '--max-channels') ?? process.env.HIKARU_MAX_CHANNELS,
      0
    ),
    deadlineAtMs,
    includeSlowInHealthyPlaylist:
      (process.env.HIKARU_INCLUDE_SLOW ?? 'false').toLowerCase() === 'true',
    includeRegionRestrictedInHealthyPlaylist:
      (process.env.HIKARU_INCLUDE_REGION_RESTRICTED ?? 'false').toLowerCase() === 'true',
    allowLocalNetwork: Boolean(fixturePath) && hasFlag(args, '--allow-local'),
    regionalEndpoints: parseRegionalEndpointsEnv(process.env.HIKARU_REGIONAL_ENDPOINTS_JSON),
    regionalAuthToken: process.env.HIKARU_REGIONAL_AUTH_TOKEN || undefined,
  };

  const controller = new AbortController();
  const handleSignal = () => {
    console.log('\nReceived termination signal, cancelling scan gracefully...');
    controller.abort();
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);
  config.signal = controller.signal;

  const outDirs = mirrorPublic ? [outDir, path.resolve('public/generated')] : [outDir];
  const previousHash = await readPreviousHash(path.join(outDir, 'health.json'));

  const shardLabel =
    shardIndex !== undefined && shardTotal !== undefined && shardTotal > 1
      ? ` [shard ${shardIndex}/${shardTotal}]`
      : '';
  console.log(
    `Starting Hikaru-IPTV scan${shardLabel} (${config.sourceKind}: ${config.sourceLabel}, concurrency=${config.concurrency}, maxPerHost=${config.maxPerHost}, ffprobeMode=${config.ffprobeMode})`
  );

  const result = await runHealthScan({
    config,
    fixturePath: fixturePath ? path.resolve(fixturePath) : undefined,
    outDirs,
    historyPath,
    readmePath,
    repoSlug,
    skipIfUnchanged,
    previousHash,
    shardIndex,
    shardTotal,
    shardOutPath,
    onProgress: (p) => {
      if (p.phase === 'probing' && p.totalChannels > 0 && p.checkedChannels % 100 === 0) {
        console.log(
          `Progress${shardLabel}: ${p.checkedChannels}/${p.totalChannels} checked (${p.workingCount} healthy)`
        );
      }
    },
  });

  const s = result.report.summary;
  console.log(
    `Scan complete${shardLabel} in ${(result.report.durationMs / 1000).toFixed(2)}s — ` +
      `Total=${s.total} WORKING=${s.working} SLOW=${s.slow} UNSTABLE=${s.unstable} ` +
      `REGION_RESTRICTED=${s.regionRestricted} UNAVAILABLE=${s.unavailable} INCONCLUSIVE=${s.inconclusive}`
  );
  if (result.shardResult) {
    console.log(
      `Shard slice [${result.shardResult.sliceStart}..${result.shardResult.sliceEnd}) of ${result.shardResult.sourceTotal} ` +
        `saved to ${shardOutPath} (timedOutGracefully=${result.shardResult.timedOutGracefully})`
    );
  } else {
    console.log(
      `Content hash: ${result.report.contentHash} (changed=${result.changed}, readmeUpdated=${result.readmeUpdated})`
    );
  }
}

main().catch((err) => {
  console.error(`Scan failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
  process.exit(1);
});
