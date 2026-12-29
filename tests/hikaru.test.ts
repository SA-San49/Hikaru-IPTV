import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  detectMediaSignature,
  extractChannelHeaders,
  extractHlsUris,
  formatVideoQuality,
  parseDashManifestQuality,
  parseHlsManifestQuality,
  probeChannelOnce,
  runWithConcurrency,
} from '../src/core/checker.ts';
import { classifyChannel } from '../src/core/classifier.ts';
import { buildValidMpegTsBuffer, startFixtureStreamServer } from '../src/core/fixture-server.ts';
import {
  applyExtM3uTitle,
  extractCountryFromTvgId,
  injectExtInfAttributes,
  parseM3U,
  resolveRegionCode,
  serializeM3U,
} from '../src/core/m3u.ts';
import {
  computeContentHash,
  generateCsvReport,
  PLAYLIST_FILES,
  updateReadmeStatus,
} from '../src/core/outputs.ts';
import { runHealthScan } from '../src/core/runner.ts';
import { redactUrl, validateExternalUrl } from '../src/core/security.ts';
import { computeShardRange, mergeShardReports, slicePlaylistShard } from '../src/core/sharding.ts';
import type { ChannelHealthResult, ChannelRecord, ShardScanResult } from '../src/core/types.ts';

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

    const workingM3u = await fs.readFile(path.join(outDir, PLAYLIST_FILES.working.filename), 'utf8');
    const allM3u = await fs.readFile(path.join(outDir, PLAYLIST_FILES.all.filename), 'utf8');
    const inconsistentM3u = await fs.readFile(path.join(outDir, PLAYLIST_FILES.inconsistent.filename), 'utf8');
    const unavailableM3u = await fs.readFile(path.join(outDir, PLAYLIST_FILES.unavailable.filename), 'utf8');
    const healthyM3u = await fs.readFile(path.join(outDir, 'playlist.m3u'), 'utf8');
    const fullM3u = await fs.readFile(path.join(outDir, 'full-playlist.m3u'), 'utf8');
    const healthJson = JSON.parse(await fs.readFile(path.join(outDir, 'health.json'), 'utf8'));
    const csv = await fs.readFile(path.join(outDir, 'report.csv'), 'utf8');
    const readme = await fs.readFile(readmePath, 'utf8');

    // Aliases match named playlists and include player-visible titles
    assert.equal(healthyM3u, workingM3u);
    assert.equal(fullM3u, allM3u);
    assert.ok(workingM3u.startsWith('#EXTM3U name="Hikaru-IPTV(Working)"'));
    assert.ok(workingM3u.includes('\n#PLAYLIST:Hikaru-IPTV(Working)\n'));
    assert.ok(allM3u.startsWith('#EXTM3U name="Hikaru-IPTV(All)"'));
    assert.ok(inconsistentM3u.startsWith('#EXTM3U name="Hikaru-IPTV(Inconsistent)"'));
    assert.ok(unavailableM3u.startsWith('#EXTM3U name="Hikaru-IPTV(Unavailable)"'));

    // Working includes WORKING + SLOW, excludes UNAVAILABLE / INCONCLUSIVE / tokenized
    assert.ok(workingM3u.includes('NHKWorld.jp'));
    assert.ok(workingM3u.includes('SlowCinema.uk'));
    assert.equal(workingM3u.includes('FlakySports.eu'), false);
    assert.equal(workingM3u.includes('TimeoutFeed.eu'), false);
    assert.equal(workingM3u.includes('Dead404.de'), false);

    // Inconsistent includes UNSTABLE + INCONCLUSIVE
    assert.ok(inconsistentM3u.includes('FlakySports.eu'));
    assert.ok(inconsistentM3u.includes('TimeoutFeed.eu'));
    assert.equal(inconsistentM3u.includes('NHKWorld.jp'), false);

    // Unavailable includes UNAVAILABLE only
    assert.ok(unavailableM3u.includes('Fake200.us'));
    assert.ok(unavailableM3u.includes('EmptyHls.jp'));
    assert.ok(unavailableM3u.includes('Dead404.de'));
    assert.equal(unavailableM3u.includes('NHKWorld.jp'), false);

    // Metadata survives full fetch -> check -> export cycle
    assert.ok(workingM3u.includes('x-hikaru-source="public-fta"'));
    assert.ok(workingM3u.includes('#EXTVLCOPT:http-user-agent=HikaruTestPlayer/1.0'));
    assert.ok(workingM3u.includes('#KODIPROP:inputstream.adaptive.manifest_type=hls'));
    assert.equal(workingM3u.includes('super_secret_token_value'), false);
    assert.equal(workingM3u.includes('Fake200.us'), false);
    assert.equal(workingM3u.includes('Dead404.de'), false);

    assert.equal(allM3u.includes('super_secret_token_value'), false);
    assert.ok(allM3u.includes('REDACTED'));
    assert.ok(allM3u.includes('Dead404.de'));

    assert.equal(healthJson.channels.length, fixture.playlist.channels.length);
    assert.ok(csv.startsWith('channel_id,tvg_id,name,country,country_code,language,category,status'));
    assert.ok(csv.includes(',resolution,video_quality,'));
    assert.equal(csv.trim().split('\n').length, fixture.playlist.channels.length + 1);

    // README auto-update preserves footer & writes individual copyable fenced blocks for all 4 playlists
    assert.ok(readme.includes('## Latest Health Scan Status'));
    assert.ok(readme.includes('```text\nhttps://raw.githubusercontent.com/example/Hikaru-IPTV/main/generated/Hikaru-IPTV(Working).m3u\n```'));
    assert.ok(readme.includes('```text\nhttps://raw.githubusercontent.com/example/Hikaru-IPTV/main/generated/Hikaru-IPTV(All).m3u\n```'));
    assert.ok(readme.includes('```text\nhttps://raw.githubusercontent.com/example/Hikaru-IPTV/main/generated/Hikaru-IPTV(Inconsistent).m3u\n```'));
    assert.ok(readme.includes('```text\nhttps://raw.githubusercontent.com/example/Hikaru-IPTV/main/generated/Hikaru-IPTV(Unavailable).m3u\n```'));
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

