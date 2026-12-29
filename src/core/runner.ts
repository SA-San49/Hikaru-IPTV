import crypto from 'node:crypto';
import path from 'node:path';
import { isFfprobeAvailable, probeChannelWithRetries, runWithConcurrency } from './checker.ts';
import { classifyChannel, updateChannelHistory } from './classifier.ts';
import { fetchPlaylistFromUrl, loadPlaylistFromFile } from './fetcher.ts';
import {
  atomicWriteFile,
  buildGeneratedArtifacts,
  loadHistoryStore,
  saveHistoryStore,
  updateReadmeStatus,
  writeGeneratedArtifacts,
  type GeneratedArtifacts,
} from './outputs.ts';
import { verifyChannelAcrossRegions } from './regions.ts';
import {
  computeHealthSummary,
  computeRegionalSummary,
  slicePlaylistShard,
} from './sharding.ts';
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
  type ShardScanResult,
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
  shardIndex?: number;
  shardTotal?: number;
  shardOutPath?: string;
  regionalResultsOverride?: Map<string, RegionalTestResult[]>;
  onProgress?: (progress: ScanProgress) => void;
}

export interface RunScanResult {
  report: HealthReport;
  artifacts: GeneratedArtifacts;
  shardResult?: ShardScanResult;
  changed: boolean;
  readmeUpdated: boolean;
  history: HistoryStore;
}

function extractHostnameKey(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return 'unknown';
  }
}

/**
 * Executes an end-to-end Hikaru IPTV health scan cycle:
 * fetch/load -> optional deterministic shard slice -> probe with retries & per-host limiting
 * -> regional verification -> classify -> write shard JSON or full outputs & update README.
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
      timeoutMs: Math.max(config.connectTimeoutMs, 15000),
      allowLocalNetwork: config.allowLocalNetwork,
      signal: config.signal,
    });
    playlist = fetched.playlist;
  } else {
    throw new Error('No playlist source URL or fixture path provided.');
  }

  const isSharded =
    typeof options.shardIndex === 'number' &&
    typeof options.shardTotal === 'number' &&
    options.shardTotal > 1;

  let sliceStart = 0;
  let sliceEnd = playlist.channels.length;
  let channelsToScan = playlist.channels;

  if (isSharded) {
    const sliced = slicePlaylistShard(
      playlist.channels,
      options.shardIndex!,
      options.shardTotal!
    );
    sliceStart = sliced.range.start;
    sliceEnd = sliced.range.end;
    channelsToScan = sliced.channels;
  }

  if (config.maxChannels > 0) {
    channelsToScan = channelsToScan.slice(0, config.maxChannels);
  }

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
        countryCode: channel.countryCode,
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
        videoQuality: lastSuccess?.probe.videoQuality ?? null,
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
      maxPerHost: config.maxPerHost ?? 3,
      getKey: (ch) => extractHostnameKey(ch.url),
      deadlineAtMs: config.deadlineAtMs,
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
  const timedOutGracefully =
    Boolean(config.deadlineAtMs) && validResults.length < channelsToScan.length;

  const counts = computeHealthSummary(validResults, {
    includeSlowInHealthyPlaylist: config.includeSlowInHealthyPlaylist,
    includeRegionRestrictedInHealthyPlaylist: config.includeRegionRestrictedInHealthyPlaylist,
  });
  const regionalSummary = computeRegionalSummary(validResults);
  const effectiveRegions: RegionCode[] =
    configuredRegions.length > 0
      ? configuredRegions
      : SUPPORTED_REGIONS.map((r) => r.code).filter((code) => regionalSummary[code].tested > 0);

  const reportConfig: HealthReport['config'] = {
    concurrency: config.concurrency,
    connectTimeoutMs: config.connectTimeoutMs,
    streamTimeoutMs: config.streamTimeoutMs,
    retries: config.retries,
    rateLimitMs: config.rateLimitMs,
    slowThresholdMs: config.slowThresholdMs,
  };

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
    config: reportConfig,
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

  let shardResult: ShardScanResult | undefined;
  if (isSharded || options.shardOutPath) {
    shardResult = {
      schemaVersion: '1.0.0',
      shardIndex: options.shardIndex ?? 0,
      shardTotal: options.shardTotal ?? 1,
      sliceStart,
      sliceEnd,
      sourceTotal: playlist.channels.length,
      startedAt,
      completedAt,
      durationMs,
      timedOutGracefully,
      sourceLabel: config.sourceLabel,
      sourceKind: config.sourceKind,
      primaryRegion: config.primaryRegion,
      ffprobeAvailable: ffprobeAvail,
      ffprobeEnabled: config.useFfprobe,
      config: reportConfig,
      channels: validResults,
    };
    if (options.shardOutPath) {
      await atomicWriteFile(options.shardOutPath, JSON.stringify(shardResult) + '\n');
    }
  } else {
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
  }

  let readmeUpdated = false;
  if (!isSharded && options.readmePath && (changed || !options.skipIfUnchanged)) {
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
    shardResult,
    changed,
    readmeUpdated,
    history,
  };
}
