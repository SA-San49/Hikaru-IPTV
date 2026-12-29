import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { serializeM3U } from './m3u.ts';
import type {
  ChannelHealthResult,
  HealthReport,
  HistoryStore,
  ParsedPlaylist,
} from './types.ts';

function csvEscape(value: string | number | boolean | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Generates an RFC-4180 CSV health report from structured channel results.
 */
export function generateCsvReport(channels: ChannelHealthResult[]): string {
  const headers = [
    'channel_id',
    'tvg_id',
    'name',
    'country',
    'country_code',
    'language',
    'category',
    'status',
    'status_reason',
    'http_status',
    'response_time_ms',
    'ttfb_ms',
    'media_data_received',
    'probe_method',
    'codec_video',
    'codec_audio',
    'resolution',
    'video_quality',
    'attempts',
    'regional_bd',
    'regional_in',
    'regional_sg',
    'regional_us',
    'regional_eu',
    'uptime_percent',
    'logo',
    'stream_url_public',
    'has_sensitive_url_redacted',
    'last_checked_at',
    'error',
  ];

  const rows = channels.map((ch) => {
    const reg = (code: string) =>
      ch.regionalResults.find((r) => r.region === code)?.status ?? 'NOT_TESTED';
    return [
      ch.id,
      ch.tvgId,
      ch.name,
      ch.country,
      ch.countryCode ?? '',
      ch.language,
      ch.category,
      ch.status,
      ch.statusReason,
      ch.httpStatus ?? '',
      ch.responseTimeMs ?? '',
      ch.timeToFirstByteMs ?? '',
      ch.mediaDataReceived,
      ch.probeMethod,
      ch.codecVideo ?? '',
      ch.codecAudio ?? '',
      ch.resolution ?? '',
      ch.videoQuality ?? '',
      `${ch.successfulAttempts}/${ch.attemptsCount}`,
      reg('bd'),
      reg('in'),
      reg('sg'),
      reg('us'),
      reg('eu'),
      ch.history.uptimePercent ?? '',
      ch.logo,
      ch.publicUrl,
      ch.hasSensitiveUrl,
      ch.lastCheckedAt,
      ch.error ?? '',
    ]
      .map(csvEscape)
      .join(',');
  });

  return [headers.join(','), ...rows].join('\n') + '\n';
}

/**
 * Computes a stable SHA-256 content hash ignoring ephemeral scan timestamps
 * so automated commits are skipped when results have not meaningfully changed.
 */
export function computeContentHash(
  playlistM3u: string,
  fullPlaylistM3u: string,
  channels: ChannelHealthResult[]
): string {
  const stableState = channels.map((ch) => ({
    id: ch.id,
    status: ch.status,
    httpStatus: ch.httpStatus,
    mediaDataReceived: ch.mediaDataReceived,
    regional: ch.regionalResults.map((r) => `${r.region}:${r.status}`).sort(),
  }));
  return crypto
    .createHash('sha256')
    .update(playlistM3u)
    .update('\n---\n')
    .update(fullPlaylistM3u)
    .update('\n---\n')
    .update(JSON.stringify(stableState))
    .digest('hex')
    .slice(0, 16);
}

/**
 * Atomically writes a file by writing to a temp sibling and renaming,
 * ensuring the last successful output is never corrupted on failure.
 */
export async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tempPath, content, 'utf8');
  await fs.rename(tempPath, filePath);
}

export const PLAYLIST_FILES = {
  working: { filename: 'Hikaru-IPTV(Working).m3u', title: 'Hikaru-IPTV(Working)' },
  all: { filename: 'Hikaru-IPTV(All).m3u', title: 'Hikaru-IPTV(All)' },
  inconsistent: { filename: 'Hikaru-IPTV(Inconsistent).m3u', title: 'Hikaru-IPTV(Inconsistent)' },
  unavailable: { filename: 'Hikaru-IPTV(Unavailable).m3u', title: 'Hikaru-IPTV(Unavailable)' },
} as const;

export interface GeneratedArtifacts {
  /** Hikaru-IPTV(Working).m3u (and backward-compatible playlist.m3u alias) */
  playlistM3u: string;
  /** Hikaru-IPTV(All).m3u (and backward-compatible full-playlist.m3u alias) */
  fullPlaylistM3u: string;
  /** Hikaru-IPTV(Inconsistent).m3u (INCONCLUSIVE + UNSTABLE) */
  inconsistentPlaylistM3u: string;
  /** Hikaru-IPTV(Unavailable).m3u (UNAVAILABLE) */
  unavailablePlaylistM3u: string;
  healthJson: string;
  reportCsv: string;
  contentHash: string;
}