test('zero-gap 6-shard partitioning covers 100% of channels with no omissions or duplicates', () => {
  for (const total of [0, 1, 5, 6, 7, 17, 11237]) {
    const items: ChannelRecord[] = Array.from({ length: total }, (_, i) => ({
      id: `ch-${i}`,
      sourceIndex: i,
      duration: '-1',
      attributes: [],
      attrMap: {},
      rawExtInf: `#EXTINF:-1,Channel ${i}`,
      extraDirectives: [],
      name: `Channel ${i}`,
      url: `https://example.invalid/${i}.m3u8`,
      publicUrl: `https://example.invalid/${i}.m3u8`,
      hasSensitiveUrl: false,
      tvgId: `ch.${i}`,
      tvgName: `Channel ${i}`,
      tvgLogo: '',
      country: 'US',
      language: 'English',
      category: 'General',
    }));

    const seen: string[] = [];
    for (let s = 0; s < 6; s++) {
      const sliced = slicePlaylistShard(items, s, 6);
      assert.equal(sliced.range.start, computeShardRange(total, s, 6).start);
      seen.push(...sliced.channels.map((c) => c.id));
    }

    assert.equal(seen.length, total);
    assert.deepEqual(
      seen,
      items.map((c) => c.id)
    );
  }
});

test('mergeShardReports merges fresh shards chronologically while preserving prior healthy channels', () => {
  const source: ChannelRecord[] = ['a', 'b', 'c'].map((name, i) => ({
    id: `id-${name}`,
    sourceIndex: i,
    duration: '-1',
    attributes: [],
    attrMap: {},
    rawExtInf: `#EXTINF:-1,${name}`,
    extraDirectives: [],
    name,
    url: `https://example.invalid/${name}.m3u8`,
    publicUrl: `https://example.invalid/${name}.m3u8`,
    hasSensitiveUrl: false,
    tvgId: name,
    tvgName: name,
    tvgLogo: '',
    country: 'US',
    language: 'English',
    category: 'News',
  }));

  const makeCh = (id: string, status: ChannelHealthResult['status'], ts: string): ChannelHealthResult => ({
    id,
    sourceIndex: 0,
    tvgId: id,
    name: id,
    tvgName: id,
    logo: '',
    country: 'US',
    language: 'English',
    category: 'News',
    publicUrl: `https://example.invalid/${id}.m3u8`,
    hasSensitiveUrl: false,
    status,
    statusReason: status,
    httpStatus: status === 'WORKING' ? 200 : 404,
    responseTimeMs: status === 'WORKING' ? 80 : null,
    timeToFirstByteMs: status === 'WORKING' ? 40 : null,
    mediaDataReceived: status === 'WORKING',
    probeMethod: status === 'WORKING' ? 'hls' : 'none',
    codecVideo: null,
    codecAudio: null,
    resolution: null,
    attemptsCount: 1,
    successfulAttempts: status === 'WORKING' ? 1 : 0,
    attempts: [],
    regionalVerificationPending: false,
    regionalResults: [],
    lastCheckedAt: ts,
    error: status === 'WORKING' ? null : 'HTTP 404',
    history: { consecutiveFailures: 0, totalChecks: 1, uptimePercent: 100, recentStatuses: [status], lastWorkingAt: ts },
    metadata: { duration: '-1', attributes: {}, extraDirectives: [] },
  });

  const prev = mergeShardReports({
    sourceChannels: source,
    previousReport: null,
    shards: [
      {
        schemaVersion: '1.0.0',
        shardIndex: 0,
        shardTotal: 2,
        sliceStart: 0,
        sliceEnd: 2,
        sourceTotal: 3,
        startedAt: '2026-12-28T00:00:00.000Z',
        completedAt: '2026-12-28T00:05:00.000Z',
        durationMs: 1000,
        timedOutGracefully: false,
        sourceLabel: 'test',
        sourceKind: 'fixture',
        primaryRegion: 'us',
        ffprobeAvailable: false,
        ffprobeEnabled: false,
        config: { concurrency: 32, connectTimeoutMs: 5000, streamTimeoutMs: 7000, retries: 1, rateLimitMs: 15, slowThresholdMs: 2500 },
        channels: [
          makeCh('id-a', 'WORKING', '2026-12-28T00:02:00.000Z'),
          makeCh('id-b', 'UNAVAILABLE', '2026-12-28T00:03:00.000Z'),
        ],
      },
    ],
    includeSlowInHealthyPlaylist: false,
    includeRegionRestrictedInHealthyPlaylist: false,
    sourceLabel: 'test',
    sourceKind: 'fixture',
    primaryRegion: 'us',
    scanId: 'prev',
    startedAt: '2026-12-28T00:00:00.000Z',
    completedAt: '2026-12-28T00:05:00.000Z',
  }).report;

  const freshShard: ShardScanResult = {
    schemaVersion: '1.0.0',
    shardIndex: 1,
    shardTotal: 2,
    sliceStart: 1,
    sliceEnd: 3,
    sourceTotal: 3,
    startedAt: '2026-12-28T06:00:00.000Z',
    completedAt: '2026-12-28T06:05:00.000Z',
    durationMs: 1200,
    timedOutGracefully: false,
    sourceLabel: 'test',
    sourceKind: 'fixture',
    primaryRegion: 'us',
    ffprobeAvailable: false,
    ffprobeEnabled: false,
    config: { concurrency: 32, connectTimeoutMs: 5000, streamTimeoutMs: 7000, retries: 1, rateLimitMs: 15, slowThresholdMs: 2500 },
    channels: [
      makeCh('id-b', 'WORKING', '2026-12-28T06:02:00.000Z'),
      makeCh('id-c', 'WORKING', '2026-12-28T06:03:00.000Z'),
    ],
  };

  const merged = mergeShardReports({
    sourceChannels: source,
    previousReport: prev,
    shards: [freshShard],
    includeSlowInHealthyPlaylist: false,
    includeRegionRestrictedInHealthyPlaylist: false,
    sourceLabel: 'test',
    sourceKind: 'fixture',
    primaryRegion: 'us',
    scanId: 'next',
    startedAt: '2026-12-28T06:00:00.000Z',
    completedAt: '2026-12-28T06:05:00.000Z',
  });

  assert.equal(merged.report.summary.total, 3);
  assert.equal(merged.report.summary.working, 3);
  assert.equal(merged.updatedFromShards, 2);
  assert.equal(merged.preservedFromPrevious, 1);
  assert.equal(merged.pendingUnchecked, 0);
  assert.equal(merged.report.channels[0].id, 'id-a');
  assert.equal(merged.report.channels[1].status, 'WORKING');
});

