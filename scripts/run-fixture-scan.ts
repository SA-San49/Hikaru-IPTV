import path from 'node:path';
import { startFixtureStreamServer } from '../src/core/fixture-server.ts';
import { runHealthScan } from '../src/core/runner.ts';

async function main() {
  const fixture = await startFixtureStreamServer({ slowDelayMs: 950, hangDelayMs: 4500 });
  try {
    const result = await runHealthScan({
      config: {
        sourceKind: 'fixture',
        sourceLabel: 'Multi-Region Verification Fixture',
        primaryRegion: 'us',
        concurrency: 6,
        connectTimeoutMs: 1800,
        streamTimeoutMs: 2200,
        retries: 1,
        backoffBaseMs: 60,
        rateLimitMs: 15,
        slowThresholdMs: 700,
        maxBytesPerProbe: 64 * 1024,
        useFfprobe: false,
        maxChannels: 0,
        includeSlowInHealthyPlaylist: false,
        includeRegionRestrictedInHealthyPlaylist: false,
        allowLocalNetwork: true,
        regionalEndpoints: {},
      },
      playlistOverride: fixture.playlist,
      outDirs: [path.resolve('generated'), path.resolve('public/generated')],
      historyPath: path.resolve('data/history.json'),
      readmePath: path.resolve('README.md'),
      regionalResultsOverride: fixture.regionalOverrides,
    });

    const s = result.report.summary;
    console.log(
      `Fixture scan finished in ${(result.report.durationMs / 1000).toFixed(2)}s — ` +
        `Total=${s.total} WORKING=${s.working} SLOW=${s.slow} UNSTABLE=${s.unstable} ` +
        `REGION_RESTRICTED=${s.regionRestricted} UNAVAILABLE=${s.unavailable} INCONCLUSIVE=${s.inconclusive} ` +
        `Redacted=${s.redactedUrlCount} README_UPDATED=${result.readmeUpdated}`
    );
  } finally {
    await fixture.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