export function buildGeneratedArtifacts(
  playlist: ParsedPlaylist,
  report: HealthReport,
  options: {
    includeSlowInHealthyPlaylist?: boolean;
    includeRegionRestrictedInHealthyPlaylist: boolean;
  }
): GeneratedArtifacts {
  const workingIds = new Set<string>();
  const inconsistentIds = new Set<string>();
  const unavailableIds = new Set<string>();
  const extraExtInfAttrs = new Map<string, Record<string, string | null | undefined>>();
  const onlyIfMissingAttrKeys = new Set<string>(['tvg-country']);

  for (const ch of report.channels) {
    // Working playlist always combines WORKING + SLOW (plus REGION_RESTRICTED only when explicitly opted in).
    if (ch.status === 'WORKING' || ch.status === 'SLOW') {
      workingIds.add(ch.id);
    } else if (
      options.includeRegionRestrictedInHealthyPlaylist &&
      ch.status === 'REGION_RESTRICTED'
    ) {
      workingIds.add(ch.id);
    } else if (ch.status === 'INCONCLUSIVE' || ch.status === 'UNSTABLE') {
      inconsistentIds.add(ch.id);
    } else if (ch.status === 'UNAVAILABLE') {
      unavailableIds.add(ch.id);
    }

    const additions: Record<string, string | null | undefined> = {};
    if (ch.countryCode) {
      additions['tvg-country'] = ch.countryCode;
    }
    if (ch.resolution) {
      additions['tvg-resolution'] = ch.resolution;
    }
    if (ch.videoQuality) {
      additions['tvg-quality'] = ch.videoQuality;
    }
    if (Object.keys(additions).length > 0) {
      extraExtInfAttrs.set(ch.id, additions);
    }
  }

  // Always redact/omit tokenized URLs from public playlists, embed player-visible names,
  // and preserve all original metadata while enriching tvg-country (if absent) + real quality.
  const playlistM3u = serializeM3U(playlist, {
    filterIds: workingIds,
    omitSensitiveUrls: true,
    playlistTitle: PLAYLIST_FILES.working.title,
    extraExtInfAttrs,
    onlyIfMissingAttrKeys,
  });

  const fullPlaylistM3u = serializeM3U(playlist, {
    redactSensitiveUrls: true,
    playlistTitle: PLAYLIST_FILES.all.title,
    extraExtInfAttrs,
    onlyIfMissingAttrKeys,
  });

  const inconsistentPlaylistM3u = serializeM3U(playlist, {
    filterIds: inconsistentIds,
    omitSensitiveUrls: true,
    playlistTitle: PLAYLIST_FILES.inconsistent.title,
    extraExtInfAttrs,
    onlyIfMissingAttrKeys,
  });

  const unavailablePlaylistM3u = serializeM3U(playlist, {
    filterIds: unavailableIds,
    omitSensitiveUrls: true,
    playlistTitle: PLAYLIST_FILES.unavailable.title,
    extraExtInfAttrs,
    onlyIfMissingAttrKeys,
  });

  let workingPublicCount = 0;
  let inconsistentPublicCount = 0;
  let unavailablePublicCount = 0;
  for (const ch of report.channels) {
    if (ch.hasSensitiveUrl) continue;
    if (workingIds.has(ch.id)) workingPublicCount++;
    else if (inconsistentIds.has(ch.id)) inconsistentPublicCount++;
    else if (unavailableIds.has(ch.id)) unavailablePublicCount++;
  }

  const contentHash = computeContentHash(playlistM3u, fullPlaylistM3u, report.channels);
  const reportWithHash: HealthReport = {
    ...report,
    contentHash,
    summary: {
      ...report.summary,
      healthyPlaylistCount: workingPublicCount,
      allPlaylistCount: report.channels.length,
      workingPlaylistCount: workingPublicCount,
      inconsistentPlaylistCount: inconsistentPublicCount,
      unavailablePlaylistCount: unavailablePublicCount,
    },
  };

  const healthJson = JSON.stringify(reportWithHash, null, 2) + '\n';
  const reportCsv = generateCsvReport(report.channels);

  return {
    playlistM3u,
    fullPlaylistM3u,
    inconsistentPlaylistM3u,
    unavailablePlaylistM3u,
    healthJson,
    reportCsv,
    contentHash,
  };
}

/**
 * Persists all generated outputs atomically to one or more output directories
 * (e.g. `generated/` and `public/generated/`).
 */