test('media signatures detect BOM HLS, fMP4 moof/styp, ID3, and ADTS audio streams', () => {
  const bomHls = Buffer.from('\uFEFF#EXTM3U\n#EXT-X-VERSION:4\nseg.ts\n');
  assert.equal(detectMediaSignature(bomHls, 'application/vnd.apple.mpegurl').kind, 'hls');

  const fmp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x6d, 0x6f, 0x6f, 0x66, 0x00, 0x00]);
  assert.equal(detectMediaSignature(fmp4, 'video/mp4').isMedia, true);

  const id3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10]);
  assert.equal(detectMediaSignature(id3, 'audio/aac').isMedia, true);

  const adts = Buffer.from([
    0xff, 0xf1, 0x50, 0x80, 0x02, 0x00, 0xfc, 0x00,
    0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
  ]);
  assert.equal(detectMediaSignature(adts, 'audio/aac').isMedia, true);

  // MPEG-DASH manifest accepted while generic XML error page rejected
  const dash = Buffer.from(
    '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period id="p0"><AdaptationSet/></Period></MPD>'
  );
  assert.equal(detectMediaSignature(dash, 'application/dash+xml').kind, 'dash');
  const genericXml = Buffer.from('<?xml version="1.0"?><error>Stream offline</error>');
  assert.equal(detectMediaSignature(genericXml, 'application/xml').isMedia, false);

  // False-positive hardening: single 'G' byte or plain-text octet-stream error rejected
  assert.equal(detectMediaSignature(Buffer.from('Gone'), 'video/mp2t').isMedia, false);
  const textError = Buffer.from('Error: Stream temporarily unavailable. '.repeat(25));
  assert.equal(detectMediaSignature(textError, 'application/octet-stream').isMedia, false);
});

