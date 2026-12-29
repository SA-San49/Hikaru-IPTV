import {
  SUPPORTED_REGIONS,
  type ChannelHealthResult,
  type ChannelRecord,
  type HealthReport,
  type HealthSummaryCounts,
  type RegionCode,
  type ShardScanResult,
} from './types.ts';

export interface ShardRange {
  shardIndex: number;
  shardTotal: number;
  start: number;
  end: number;
}

/**
 * Computes a deterministic, zero-gap, zero-overlap contiguous slice for a shard.
 * For any total >= 0 and shardTotal >= 1, the union of ranges [0..shardTotal-1]
 * covers every index in [0..total-1] exactly once.
 */
export function computeShardRange(
  total: number,
  shardIndex: number,
  shardTotal: number
): ShardRange {
  if (!Number.isInteger(shardTotal) || shardTotal < 1) {
    throw new Error(`Invalid shardTotal (${shardTotal}). Must be an integer >= 1.`);
  }
  if (!Number.isInteger(shardIndex) || shardIndex < 0 || shardIndex >= shardTotal) {
    throw new Error(`Invalid shardIndex (${shardIndex}) for shardTotal (${shardTotal}).`);
  }
  const safeTotal = Math.max(0, total);
  const start = Math.floor((shardIndex * safeTotal) / shardTotal);
  const end = Math.floor(((shardIndex + 1) * safeTotal) / shardTotal);
  return { shardIndex, shardTotal, start, end };
}

/**
 * Slices a channel list deterministically for the requested shard.
 */