export async function writeGeneratedArtifacts(
  outDirs: string[],
  artifacts: GeneratedArtifacts
): Promise<void> {
  for (const dir of outDirs) {
    // 4 primary named playlists with player-visible titles
    await atomicWriteFile(path.join(dir, PLAYLIST_FILES.working.filename), artifacts.playlistM3u);
    await atomicWriteFile(path.join(dir, PLAYLIST_FILES.all.filename), artifacts.fullPlaylistM3u);
    await atomicWriteFile(
      path.join(dir, PLAYLIST_FILES.inconsistent.filename),
      artifacts.inconsistentPlaylistM3u
    );
    await atomicWriteFile(
      path.join(dir, PLAYLIST_FILES.unavailable.filename),
      artifacts.unavailablePlaylistM3u
    );
    // Backward-compatible aliases (same player-visible titles inside headers)
    await atomicWriteFile(path.join(dir, 'playlist.m3u'), artifacts.playlistM3u);
    await atomicWriteFile(path.join(dir, 'full-playlist.m3u'), artifacts.fullPlaylistM3u);
    // Reports
    await atomicWriteFile(path.join(dir, 'health.json'), artifacts.healthJson);
    await atomicWriteFile(path.join(dir, 'report.csv'), artifacts.reportCsv);
  }
}

export async function loadHistoryStore(filePath: string): Promise<HistoryStore> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as HistoryStore;
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.snapshots)) {
      return parsed;
    }
  } catch {
    // Missing or unreadable history starts fresh cleanly.
  }
  return {
    schemaVersion: '1.0.0',
    updatedAt: new Date().toISOString(),
    snapshots: [],
    channels: {},
  };
}

export async function saveHistoryStore(filePath: string, store: HistoryStore): Promise<void> {
  await atomicWriteFile(filePath, JSON.stringify(store, null, 2) + '\n');
}

const README_START = '<!-- HIKARU-STATUS:START -->';
const README_END = '<!-- HIKARU-STATUS:END -->';

/**
 * Renders the auto-updated README status section with scan metrics, timestamps,
 * and individual copyable fenced code blocks for all 4 named playlists.
 */