test('runWithConcurrency enforces maxPerHost throttling and respects deadlineAtMs', async () => {
  const active = new Map<string, number>();
  const peak = new Map<string, number>();
  const items = [
    { host: 'a', id: 0 },
    { host: 'a', id: 1 },
    { host: 'a', id: 2 },
    { host: 'a', id: 3 },
    { host: 'b', id: 4 },
    { host: 'b', id: 5 },
  ];

  await runWithConcurrency(
    items,
    6,
    0,
    async (item) => {
      const next = (active.get(item.host) ?? 0) + 1;
      active.set(item.host, next);
      peak.set(item.host, Math.max(peak.get(item.host) ?? 0, next));
      await new Promise((r) => setTimeout(r, 40));
      active.set(item.host, (active.get(item.host) ?? 1) - 1);
      return item.id;
    },
    { maxPerHost: 2, getKey: (item) => item.host }
  );

  assert.ok((peak.get('a') ?? 0) <= 2);
  assert.ok((peak.get('b') ?? 0) <= 2);

  // Already-passed deadline stops cleanly before launching items
  const partial = await runWithConcurrency(
    [1, 2, 3],
    2,
    0,
    async (n) => n,
    { deadlineAtMs: Date.now() - 1 }
  );
  assert.equal(partial.filter((x) => x !== undefined).length, 0);
});

