import fs from 'node:fs/promises';
import path from 'node:path';
import { probeChannelWithRetries, runWithConcurrency } from '../src/core/checker.ts';
import { loadPlaylistFromFile, fetchPlaylistFromUrl } from '../src/core/fetcher.ts';
import { atomicWriteFile } from '../src/core/outputs.ts';
import { SUPPORTED_REGIONS, type RegionCode, type RegionalTestResult, type ScanConfig } from '../src/core/types.ts';

function parseArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

/**
 * Runs stream availability checks from a single authorized regional runner
 * (Bangladesh, India, Singapore, United States, or Europe) and writes a JSON
 * artifact to be merged into the primary health report.
 */
async function main() {
  const args = process.argv.slice(2);
  const region = (parseArg(args, '--region') ?? process.env.HIKARU_REGION ?? 'sg') as RegionCode;
  const regionDef = SUPPORTED_REGIONS.find((r) => r.code === region);
  if (!regionDef) {
    throw new Error(`Unsupported region "${region}". Expected one of: bd, in, sg, us, eu.`);
  }

  const outPath = path.resolve(parseArg(args, '--out') ?? `regional-results/${region}.json`);
  const sourceUrl = parseArg(args, '--source') ?? process.env.IPTV_SOURCE_URL;
  const fixturePath = parseArg(args, '--fixture');
  const maxChannels = Number.parseInt(parseArg(args, '--max-channels') ?? '0', 10) || 0;
  const slowThresholdMs = Number.parseInt(process.env.HIKARU_SLOW_THRESHOLD_MS ?? '2500', 10) || 2500;

  let playlist;
  if (fixturePath) {
    playlist = (await loadPlaylistFromFile(path.resolve(fixturePath))).playlist;
  } else if (sourceUrl) {
    playlist = (await fetchPlaylistFromUrl({ url: sourceUrl, timeoutMs: 15000 })).playlist;
  } else {
    throw new Error('Provide --source <url> or --fixture <path>.');
  }

  const pendingIdsRaw = parseArg(args, '--channel-ids-file');
  let targetChannels = playlist.channels;
  if (pendingIdsRaw) {
    const ids = JSON.parse(await fs.readFile(path.resolve(pendingIdsRaw), 'utf8')) as string[];
    const idSet = new Set(ids);
    targetChannels = targetChannels.filter((c) => idSet.has(c.id));
  }
  if (maxChannels > 0) {
    targetChannels = targetChannels.slice(0, maxChannels);
  }

  const config: ScanConfig = {
    sourceKind: fixturePath ? 'fixture' : 'remote',
    sourceLabel: regionDef.name,
    primaryRegion: region,
    concurrency: Number.parseInt(process.env.HIKARU_CONCURRENCY ?? '6', 10) || 6,
    connectTimeoutMs: Number.parseInt(process.env.HIKARU_CONNECT_TIMEOUT_MS ?? '8000', 10) || 8000,
    streamTimeoutMs: Number.parseInt(process.env.HIKARU_STREAM_TIMEOUT_MS ?? '10000', 10) || 10000,
    retries: 1,
    backoffBaseMs: 350,
    rateLimitMs: 150,
    slowThresholdMs,
    maxBytesPerProbe: 64 * 1024,
    useFfprobe: false,
    maxChannels,
    includeSlowInHealthyPlaylist: false,
    includeRegionRestrictedInHealthyPlaylist: false,
    allowLocalNetwork: Boolean(fixturePath) && args.includes('--allow-local'),
    regionalEndpoints: {},
  };

  const results: Record<string, RegionalTestResult> = {};
  await runWithConcurrency(targetChannels, config.concurrency, config.rateLimitMs, async (ch) => {
    const attempts = await probeChannelWithRetries(ch, config);
    const success = [...attempts].reverse().find((a) => a.accessible);
    const last = attempts[attempts.length - 1];
    results[ch.id] = {
      region: regionDef.code,
      regionName: regionDef.name,
      status: success
        ? success.totalDurationMs > slowThresholdMs
          ? 'SLOW'
          : 'AVAILABLE'
        : last?.errorCode === 'CONNECT_TIMEOUT' || last?.errorCode === 'STREAM_TIMEOUT'
          ? 'INCONCLUSIVE'
          : 'UNAVAILABLE',
      httpStatus: success?.httpStatus ?? last?.httpStatus ?? null,
      responseTimeMs: success?.totalDurationMs ?? last?.connectLatencyMs ?? null,
      mediaReceived: Boolean(success?.mediaReceived),
      checkedAt: new Date().toISOString(),
      runnerId: process.env.GITHUB_RUN_ID ? `gh-${region}-${process.env.GITHUB_RUN_ID}` : `local-${region}`,
      error: success ? null : last?.errorMessage ?? null,
    };
  });

  await atomicWriteFile(
    outPath,
    JSON.stringify({ region: regionDef.code, generatedAt: new Date().toISOString(), results }, null, 2) + '\n'
  );
  console.log(`Wrote ${Object.keys(results).length} regional checks for ${regionDef.name} to ${outPath}`);
}

main().catch((err) => {
  console.error(`Regional check failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
  process.exit(1);
});