export function renderReadmeStatusSection(report: HealthReport, repoSlug?: string): string {
  const s = report.summary;
  const pct = (n: number) => (s.total > 0 ? `${((n / s.total) * 100).toFixed(1)}%` : '0.0%');
  const rawBase = repoSlug
    ? `https://raw.githubusercontent.com/${repoSlug}/main/generated`
    : './generated';
  const pagesUrl = repoSlug
    ? `https://${repoSlug.split('/')[0].toLowerCase()}.github.io/${repoSlug.split('/')[1]}/`
    : './';

  const workingCount = s.workingPlaylistCount ?? s.working + s.slow;
  const inconsistentCount = s.inconsistentPlaylistCount ?? s.inconclusive + s.unstable;
  const unavailableCount = s.unavailablePlaylistCount ?? s.unavailable;
  const allCount = s.allPlaylistCount ?? s.total;
  const withQualityCount = report.channels.filter((ch) => Boolean(ch.resolution || ch.videoQuality)).length;
  const withCountryCount = report.channels.filter((ch) => Boolean(ch.country && ch.country !== 'Unknown')).length;

  return [
    README_START,
    '',
    '## Playlists',
    '',
    'Click the copy icon on the right side of any box to copy the playlist link instantly. Each playlist embeds its display name (`#EXTM3U name="..."` and `#PLAYLIST:...`) so it appears cleanly in TiviMate, Televizo, OTT Navigator, VLC, Kodi, and Android IPTV players.',
    '',
    `### Hikaru-IPTV(Working) — \`${workingCount.toLocaleString('en-US')}\` channels`,
    'Verified playable streams (**WORKING + SLOW**). Tokenized URLs are omitted for safety.',
    '```text',
    `${rawBase}/${PLAYLIST_FILES.working.filename}`,
    '```',
    '',
    `### Hikaru-IPTV(All) — \`${allCount.toLocaleString('en-US')}\` channels`,
    'Complete source playlist in original order with all metadata preserved. Sensitive query tokens are redacted.',
    '```text',
    `${rawBase}/${PLAYLIST_FILES.all.filename}`,
    '```',
    '',
    `### Hikaru-IPTV(Inconsistent) — \`${inconsistentCount.toLocaleString('en-US')}\` channels`,
    'Streams needing retry or regional verification (**INCONCLUSIVE + UNSTABLE** — e.g. timeouts, HTTP 403/geo-blocks, or flaky responses).',
    '```text',
    `${rawBase}/${PLAYLIST_FILES.inconsistent.filename}`,
    '```',
    '',
    `### Hikaru-IPTV(Unavailable) — \`${unavailableCount.toLocaleString('en-US')}\` channels`,
    'Streams that failed media validation (**UNAVAILABLE** — HTTP 404/410, dead segments, or HTML error pages).',
    '```text',
    `${rawBase}/${PLAYLIST_FILES.unavailable.filename}`,
    '```',
    '',
    '> **Legacy aliases:** `playlist.m3u` (Working) and `full-playlist.m3u` (All) remain updated alongside the 4 named playlists above.',
    '',
    '## Latest Health Scan Status',
    '',
    '| Metric | Value |',
    '| :--- | :--- |',
    `| **Last Updated** | \`${report.completedAt}\` |`,
    `| **Source** | ${report.sourceLabel} (\`${report.sourceKind}\`) |`,
    `| **Content Hash** | \`${report.contentHash}\` |`,
    `| **Scan Duration** | ${(report.durationMs / 1000).toFixed(2)}s |`,
    `| **Deep Probe (ffprobe)** | ${report.ffprobeEnabled && report.ffprobeAvailable ? 'Enabled (fallback + codec verify)' : 'Signature + HLS/DASH mode'} |`,
    `| **Regional Verification** | ${report.regionalTestingConfigured ? report.configuredRegions.map((r) => r.toUpperCase()).join(', ') : 'Primary runner (403/timeouts classified as Inconclusive)'} |`,
    '',
    '| Classification | Channels | Share | Included In |',
    '| :--- | ---: | ---: | :--- |',
    `| **Total Channels** | ${s.total.toLocaleString('en-US')} | 100.0% | \`Hikaru-IPTV(All)\` |`,
    `| WORKING | ${s.working.toLocaleString('en-US')} | ${pct(s.working)} | \`Hikaru-IPTV(Working)\` |`,
    `| SLOW | ${s.slow.toLocaleString('en-US')} | ${pct(s.slow)} | \`Hikaru-IPTV(Working)\` |`,
    `| UNSTABLE | ${s.unstable.toLocaleString('en-US')} | ${pct(s.unstable)} | \`Hikaru-IPTV(Inconsistent)\` |`,
    `| INCONCLUSIVE | ${s.inconclusive.toLocaleString('en-US')} | ${pct(s.inconclusive)} | \`Hikaru-IPTV(Inconsistent)\` |`,
    `| REGION_RESTRICTED | ${s.regionRestricted.toLocaleString('en-US')} | ${pct(s.regionRestricted)} | \`Hikaru-IPTV(All)\` |`,
    `| UNAVAILABLE | ${s.unavailable.toLocaleString('en-US')} | ${pct(s.unavailable)} | \`Hikaru-IPTV(Unavailable)\` |`,
    `| Verified Quality / Resolution | ${withQualityCount.toLocaleString('en-US')} | ${pct(withQualityCount)} | \`tvg-resolution\`, \`tvg-quality\` |`,
    `| Country Metadata | ${withCountryCount.toLocaleString('en-US')} | ${pct(withCountryCount)} | \`tvg-country\` (preserved) |`,
    `| Redacted Token URLs | ${s.redactedUrlCount.toLocaleString('en-US')} | ${pct(s.redactedUrlCount)} | Redacted / omitted from public lists |`,
    `| Avg / Median Latency | ${s.avgResponseTimeMs !== null ? `${s.avgResponseTimeMs} ms` : '—'} / ${s.medianResponseTimeMs !== null ? `${s.medianResponseTimeMs} ms` : '—'} | — | — |`,
    '',
    '### Reports & Dashboard',
    '',
    `- [Web Monitoring Dashboard](${pagesUrl}) — Interactive channel browser, filters & copyable URLs`,
    `- [health.json](${rawBase}/health.json) — Structured JSON report with probe details & codecs`,
    `- [report.csv](${rawBase}/report.csv) — RFC-4180 CSV spreadsheet export`,
    '',
    README_END,
  ].join('\n');
}

/**
 * Updates only the marker-bounded status section of README.md.
 */
export async function updateReadmeStatus(
  readmePath: string,
  report: HealthReport,
  repoSlug?: string
): Promise<boolean> {
  let existing: string;
  try {
    existing = await fs.readFile(readmePath, 'utf8');
  } catch {
    return false;
  }

  const startIdx = existing.indexOf(README_START);
  const endIdx = existing.indexOf(README_END);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return false;
  }

  const replacement = renderReadmeStatusSection(report, repoSlug);
  const updated =
    existing.slice(0, startIdx) + replacement + existing.slice(endIdx + README_END.length);

  if (updated === existing) {
    return false;
  }

  await atomicWriteFile(readmePath, updated);
  return true;
}