test('probeChannelOnce follows HLS master -> variant -> segment and rejects dead nested variants', async () => {
  const ts = buildValidMpegTsBuffer(6);
  const server = http.createServer((req, res) => {
    const p = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (p === '/ok/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nvariant.m3u8\n');
    } else if (p === '/ok/variant.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXTINF:4.0,\nchunk.ts\n');
    } else if (p === '/ok/chunk.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(ts);
    } else if (p === '/bad/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\ndead-variant.m3u8\n');
    } else if (p === '/bad/dead-variant.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXTINF:4.0,\nmissing.ts\n');
    } else {
      res.writeHead(404);
      res.end('missing');
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const baseCfg = {
      sourceKind: 'fixture' as const,
      sourceLabel: 'hls-nested',
      primaryRegion: 'us' as const,
      concurrency: 2,
      connectTimeoutMs: 1000,
      streamTimeoutMs: 1500,
      retries: 0,
      backoffBaseMs: 20,
      rateLimitMs: 0,
      slowThresholdMs: 2000,
      maxBytesPerProbe: 64 * 1024,
      useFfprobe: false,
      ffprobeMode: 'off' as const,
      maxChannels: 0,
      includeSlowInHealthyPlaylist: false,
      includeRegionRestrictedInHealthyPlaylist: false,
      allowLocalNetwork: true,
      regionalEndpoints: {},
    };

    const okCh = parseM3U(`#EXTM3U\n#EXTINF:-1,OK\n${baseUrl}/ok/master.m3u8\n`).channels[0];
    const okRes = await probeChannelOnce(okCh, 1, baseCfg);
    assert.equal(okRes.accessible, true);
    assert.equal(okRes.mediaReceived, true);

    const badCh = parseM3U(`#EXTM3U\n#EXTINF:-1,BAD\n${baseUrl}/bad/master.m3u8\n`).channels[0];
    const badRes = await probeChannelOnce(badCh, 1, baseCfg);
    assert.equal(badRes.accessible, false);
    assert.equal(badRes.errorCode, 'HLS_SEGMENT_FAIL');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test('extractHlsUris skips bare EXT-X directives and applyExtM3uTitle preserves existing attributes', () => {
  const brokenManifest = [
    '#EXTM3U',
    'EXT-X-VERSION:6',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000',
    '576p/index.m3u8',
    '240p/index.m3u8',
  ].join('\n');
  const uris = extractHlsUris(brokenManifest, 'https://ncdn.example/abadan/live/playlist.m3u8');
  assert.deepEqual(uris, [
    'https://ncdn.example/abadan/live/576p/index.m3u8',
    'https://ncdn.example/abadan/live/240p/index.m3u8',
  ]);

  assert.equal(
    applyExtM3uTitle('#EXTM3U url-tvg="https://epg.example/xml" name="Old"', 'Hikaru-IPTV(Working)'),
    '#EXTM3U url-tvg="https://epg.example/xml" name="Hikaru-IPTV(Working)"'
  );
  assert.equal(
    applyExtM3uTitle('#EXTM3U x-tvg-url="https://epg.example/xml"', 'Hikaru-IPTV(All)'),
    '#EXTM3U name="Hikaru-IPTV(All)" x-tvg-url="https://epg.example/xml"'
  );
});

test('probeChannelOnce honors #EXTVLCOPT headers, validates AES-128 HLS keys, and follows depth-3 manifests', async () => {
  const ts = buildValidMpegTsBuffer(6);
  // Deterministic non-text ciphertext (>= 512 bytes) simulating AES-128 encrypted HLS segment
  const encryptedSeg = Buffer.from(Array.from({ length: 1024 }, (_, i) => (i * 73 + 19) & 0xff));
  const aesKey = Buffer.alloc(16, 0xab);

  const server = http.createServer((req, res) => {
    const p = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (p === '/hdr/live.m3u8') {
      if (req.headers['user-agent'] !== 'MyTVPlayer/9.0' || req.headers.referer !== 'https://player.example/') {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(ts);
    } else if (p === '/aes-ok/index.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="/aes-ok/key.bin"\n#EXTINF:5,\nseg.ts\n');
    } else if (p === '/aes-ok/key.bin') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(aesKey);
    } else if (p === '/aes-ok/seg.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(encryptedSeg);
    } else if (p === '/aes-dead-key/index.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="/aes-dead-key/missing.key"\n#EXTINF:5,\nseg.ts\n');
    } else if (p === '/aes-dead-key/seg.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(encryptedSeg);
    } else if (p === '/deep/l0.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\nEXT-X-VERSION:6\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nl1.m3u8\n');
    } else if (p === '/deep/l1.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nl2.m3u8\n');
    } else if (p === '/deep/l2.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXTINF:4,\nchunk.ts\n');
    } else if (p === '/deep/chunk.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(ts);
    } else {
      res.writeHead(404);
      res.end('missing');
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const cfg = {
      sourceKind: 'fixture' as const,
      sourceLabel: 'accuracy-test',
      primaryRegion: 'us' as const,
      concurrency: 2,
      connectTimeoutMs: 1000,
      streamTimeoutMs: 1500,
      retries: 0,
      backoffBaseMs: 20,
      rateLimitMs: 0,
      slowThresholdMs: 2000,
      maxBytesPerProbe: 64 * 1024,
      useFfprobe: false,
      ffprobeMode: 'off' as const,
      maxChannels: 0,
      includeSlowInHealthyPlaylist: true,
      includeRegionRestrictedInHealthyPlaylist: false,
      allowLocalNetwork: true,
      regionalEndpoints: {},
    };

    const hdrCh = parseM3U(
      [
        '#EXTM3U',
        '#EXTINF:-1,Header Protected',
        '#EXTVLCOPT:http-user-agent=MyTVPlayer/9.0\r\n',
        '#EXTVLCOPT:http-referrer=https://player.example/',
        `${baseUrl}/hdr/live.m3u8`,
      ].join('\n')
    ).channels[0];
    assert.equal(extractChannelHeaders(hdrCh).userAgent, 'MyTVPlayer/9.0');
    assert.equal(extractChannelHeaders(hdrCh).referer, 'https://player.example/');
    const hdrRes = await probeChannelOnce(hdrCh, 1, cfg);
    assert.equal(hdrRes.accessible, true);

    const aesOkCh = parseM3U(`#EXTM3U\n#EXTINF:-1,AES OK\n${baseUrl}/aes-ok/index.m3u8\n`).channels[0];
    assert.equal((await probeChannelOnce(aesOkCh, 1, cfg)).accessible, true);

    const aesBadCh = parseM3U(`#EXTM3U\n#EXTINF:-1,AES Dead Key\n${baseUrl}/aes-dead-key/index.m3u8\n`).channels[0];
    const aesBadRes = await probeChannelOnce(aesBadCh, 1, cfg);
    assert.equal(aesBadRes.accessible, false);
    assert.equal(aesBadRes.errorCode, 'HLS_KEY_FAIL');

    const deepCh = parseM3U(`#EXTM3U\n#EXTINF:-1,Deep 3\n${baseUrl}/deep/l0.m3u8\n`).channels[0];
    assert.equal((await probeChannelOnce(deepCh, 1, cfg)).accessible, true);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test('country extraction preserves explicit tvg-country, resolves tvg-id suffixes, and ignores bogus codes', () => {
  assert.deepEqual(extractCountryFromTvgId('00sReplay.us@SD'), { code: 'US', name: 'United States' });
  assert.deepEqual(extractCountryFromTvgId('BBCNews.uk@HD'), { code: 'GB', name: 'United Kingdom' });
  assert.deepEqual(extractCountryFromTvgId('ATNNews.bd'), { code: 'BD', name: 'Bangladesh' });
  assert.equal(extractCountryFromTvgId('NoCountryHere'), null);
  assert.equal(resolveRegionCode('zz'), null);

  const parsed = parseM3U(
    [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="Explicit.us@HD" tvg-country="DE" group-title="News",Explicit DE',
      'https://stream.example.invalid/de.m3u8',
      '#EXTINF:-1 tvg-id="Inferred.ua@HD" group-title="News",Inferred UA',
      'https://stream.example.invalid/ua.m3u8',
      '',
    ].join('\n')
  );

  // Explicit tvg-country must be preserved verbatim (never overwritten by tvg-id).
  assert.equal(parsed.channels[0].country, 'DE');
  assert.equal(parsed.channels[0].countryCode, 'DE');
  assert.equal(parsed.channels[1].country, 'Ukraine');
  assert.equal(parsed.channels[1].countryCode, 'UA');
  // Default serializeM3U stays byte-for-byte lossless without injecting extra attributes.
  assert.equal(parsed.channels[1].rawExtInf.includes('tvg-country='), false);
});

test('injectExtInfAttributes keeps attribute order, title commas, and respects onlyIfMissingKeys', () => {
  const original =
    '#EXTINF:-1 tvg-id="Demo.us@HD" tvg-country="DE" group-title="News, Live" x-custom="keep",Channel Name (HD, Stereo)';
  const updated = injectExtInfAttributes(
    original,
    {
      'tvg-country': 'US',
      'tvg-resolution': '1920x1080',
      'tvg-quality': '1080p',
    },
    { onlyIfMissingKeys: new Set(['tvg-country']) }
  );

  assert.ok(updated.includes('tvg-country="DE"'));
  assert.equal(updated.includes('tvg-country="US"'), false);
  assert.ok(updated.includes('x-custom="keep"'));
  assert.ok(updated.includes('tvg-resolution="1920x1080"'));
  assert.ok(updated.includes('tvg-quality="1080p"'));
  assert.ok(updated.endsWith(',Channel Name (HD, Stereo)'));

  const missingCountry = '#EXTINF:-1 tvg-id="Demo.bd@SD" x-tag="ok",Bangla TV';
  const enriched = injectExtInfAttributes(
    missingCountry,
    { 'tvg-country': 'BD', 'tvg-resolution': '1280x720', 'tvg-quality': '720p' },
    { onlyIfMissingKeys: new Set(['tvg-country']) }
  );
  assert.ok(enriched.includes('tvg-country="BD"'));
  assert.ok(enriched.includes('tvg-resolution="1280x720"'));
  assert.ok(enriched.includes('tvg-quality="720p"'));
  assert.ok(enriched.endsWith(',Bangla TV'));
});

test('formatVideoQuality, parseHlsManifestQuality, and parseDashManifestQuality detect real stream resolution', () => {
  assert.equal(formatVideoQuality('3840x2160', 'hevc', 'aac'), '4K');
  assert.equal(formatVideoQuality('2560x1440', 'h264', 'aac'), '1440p');
  assert.equal(formatVideoQuality('1920x1080', 'h264', 'aac'), '1080p');
  assert.equal(formatVideoQuality('1280x720', 'h264', 'aac'), '720p');
  assert.equal(formatVideoQuality('854x480', 'h264', 'aac'), '480p');
  assert.equal(formatVideoQuality(null, null, 'aac'), 'Audio');
  assert.equal(formatVideoQuality(null, null, null), null);

  const hlsMaster = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"',
    '360p.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
    '1080p.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"',
    '720p.m3u8',
  ].join('\n');
  assert.deepEqual(parseHlsManifestQuality(hlsMaster), {
    resolution: '1920x1080',
    videoQuality: '1080p',
    codecVideo: 'h264',
    codecAudio: 'aac',
  });

  const dashMpd = [
    '<?xml version="1.0"?>',
    '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011">',
    '<Period><AdaptationSet mimeType="video/mp4">',
    '<Representation id="v1" width="1280" height="720" codecs="avc1.4d401f"/>',
    '<Representation id="v2" width="3840" height="2160" codecs="hev1.1.6.L150"/>',
    '</AdaptationSet><AdaptationSet mimeType="audio/mp4">',
    '<Representation id="a1" codecs="mp4a.40.2"/>',
    '</AdaptationSet></Period></MPD>',
  ].join('');
  assert.deepEqual(parseDashManifestQuality(dashMpd), {
    resolution: '3840x2160',
    videoQuality: '4K',
    codecVideo: 'hevc',
    codecAudio: 'aac',
  });
});

