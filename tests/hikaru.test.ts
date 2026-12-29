import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { detectMediaSignature } from '../src/core/checker.ts';
import { classifyChannel } from '../src/core/classifier.ts';
import { buildValidMpegTsBuffer, startFixtureStreamServer } from '../src/core/fixture-server.ts';
import { parseM3U, serializeM3U } from '../src/core/m3u.ts';
import {
  computeContentHash,
  generateCsvReport,
  updateReadmeStatus,
} from '../src/core/outputs.ts';
import { runHealthScan } from '../src/core/runner.ts';
import { redactUrl, validateExternalUrl } from '../src/core/security.ts';

test('lossless M3U parsing and round-trip serialization preserves all metadata and custom attributes', () => {
  const raw = [
    '#EXTM3U url-tvg="https://epg.example/guide.xml" x-source="global"',
    '# Leading comment line',
    '#EXTINF:-1 tvg-id="Demo.1" tvg-name="Demo One" tvg-logo="https://img.example/logo.png" tvg-country="BD" tvg-language="Bengali" group-title="News, Live" x-custom-flag="alpha" x-epg-shift="+06:00",Demo One (HD, Stereo)',
    '#EXTVLCOPT:http-user-agent=CustomAgent/2.0',
    '#KODIPROP:inputstream.adaptive.license_type=clearkey',
    'https://stream.example.invalid/live/demo1.m3u8',
    '',
  ].join('\n');

  const parsed = parseM3U(raw);
  assert.equal(parsed.channels.length, 1);
  assert.equal(parsed.header.epgUrl, 'https://epg.example/guide.xml');
  assert.equal(parsed.malformedLines, 0);

  const ch = parsed.channels[0];
  assert.equal(ch.tvgId, 'Demo.1');
  assert.equal(ch.tvgName, 'Demo One');
  assert.equal(ch.tvgLogo, 'https://img.example/logo.png');
  assert.equal(ch.country, 'BD');
  assert.equal(ch.language, 'Bengali');
  assert.equal(ch.category, 'News, Live');
  assert.equal(ch.name, 'Demo One (HD, Stereo)');
  assert.equal(ch.attrMap['x-custom-flag'], 'alpha');
  assert.equal(ch.attrMap['x-epg-shift'], '+06:00');
  assert.deepEqual(ch.extraDirectives, [
    '#EXTVLCOPT:http-user-agent=CustomAgent/2.0',
    '#KODIPROP:inputstream.adaptive.license_type=clearkey',
  ]);

  const serialized = serializeM3U(parsed);
  assert.equal(serialized, raw);
});

test('URL redaction hides sensitive query tokens and credentials while SSRF guard blocks loopback', () => {
  const secret = redactUrl('https://user:pass@stream.example/live.m3u8?token=my_secret_123&sig=xyz&hd=1');
  assert.equal(secret.wasSensitive, true);
  assert.equal(secret.redacted.includes('my_secret_123'), false);
  assert.equal(secret.redacted.includes('pass'), false);
  assert.equal(secret.redacted.includes('hd=1'), true);

  assert.throws(() => validateExternalUrl('http://127.0.0.1:8080/playlist.m3u', false));
  assert.throws(() => validateExternalUrl('http://169.254.169.254/latest/meta-data', false));
  assert.throws(() => validateExternalUrl('file:///etc/passwd', false));
  assert.doesNotThrow(() => validateExternalUrl('https://iptv-org.github.io/iptv/index.m3u', false));
});

test('media signature detection rejects HTTP 200 HTML and accepts MPEG-TS and HLS', () => {
  const html = Buffer.from('<!doctype html><html><body>offline</body></html>');
  assert.equal(detectMediaSignature(html, 'text/html').isMedia, false);

  const empty = Buffer.alloc(0);
  assert.equal(detectMediaSignature(empty, 'video/mp2t').isMedia, false);

  const ts = buildValidMpegTsBuffer(4);
  const tsDet = detectMediaSignature(ts, 'video/mp2t');
  assert.equal(tsDet.isMedia, true);
  assert.equal(tsDet.kind, 'mpeg-ts');

  const hls = Buffer.from('#EXTM3U\n#EXTINF:4.0,\nchunk.ts\n');
  const hlsDet = detectMediaSignature(hls, 'application/vnd.apple.mpegurl');
  assert.equal(hlsDet.isMedia, true);
  assert.equal(hlsDet.kind, 'hls');
});