export function slicePlaylistShard(
  channels: ChannelRecord[],
  shardIndex: number,
  shardTotal: number
): { range: ShardRange; channels: ChannelRecord[] } {
  const range = computeShardRange(channels.length, shardIndex, shardTotal);
  return {
    range,
    channels: channels.slice(range.start, range.end),
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
}

export function computeHealthSummary(
  channels: ChannelHealthResult[],
  options: {
    includeSlowInHealthyPlaylist: boolean;
    includeRegionRestrictedInHealthyPlaylist: boolean;
  }
): HealthSummaryCounts {
  const latencies = channels
    .filter((r) => (r.status === 'WORKING' || r.status === 'SLOW') && r.responseTimeMs !== null)
    .map((r) => r.responseTimeMs as number);

  const workingCount = channels.filter(
    (r) => !r.hasSensitiveUrl && (r.status === 'WORKING' || r.status === 'SLOW')
  ).length;
  const inconsistentCount = channels.filter(
    (r) => !r.hasSensitiveUrl && (r.status === 'INCONCLUSIVE' || r.status === 'UNSTABLE')
  ).length;
  const unavailableCount = channels.filter(
    (r) => !r.hasSensitiveUrl && r.status === 'UNAVAILABLE'
  ).length;

  return {
    total: channels.length,
    working: channels.filter((r) => r.status === 'WORKING').length,
    slow: channels.filter((r) => r.status === 'SLOW').length,
    unstable: channels.filter((r) => r.status === 'UNSTABLE').length,
    regionRestricted: channels.filter((r) => r.status === 'REGION_RESTRICTED').length,
    unavailable: channels.filter((r) => r.status === 'UNAVAILABLE').length,
    inconclusive: channels.filter((r) => r.status === 'INCONCLUSIVE').length,
    healthyPlaylistCount:
      workingCount +
      (options.includeRegionRestrictedInHealthyPlaylist
        ? channels.filter((r) => !r.hasSensitiveUrl && r.status === 'REGION_RESTRICTED').length
        : 0),
    allPlaylistCount: channels.length,
    workingPlaylistCount: workingCount,
    inconsistentPlaylistCount: inconsistentCount,
    unavailablePlaylistCount: unavailableCount,
    redactedUrlCount: channels.filter((r) => r.hasSensitiveUrl).length,
    avgResponseTimeMs:
      latencies.length > 0
        ? Math.round(latencies.reduce((acc, v) => acc + v, 0) / latencies.length)
        : null,
    medianResponseTimeMs: median(latencies),
  };
}

export function computeRegionalSummary(
  channels: ChannelHealthResult[]
): HealthReport['regionalSummary'] {
  const summary = {} as HealthReport['regionalSummary'];
  for (const reg of SUPPORTED_REGIONS) {
    let tested = 0;
    let available = 0;
    let slow = 0;
    let unavailable = 0;
    let inconclusive = 0;
    for (const ch of channels) {
      const rr = ch.regionalResults.find((x) => x.region === reg.code);
      if (!rr || rr.status === 'SKIPPED') continue;
      tested++;
      if (rr.status === 'AVAILABLE') available++;
      else if (rr.status === 'SLOW') slow++;
      else if (rr.status === 'UNAVAILABLE') unavailable++;
      else if (rr.status === 'INCONCLUSIVE') inconclusive++;
    }
    summary[reg.code as RegionCode] = {
      name: reg.name,
      tested,
      available,
      slow,
      unavailable,
      inconclusive,
    };
  }
  return summary;
}

export interface MergeShardsInput {
  sourceChannels: ChannelRecord[];
  previousReport: HealthReport | null;
  shards: ShardScanResult[];
  includeSlowInHealthyPlaylist: boolean;
  includeRegionRestrictedInHealthyPlaylist: boolean;
  sourceLabel: string;
  sourceKind: 'remote' | 'fixture';
  primaryRegion: RegionCode;
  scanId: string;
  startedAt: string;
  completedAt: string;
}

/**
 * Merges newly completed shard results on top of the previous full health report.
 * Always keeps the freshest check timestamp per channel, preserves previous healthy
 * results when a shard is missing or stopped early, and guarantees zero duplicate entries.
 */
export function mergeShardReports(input: MergeShardsInput): {
  report: HealthReport;
  updatedFromShards: number;
  preservedFromPrevious: number;
  pendingUnchecked: number;
} {
  const mergedById = new Map<string, ChannelHealthResult>();

  // Seed from previous full report so unaffected shards keep their latest verified state.
  if (input.previousReport?.channels) {
    for (const prev of input.previousReport.channels) {
      mergedById.set(prev.id, prev);
    }
  }

  // Apply fresh shard results in chronological completion order (newer timestamp always wins).
  const sortedShards = [...input.shards].sort(
    (a, b) => new Date(a.completedAt).getTime() - new Date(b.completedAt).getTime()
  );

  const updatedIds = new Set<string>();
  for (const shard of sortedShards) {
    for (const ch of shard.channels) {
      const existing = mergedById.get(ch.id);
      if (
        !existing ||
        new Date(ch.lastCheckedAt).getTime() >= new Date(existing.lastCheckedAt).getTime()
      ) {
        mergedById.set(ch.id, ch);
        updatedIds.add(ch.id);
      }
    }
  }

  const orderedChannels: ChannelHealthResult[] = [];
  let preservedFromPrevious = 0;
  let pendingUnchecked = 0;

  for (const src of input.sourceChannels) {
    const existing = mergedById.get(src.id);
    if (existing) {
      if (!updatedIds.has(src.id)) preservedFromPrevious++;
      const resolvedCountry =
        existing.country && existing.country !== 'Unknown' ? existing.country : src.country;
      const resolvedCountryCode = existing.countryCode || src.countryCode || '';
      orderedChannels.push({
        ...existing,
        sourceIndex: src.sourceIndex,
        country: resolvedCountry,
        countryCode: resolvedCountryCode,
        metadata: {
          duration: existing.metadata?.duration ?? src.duration,
          attributes: { ...src.attrMap, ...(existing.metadata?.attributes ?? {}) },
          extraDirectives:
            existing.metadata?.extraDirectives?.length > 0
              ? existing.metadata.extraDirectives
              : src.extraDirectives,
        },
      });
    } else {
      pendingUnchecked++;
      orderedChannels.push({
        id: src.id,
        sourceIndex: src.sourceIndex,
        tvgId: src.tvgId,
        name: src.name,
        tvgName: src.tvgName,
        logo: src.tvgLogo,
        country: src.country,
        countryCode: src.countryCode,
        language: src.language,
        category: src.category,
        publicUrl: src.publicUrl,
        hasSensitiveUrl: src.hasSensitiveUrl,
        status: 'INCONCLUSIVE',
        statusReason: 'Pending first scan by assigned shard.',
        httpStatus: null,
        responseTimeMs: null,
        timeToFirstByteMs: null,
        mediaDataReceived: false,
        probeMethod: 'none',
        codecVideo: null,
        codecAudio: null,
        resolution: null,
        videoQuality: null,
        attemptsCount: 0,
        successfulAttempts: 0,
        attempts: [],
        regionalVerificationPending: true,
        regionalResults: [],
        lastCheckedAt: input.completedAt,
        error: null,
        history: {
          consecutiveFailures: 0,
          totalChecks: 0,
          uptimePercent: null,
          recentStatuses: [],
          lastWorkingAt: null,
        },
        metadata: {
          duration: src.duration,
          attributes: src.attrMap,
          extraDirectives: src.extraDirectives,
        },
      });
    }
  }

  const refShard = sortedShards[sortedShards.length - 1];
  const summary = computeHealthSummary(orderedChannels, {
    includeSlowInHealthyPlaylist: input.includeSlowInHealthyPlaylist,
    includeRegionRestrictedInHealthyPlaylist: input.includeRegionRestrictedInHealthyPlaylist,
  });
  const regionalSummary = computeRegionalSummary(orderedChannels);
  const configuredRegions = SUPPORTED_REGIONS.map((r) => r.code).filter(
    (code) => regionalSummary[code].tested > 0
  );
  const totalShardDurationMs = sortedShards.reduce((acc, s) => acc + s.durationMs, 0);

  const report: HealthReport = {
    schemaVersion: '1.0.0',
    project: 'Hikaru-IPTV',
    scanId: input.scanId,
    sourceLabel: input.sourceLabel,
    sourceKind: input.sourceKind,
    primaryRegion: input.primaryRegion,
    startedAt: refShard?.startedAt ?? input.startedAt,
    completedAt: input.completedAt,
    durationMs: totalShardDurationMs,
    contentHash: '',
    ffprobeAvailable: refShard?.ffprobeAvailable ?? input.previousReport?.ffprobeAvailable ?? false,
    ffprobeEnabled: refShard?.ffprobeEnabled ?? input.previousReport?.ffprobeEnabled ?? true,
    regionalTestingConfigured: configuredRegions.length > 0,
    configuredRegions,
    config: refShard?.config ??
      input.previousReport?.config ?? {
        concurrency: 32,
        connectTimeoutMs: 5000,
        streamTimeoutMs: 7000,
        retries: 1,
        rateLimitMs: 15,
        slowThresholdMs: 2500,
      },
    summary,
    regionalSummary,
    channels: orderedChannels,
  };

  return {
    report,
    updatedFromShards: updatedIds.size,
    preservedFromPrevious,
    pendingUnchecked,
  };
}
