import crypto from 'node:crypto';
import path from 'node:path';
import { isFfprobeAvailable, probeChannelWithRetries, runWithConcurrency } from './checker.ts';
import { classifyChannel, updateChannelHistory } from './classifier.ts';
import { fetchPlaylistFromUrl, loadPlaylistFromFile } from './fetcher.ts';
import {
  buildGeneratedArtifacts,
  loadHistoryStore,
  saveHistoryStore,
  updateReadmeStatus,
  writeGeneratedArtifacts,
  type GeneratedArtifacts,
} from './outputs.ts';
import { verifyChannelAcrossRegions } from './regions.ts';
import {
  SUPPORTED_REGIONS,
  type ChannelHealthResult,
  type HealthReport,
  type HistoryStore,
  type ParsedPlaylist,
  type RegionCode,
  type RegionalTestResult,
  type ScanConfig,
  type ScanProgress,
} from './types.ts';

export interface RunScanOptions {
  config: ScanConfig;
  playlistOverride?: ParsedPlaylist;
  fixturePath?: string;
  outDirs: string[];
  historyPath: string;
  readmePath?: string;
  repoSlug?: string;
  skipIfUnchanged?: boolean;
  previousHash?: string;
  regionalResultsOverride?: Map<string, RegionalTestResult[]>;
  onProgress?: (progress: ScanProgress) => void;
}

export interface RunScanResult {
  report: HealthReport;
  artifacts: GeneratedArtifacts;
  changed: boolean;
  readmeUpdated: boolean;
  history: HistoryStore;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
}

/**
 * Executes an end-to-end Hikaru IPTV health scan cycle:
 * fetch/load -> probe with retries & backoff -> regional verification -> classify -> write outputs & update README.
 */