test('end-to-end scan validates working, slow, unstable, region-restricted, unavailable, inconclusive, CSV, M3U, and README updates', async () => {
  const fixture = await startFixtureStreamServer({ slowDelayMs: 280, hangDelayMs: 2500 });
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hikaru-iptv-test-'));

  try {
    const readmePath = path.join(tmpDir, 'README.md');
    await fs.writeFile(
      readmePath,
      '# Hikaru-IPTV\n\n<!-- HIKARU-STATUS:START -->\nold\n<!-- HIKARU-STATUS:END -->\n\nFooter\n',
      'utf8'
    );

    const outDir = path.join(tmpDir, 'generated');
    const historyPath = path.join(tmpDir, 'data', 'history.json');

    const result = await runHealthScan({
      config: {
        sourceKind: 'fixture',
        sourceLabel: 'local-mock-fixture',
        primaryRegion: 'us',
        concurrency: 4,
        connectTimeoutMs: 600,
        streamTimeoutMs: 900,
        retries: 1,
        backoffBaseMs: 30,
        rateLimitMs: 10,
        slowThresholdMs: 220,
        maxBytesPerProbe: 64 * 1024,
        useFfprobe: false,
        maxChannels: 0,
        includeSlowInHealthyPlaylist: false,
        includeRegionRestrictedInHealthyPlaylist: false,
        allowLocalNetwork: true,
        regionalEndpoints: {},
      },
      playlistOverride: fixture.playlist,
      outDirs: [outDir],
      historyPath,
      readmePath,
      repoSlug: 'example/Hikaru-IPTV',
      regionalResultsOverride: fixture.regionalOverrides,
    });

    const byId = new Map(result.report.channels.map((c) => [c.tvgId, c]));

    assert.equal(byId.get('NHKWorld.jp')?.status, 'WORKING');
    assert.equal(byId.get('SlowCinema.uk')?.status, 'SLOW');
    assert.equal(byId.get('FlakySports.eu')?.status, 'UNSTABLE');
    assert.equal(byId.get('GeoAsia.sg')?.status, 'REGION_RESTRICTED');
    assert.equal(byId.get('GeoBD.bd')?.status, 'REGION_RESTRICTED');
    assert.equal(byId.get('Fake200.us')?.status, 'UNAVAILABLE');
    assert.equal(byId.get('EmptyHls.jp')?.status, 'UNAVAILABLE');
    assert.equal(byId.get('Dead404.de')?.status, 'UNAVAILABLE');
    assert.equal(byId.get('TimeoutFeed.eu')?.status, 'INCONCLUSIVE');

    // Tokenized URL must be redacted in health.json and full-playlist.m3u and omitted from playlist.m3u
    const tokenChannel = byId.get('TokenFeed.us');
    assert.equal(tokenChannel?.hasSensitiveUrl, true);
    assert.equal(tokenChannel?.publicUrl.includes('super_secret_token_value'), false);

    const healthyM3u = await fs.readFile(path.join(outDir, 'playlist.m3u'), 'utf8');
    const fullM3u = await fs.readFile(path.join(outDir, 'full-playlist.m3u'), 'utf8');
    const healthJson = JSON.parse(await fs.readFile(path.join(outDir, 'health.json'), 'utf8'));
    const csv = await fs.readFile(path.join(outDir, 'report.csv'), 'utf8');
    const readme = await fs.readFile(readmePath, 'utf8');

    // Metadata survives full fetch -> check -> export cycle
    assert.ok(healthyM3u.includes('x-hikaru-source="public-fta"'));
    assert.ok(healthyM3u.includes('#EXTVLCOPT:http-user-agent=HikaruTestPlayer/1.0'));
    assert.ok(healthyM3u.includes('#KODIPROP:inputstream.adaptive.manifest_type=hls'));
    assert.equal(healthyM3u.includes('super_secret_token_value'), false);
    assert.equal(healthyM3u.includes('Fake200.us'), false);
    assert.equal(healthyM3u.includes('Dead404.de'), false);

    assert.equal(fullM3u.includes('super_secret_token_value'), false);
    assert.ok(fullM3u.includes('REDACTED'));
    assert.ok(fullM3u.includes('Dead404.de'));

    assert.equal(healthJson.channels.length, fixture.playlist.channels.length);
    assert.ok(csv.startsWith('channel_id,tvg_id,name,country,language,category,status'));
    assert.equal(csv.trim().split('\n').length, fixture.playlist.channels.length + 1);

    // README auto-update preserves footer & writes links/metrics
    assert.ok(readme.includes('## Latest Health Scan Status'));
    assert.ok(readme.includes('https://raw.githubusercontent.com/example/Hikaru-IPTV/main/generated/playlist.m3u'));
    assert.ok(readme.includes('Footer'));

    // Content hash stability check
    const hashA = computeContentHash(healthyM3u, fullM3u, result.report.channels);
    const hashB = computeContentHash(healthyM3u, fullM3u, result.report.channels);
    assert.equal(hashA, hashB);

    // Standalone CSV generator matches saved report
    assert.equal(generateCsvReport(result.report.channels), csv);
  } finally {
    await fixture.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('classifier marks historical repeat failures as UNSTABLE and missing regional runners as INCONCLUSIVE on 403', () => {
  const geo403 = classifyChannel({
    attempts: [
      {
        attempt: 1,
        timestamp: new Date().toISOString(),
        connected: true,
        httpStatus: 403,
        connectLatencyMs: 90,
        timeToFirstByteMs: null,
        totalDurationMs: 95,
        mediaReceived: false,
        accessible: false,
        errorCode: 'HTTP_403',
        errorMessage: 'Stream returned HTTP 403',
        probe: { method: 'none', mediaDataReceived: false, bytesSampled: 0, contentType: null, codecVideo: null, codecAudio: null, resolution: null, segmentChecked: false },
      },
    ],
    regionalResults: [],
    slowThresholdMs: 2500,
    history: undefined,
    regionalTestingConfigured: false,
  });
  assert.equal(geo403.status, 'INCONCLUSIVE');

  const historicallyFlaky = classifyChannel({
    attempts: [
      {
        attempt: 1,
        timestamp: new Date().toISOString(),
        connected: true,
        httpStatus: 200,
        connectLatencyMs: 60,
        timeToFirstByteMs: 80,
        totalDurationMs: 110,
        mediaReceived: true,
        accessible: true,
        errorCode: null,
        errorMessage: null,
        probe: { method: 'mpeg-ts', mediaDataReceived: true, bytesSampled: 1024, contentType: 'video/mp2t', codecVideo: null, codecAudio: null, resolution: null, segmentChecked: false },
      },
    ],
    regionalResults: [],
    slowThresholdMs: 2500,
    history: {
      channelId: 'x',
      recentStatuses: ['WORKING', 'UNAVAILABLE', 'UNAVAILABLE', 'WORKING'],
      consecutiveFailures: 0,
      totalChecks: 4,
      totalSuccesses: 2,
      avgLatencyMs: 120,
      lastWorkingAt: null,
      lastCheckedAt: new Date().toISOString(),
    },
    regionalTestingConfigured: false,
  });
  assert.equal(historicallyFlaky.status, 'UNSTABLE');
});

test('README updater leaves file intact when markers are absent', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hikaru-readme-'));
  try {
    const readmePath = path.join(tmpDir, 'README.md');
    await fs.writeFile(readmePath, '# No Markers Here\n', 'utf8');
    const updated = await updateReadmeStatus(readmePath, {
      schemaVersion: '1.0.0',
      project: 'Hikaru-IPTV',
      scanId: 's1',
      sourceLabel: 'test',
      sourceKind: 'fixture',
      primaryRegion: 'us',
      startedAt: '',
      completedAt: '',
      durationMs: 100,
      contentHash: 'abc',
      ffprobeAvailable: false,
      ffprobeEnabled: false,
      regionalTestingConfigured: false,
      configuredRegions: [],
      config: { concurrency: 1, connectTimeoutMs: 1000, streamTimeoutMs: 1000, retries: 0, rateLimitMs: 0, slowThresholdMs: 1000 },
      summary: { total: 0, working: 0, slow: 0, unstable: 0, regionRestricted: 0, unavailable: 0, inconclusive: 0, healthyPlaylistCount: 0, redactedUrlCount: 0, avgResponseTimeMs: null, medianResponseTimeMs: null },
      regionalSummary: {
        bd: { name: 'Bangladesh', tested: 0, available: 0, slow: 0, unavailable: 0, inconclusive: 0 },
        in: { name: 'India', tested: 0, available: 0, slow: 0, unavailable: 0, inconclusive: 0 },
        sg: { name: 'Singapore', tested: 0, available: 0, slow: 0, unavailable: 0, inconclusive: 0 },
        us: { name: 'United States', tested: 0, available: 0, slow: 0, unavailable: 0, inconclusive: 0 },
        eu: { name: 'Europe', tested: 0, available: 0, slow: 0, unavailable: 0, inconclusive: 0 },
      },
      channels: [],
    });
    assert.equal(updated, false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