test('probeChannelOnce extracts real resolution, videoQuality, and codecs from HLS master playlists', async () => {
  const ts = buildValidMpegTsBuffer(6);
  const server = http.createServer((req, res) => {
    const p = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (p === '/q/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(
        [
          '#EXTM3U',
          '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480,CODECS="avc1.4d401f,mp4a.40.2"',
          '480p.m3u8',
          '#EXT-X-STREAM-INF:BANDWIDTH=4200000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
          '1080p.m3u8',
        ].join('\n')
      );
    } else if (p === '/q/480p.m3u8' || p === '/q/1080p.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXTINF:4,\nseg.ts\n');
    } else if (p === '/q/seg.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(ts);
    } else {
      res.writeHead(404);
      res.end('missing');
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const ch = parseM3U(
      `#EXTM3U\n#EXTINF:-1 tvg-id="QualityTest.jp@HD",Quality Test\n${baseUrl}/q/master.m3u8\n`
    ).channels[0];
    const result = await probeChannelOnce(ch, 1, {
      sourceKind: 'fixture',
      sourceLabel: 'quality-test',
      primaryRegion: 'us',
      concurrency: 1,
      connectTimeoutMs: 1000,
      streamTimeoutMs: 1500,
      retries: 0,
      backoffBaseMs: 20,
      rateLimitMs: 0,
      slowThresholdMs: 2000,
      maxBytesPerProbe: 64 * 1024,
      useFfprobe: false,
      ffprobeMode: 'off',
      maxChannels: 0,
      includeSlowInHealthyPlaylist: true,
      includeRegionRestrictedInHealthyPlaylist: false,
      allowLocalNetwork: true,
      regionalEndpoints: {},
    });

    assert.equal(result.accessible, true);
    assert.equal(result.probe.resolution, '1920x1080');
    assert.equal(result.probe.videoQuality, '1080p');
    assert.equal(result.probe.codecVideo, 'h264');
    assert.equal(result.probe.codecAudio, 'aac');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

