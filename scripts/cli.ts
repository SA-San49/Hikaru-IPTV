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
  if (!value) return fallback;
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

  const primaryRegion = (parseArg(args, '--region') ??
    process.env.HIKARU_PRIMARY_REGION ??
    'us') as RegionCode;

  const config: ScanConfig = {
    sourceUrl: fixturePath ? undefined : sourceUrl,
    sourceKind: fixturePath ? 'fixture' : 'remote',
    sourceLabel: fixturePath ? path.basename(fixturePath) : new URL(sourceUrl).hostname,
    primaryRegion,
    concurrency: parseIntOrDefault(parseArg(args, '--concurrency') ?? process.env.HIKARU_CONCURRENCY, 8),
    connectTimeoutMs: parseIntOrDefault(
      parseArg(args, '--timeout-ms') ?? process.env.HIKARU_CONNECT_TIMEOUT_MS,
      8000
    ),
    streamTimeoutMs: parseIntOrDefault(
      parseArg(args, '--stream-timeout-ms') ?? process.env.HIKARU_STREAM_TIMEOUT_MS,
      12000
    ),
    retries: parseIntOrDefault(parseArg(args, '--retries') ?? process.env.HIKARU_RETRIES, 2),
    backoffBaseMs: parseIntOrDefault(process.env.HIKARU_BACKOFF_BASE_MS, 400),
    rateLimitMs: parseIntOrDefault(
      parseArg(args, '--rate-limit-ms') ?? process.env.HIKARU_RATE_LIMIT_MS,
      150
    ),
    slowThresholdMs: parseIntOrDefault(process.env.HIKARU_SLOW_THRESHOLD_MS, 2500),
    maxBytesPerProbe: parseIntOrDefault(process.env.HIKARU_MAX_BYTES_PER_PROBE, 128 * 1024),
    useFfprobe:
      (parseArg(args, '--use-ffprobe') ?? process.env.HIKARU_USE_FFPROBE ?? 'true').toLowerCase() !==
      'false',
    maxChannels: parseIntOrDefault(
      parseArg(args, '--max-channels') ?? process.env.HIKARU_MAX_CHANNELS,
      0
    ),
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

  console.log(`Starting Hikaru-IPTV scan (${config.sourceKind}: ${config.sourceLabel})`);
  const result = await runHealthScan({
    config,
    fixturePath: fixturePath ? path.resolve(fixturePath) : undefined,
    outDirs,
    historyPath,
    readmePath,
    repoSlug,
    skipIfUnchanged,
    previousHash,
    onProgress: (p) => {
      if (p.phase === 'probing' && p.totalChannels > 0 && p.checkedChannels % 25 === 0) {
        console.log(`Progress: ${p.checkedChannels}/${p.totalChannels} checked (${p.workingCount} healthy)`);
      }
    },
  });

  const s = result.report.summary;
  console.log(
    `Scan complete in ${(result.report.durationMs / 1000).toFixed(2)}s — ` +
      `Total=${s.total} WORKING=${s.working} SLOW=${s.slow} UNSTABLE=${s.unstable} ` +
      `REGION_RESTRICTED=${s.regionRestricted} UNAVAILABLE=${s.unavailable} INCONCLUSIVE=${s.inconclusive}`
  );
  console.log(`Content hash: ${result.report.contentHash} (changed=${result.changed}, readmeUpdated=${result.readmeUpdated})`);
}

main().catch((err) => {
  console.error(`Scan failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
  process.exit(1);
});