export async function runHealthScan(options: RunScanOptions): Promise<RunScanResult> {
  const { config } = options;
  const startedAtDate = new Date();
  const startedAt = startedAtDate.toISOString();
  const scanId = `scan-${startedAtDate.getTime()}-${crypto.randomBytes(3).toString('hex')}`;

  const emit = (patch: Partial<ScanProgress>) => {
    options.onProgress?.({
      active: patch.phase !== 'completed' && patch.phase !== 'cancelled' && patch.phase !== 'failed',
      scanId,
      phase: 'fetching',
      totalChannels: 0,
      checkedChannels: 0,
      workingCount: 0,
      failedCount: 0,
      startedAt,
      error: null,
      ...patch,
    });
  };

  emit({ phase: 'fetching' });

  let playlist: ParsedPlaylist;
  if (options.playlistOverride) {
    playlist = options.playlistOverride;
  } else if (options.fixturePath) {
    const loaded = await loadPlaylistFromFile(options.fixturePath);
    playlist = loaded.playlist;
  } else if (config.sourceUrl) {
    const fetched = await fetchPlaylistFromUrl({
      url: config.sourceUrl,
      timeoutMs: config.connectTimeoutMs,
      allowLocalNetwork: config.allowLocalNetwork,
      signal: config.signal,
    });
    playlist = fetched.playlist;
  } else {
    throw new Error('No playlist source URL or fixture path provided.');
  }

  const channelsToScan =
    config.maxChannels > 0 ? playlist.channels.slice(0, config.maxChannels) : playlist.channels;

  const history = await loadHistoryStore(options.historyPath);
  const ffprobeAvail = await isFfprobeAvailable();
  const configuredRegions = SUPPORTED_REGIONS.map((r) => r.code).filter((code) =>
    Boolean(config.regionalEndpoints[code])
  );
  const regionalTestingConfigured =
    configuredRegions.length > 0 || Boolean(options.regionalResultsOverride?.size);

  let workingCount = 0;
  let failedCount = 0;

  emit({
    phase: 'probing',
    totalChannels: channelsToScan.length,
    checkedChannels: 0,
    workingCount: 0,
    failedCount: 0,
  });

  const results = await runWithConcurrency(
    channelsToScan,
    config.concurrency,
    config.rateLimitMs,
    async (channel): Promise<ChannelHealthResult> => {
      const attempts = await probeChannelWithRetries(channel, config);
      const anySuccess = attempts.some((a) => a.accessible);

      let regionalResults: RegionalTestResult[] = [];
      let regionalVerificationPending = false;

      if (!anySuccess && attempts.every((a) => a.errorCode !== 'CANCELLED')) {
        if (options.regionalResultsOverride?.has(channel.id)) {
          regionalResults = options.regionalResultsOverride.get(channel.id) ?? [];
        } else if (configuredRegions.length > 0) {
          regionalResults = await verifyChannelAcrossRegions(channel, {
            endpoints: config.regionalEndpoints,
            authToken: config.regionalAuthToken,
            timeoutMs: config.connectTimeoutMs,
            allowLocalNetwork: config.allowLocalNetwork,
            signal: config.signal,
          });
        } else {
          regionalVerificationPending = true;
        }
      }

      const prevHist = history.channels[channel.id];
      const classification = classifyChannel({
        attempts,
        regionalResults,
        slowThresholdMs: config.slowThresholdMs,
        history: prevHist,
        regionalTestingConfigured,
      });

      const lastAttempt = attempts[attempts.length - 1];
      const lastSuccess = [...attempts].reverse().find((a) => a.accessible);
      const checkedAt = new Date().toISOString();

      const updatedHist = updateChannelHistory(
        prevHist,
        channel.id,
        classification.status,
        classification.responseTimeMs,
        checkedAt
      );
      history.channels[channel.id] = updatedHist;

      if (classification.status === 'WORKING' || classification.status === 'SLOW') {
        workingCount++;
      } else {
        failedCount++;
      }

      return {
        id: channel.id,
        sourceIndex: channel.sourceIndex,
        tvgId: channel.tvgId,
        name: channel.name,
        tvgName: channel.tvgName,
        logo: channel.tvgLogo,
        country: channel.country,
        language: channel.language,
        category: channel.category,
        publicUrl: channel.publicUrl,
        hasSensitiveUrl: channel.hasSensitiveUrl,
        status: classification.status,
        statusReason: classification.reason,
        httpStatus: lastSuccess?.httpStatus ?? lastAttempt?.httpStatus ?? null,
        responseTimeMs: classification.responseTimeMs,
        timeToFirstByteMs: classification.timeToFirstByteMs,
        mediaDataReceived: Boolean(lastSuccess?.mediaReceived),
        probeMethod: lastSuccess?.probe.method ?? lastAttempt?.probe.method ?? 'none',
        codecVideo: lastSuccess?.probe.codecVideo ?? null,
        codecAudio: lastSuccess?.probe.codecAudio ?? null,
        resolution: lastSuccess?.probe.resolution ?? null,
        attemptsCount: attempts.length,
        successfulAttempts: attempts.filter((a) => a.accessible).length,
        attempts,
        regionalVerificationPending,
        regionalResults,
        lastCheckedAt: checkedAt,
        error: lastSuccess ? null : lastAttempt?.errorMessage ?? null,
        history: {
          consecutiveFailures: updatedHist.consecutiveFailures,
          totalChecks: updatedHist.totalChecks,
          uptimePercent:
            updatedHist.totalChecks > 0
              ? Math.round((updatedHist.totalSuccesses / updatedHist.totalChecks) * 1000) / 10
              : null,
          recentStatuses: updatedHist.recentStatuses,
          lastWorkingAt: updatedHist.lastWorkingAt,
        },
        metadata: {
          duration: channel.duration,
          attributes: channel.attrMap,
          extraDirectives: channel.extraDirectives,
        },
      };
    },
    {
      signal: config.signal,
      onProgress: (completed, total) => {
        emit({
          phase: 'probing',
          totalChannels: total,
          checkedChannels: completed,
          workingCount,
          failedCount,
        });
      },
    }
  );

  if (config.signal?.aborted) {
    emit({
      phase: 'cancelled',
      totalChannels: channelsToScan.length,
      checkedChannels: results.filter(Boolean).length,
      workingCount,
      failedCount,
      error: 'Scan cancelled by user.',
    });
    throw new Error('Scan cancelled.');
  }

  const completedAt = new Date().toISOString();
  const durationMs = Date.now() - startedAtDate.getTime();
  const validResults = results.filter(Boolean);

  const latencies = validResults
    .filter((r) => (r.status === 'WORKING' || r.status === 'SLOW') && r.responseTimeMs !== null)
    .map((r) => r.responseTimeMs as number);

  const counts = {
    total: validResults.length,
    working: validResults.filter((r) => r.status === 'WORKING').length,
    slow: validResults.filter((r) => r.status === 'SLOW').length,
    unstable: validResults.filter((r) => r.status === 'UNSTABLE').length,
    regionRestricted: validResults.filter((r) => r.status === 'REGION_RESTRICTED').length,
    unavailable: validResults.filter((r) => r.status === 'UNAVAILABLE').length,
    inconclusive: validResults.filter((r) => r.status === 'INCONCLUSIVE').length,
    healthyPlaylistCount: validResults.filter((r) => {
      if (r.hasSensitiveUrl) return false;
      if (r.status === 'WORKING') return true;
      if (config.includeSlowInHealthyPlaylist && r.status === 'SLOW') return true;
      if (config.includeRegionRestrictedInHealthyPlaylist && r.status === 'REGION_RESTRICTED') return true;
      return false;
    }).length,
    redactedUrlCount: validResults.filter((r) => r.hasSensitiveUrl).length,
    avgResponseTimeMs:
      latencies.length > 0
        ? Math.round(latencies.reduce((acc, v) => acc + v, 0) / latencies.length)
        : null,
    medianResponseTimeMs: median(latencies),
  };

  const regionalSummary = {} as HealthReport['regionalSummary'];
  for (const reg of SUPPORTED_REGIONS) {
    let tested = 0;
    let available = 0;
    let slow = 0;
    let unavailable = 0;
    let inconclusive = 0;
    for (const ch of validResults) {
      const rr = ch.regionalResults.find((x) => x.region === reg.code);
      if (!rr || rr.status === 'SKIPPED') continue;
      tested++;
      if (rr.status === 'AVAILABLE') available++;
      else if (rr.status === 'SLOW') slow++;
      else if (rr.status === 'UNAVAILABLE') unavailable++;
      else if (rr.status === 'INCONCLUSIVE') inconclusive++;
    }
    regionalSummary[reg.code as RegionCode] = {
      name: reg.name,
      tested,
      available,
      slow,
      unavailable,
      inconclusive,
    };
  }

  const effectiveRegions: RegionCode[] =
    configuredRegions.length > 0
      ? configuredRegions
      : SUPPORTED_REGIONS.map((r) => r.code).filter((code) => regionalSummary[code].tested > 0);

  const report: HealthReport = {
    schemaVersion: '1.0.0',
    project: 'Hikaru-IPTV',
    scanId,
    sourceLabel: config.sourceLabel,
    sourceKind: config.sourceKind,
    primaryRegion: config.primaryRegion,
    startedAt,
    completedAt,
    durationMs,
    contentHash: '',
    ffprobeAvailable: ffprobeAvail,
    ffprobeEnabled: config.useFfprobe,
    regionalTestingConfigured: effectiveRegions.length > 0,
    configuredRegions: effectiveRegions,
    config: {
      concurrency: config.concurrency,
      connectTimeoutMs: config.connectTimeoutMs,
      streamTimeoutMs: config.streamTimeoutMs,
      retries: config.retries,
      rateLimitMs: config.rateLimitMs,
      slowThresholdMs: config.slowThresholdMs,
    },
    summary: counts,
    regionalSummary,
    channels: validResults,
  };

  const artifacts = buildGeneratedArtifacts(playlist, report, {
    includeSlowInHealthyPlaylist: config.includeSlowInHealthyPlaylist,
    includeRegionRestrictedInHealthyPlaylist: config.includeRegionRestrictedInHealthyPlaylist,
  });
  report.contentHash = artifacts.contentHash;

  const changed = !options.previousHash || options.previousHash !== artifacts.contentHash;

  emit({
    phase: 'writing',
    totalChannels: validResults.length,
    checkedChannels: validResults.length,
    workingCount,
    failedCount,
  });

  if (changed || !options.skipIfUnchanged) {
    await writeGeneratedArtifacts(options.outDirs, artifacts);
  }

  history.updatedAt = completedAt;
  history.snapshots = [
    ...history.snapshots,
    {
      timestamp: completedAt,
      total: counts.total,
      working: counts.working,
      slow: counts.slow,
      unstable: counts.unstable,
      regionRestricted: counts.regionRestricted,
      unavailable: counts.unavailable,
      inconclusive: counts.inconclusive,
      avgResponseTimeMs: counts.avgResponseTimeMs,
    },
  ].slice(-60);
  await saveHistoryStore(options.historyPath, history);

  let readmeUpdated = false;
  if (options.readmePath && (changed || !options.skipIfUnchanged)) {
    readmeUpdated = await updateReadmeStatus(
      path.resolve(options.readmePath),
      report,
      options.repoSlug
    );
  }

  emit({
    phase: 'completed',
    totalChannels: validResults.length,
    checkedChannels: validResults.length,
    workingCount,
    failedCount,
  });

  return {
    report,
    artifacts,
    changed,
    readmeUpdated,
    history,
  };
}
