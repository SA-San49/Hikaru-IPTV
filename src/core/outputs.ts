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

export interface GeneratedArtifacts {
  playlistM3u: string;
  fullPlaylistM3u: string;
  healthJson: string;
  reportCsv: string;
  contentHash: string;
}

export function buildGeneratedArtifacts(
  playlist: ParsedPlaylist,
  report: HealthReport,
  options: {
    includeSlowInHealthyPlaylist: boolean;
    includeRegionRestrictedInHealthyPlaylist: boolean;
  }
): GeneratedArtifacts {
  const healthyIds = new Set<string>();
  for (const ch of report.channels) {
    if (ch.status === 'WORKING') healthyIds.add(ch.id);
    if (options.includeSlowInHealthyPlaylist && ch.status === 'SLOW') healthyIds.add(ch.id);
    if (
      options.includeRegionRestrictedInHealthyPlaylist &&
      ch.status === 'REGION_RESTRICTED'
    ) {
      healthyIds.add(ch.id);
    }
  }

  // Always redact/omit tokenized URLs from public playlists.
  const playlistM3u = serializeM3U(playlist, {
    filterIds: healthyIds,
    omitSensitiveUrls: true,
  });

  const fullPlaylistM3u = serializeM3U(playlist, {
    redactSensitiveUrls: true,
  });

  const contentHash = computeContentHash(playlistM3u, fullPlaylistM3u, report.channels);
  const reportWithHash: HealthReport = { ...report, contentHash };

  const healthJson = JSON.stringify(reportWithHash, null, 2) + '\n';
  const reportCsv = generateCsvReport(report.channels);

  return {
    playlistM3u,
    fullPlaylistM3u,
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
    await atomicWriteFile(path.join(dir, 'playlist.m3u'), artifacts.playlistM3u);
    await atomicWriteFile(path.join(dir, 'full-playlist.m3u'), artifacts.fullPlaylistM3u);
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
 * and direct links to all generated files.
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

  return [
    README_START,
    '',
    '## Latest Health Scan Status',
    '',
    `- **Last Updated:** \`${report.completedAt}\``,
    `- **Source:** ${report.sourceLabel} (\`${report.sourceKind}\`)`,
    `- **Content Hash:** \`${report.contentHash}\``,
    `- **Scan Duration:** ${(report.durationMs / 1000).toFixed(2)}s`,
    `- **Deep Probe (ffprobe):** ${report.ffprobeEnabled && report.ffprobeAvailable ? 'Enabled' : 'Signature + HLS mode'}`,
    `- **Regional Verification:** ${report.regionalTestingConfigured ? report.configuredRegions.map((r) => r.toUpperCase()).join(', ') : 'Not configured (inconclusive fallback active)'}`,
    '',
    '| Status | Channels | Share |',
    '| :--- | ---: | ---: |',
    `| Total Channels | ${s.total} | 100.0% |`,
    `| WORKING | ${s.working} | ${pct(s.working)} |`,
    `| SLOW | ${s.slow} | ${pct(s.slow)} |`,
    `| UNSTABLE | ${s.unstable} | ${pct(s.unstable)} |`,
    `| REGION_RESTRICTED | ${s.regionRestricted} | ${pct(s.regionRestricted)} |`,
    `| UNAVAILABLE | ${s.unavailable} | ${pct(s.unavailable)} |`,
    `| INCONCLUSIVE | ${s.inconclusive} | ${pct(s.inconclusive)} |`,
    `| Avg Response Time | ${s.avgResponseTimeMs !== null ? `${s.avgResponseTimeMs} ms` : '—'} | — |`,
    '',
    '### Generated Files',
    '',
    `- [playlist.m3u](${rawBase}/playlist.m3u) — Healthy channels (${s.healthyPlaylistCount} entries, metadata preserved)`,
    `- [full-playlist.m3u](${rawBase}/full-playlist.m3u) — All source channels (${s.total} entries, metadata preserved)`,
    `- [health.json](${rawBase}/health.json) — Structured channel & regional health report`,
    `- [report.csv](${rawBase}/report.csv) — Downloadable spreadsheet report`,
    `- [Web Dashboard](${pagesUrl}) — Interactive monitoring console`,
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
