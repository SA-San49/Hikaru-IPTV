export type HealthStatus =
  | 'WORKING'
  | 'SLOW'
  | 'UNSTABLE'
  | 'REGION_RESTRICTED'
  | 'UNAVAILABLE'
  | 'INCONCLUSIVE';

export type RegionCode = 'bd' | 'in' | 'sg' | 'us' | 'eu';

export interface RegionDefinition {
  code: RegionCode;
  name: string;
  shortLabel: string;
}

export const SUPPORTED_REGIONS: readonly RegionDefinition[] = [
  { code: 'bd', name: 'Bangladesh', shortLabel: 'BD' },
  { code: 'in', name: 'India', shortLabel: 'IN' },
  { code: 'sg', name: 'Singapore', shortLabel: 'SG' },
  { code: 'us', name: 'United States', shortLabel: 'US' },
  { code: 'eu', name: 'Europe', shortLabel: 'EU' },
] as const;

export interface ParsedAttribute {
  key: string;
  value: string;
  quote: '"' | "'" | '';
  raw: string;
}

export interface M3UHeader {
  rawLine: string;
  attributes: ParsedAttribute[];
  epgUrl: string | null;
}

export interface ChannelRecord {
  /** Deterministic identifier derived from tvg-id or redacted URL + name */
  id: string;
  /** Original index in source playlist (0-based) */
  sourceIndex: number;
  /** Original #EXTINF duration value (commonly -1 or 0) */
  duration: string;
  /** All #EXTINF key/value attributes preserved in exact source order */
  attributes: ParsedAttribute[];
  /** Lookup map of lowercased attribute keys to preserved values */
  attrMap: Record<string, string>;
  /** Exact raw #EXTINF line as received from source */
  rawExtInf: string;
  /** Any extra directive lines between #EXTINF and URL (#EXTVLCOPT, #KODIPROP, #EXTGRP, etc.) */
  extraDirectives: string[];
  /** Channel display name exactly as written after the #EXTINF comma */
  name: string;
  /** Original stream URL (kept in memory for probing; redacted if tokenized in public outputs) */
  url: string;
  /** Public-safe URL with auth/token query parameters redacted when detected */
  publicUrl: string;
  /** True when the original URL appeared to contain sensitive auth/token query params or credentials */
  hasSensitiveUrl: boolean;
  /** Convenience metadata aliases extracted directly from attrMap */
  tvgId: string;
  tvgName: string;
  tvgLogo: string;
  country: string;
  countryCode?: string;
  language: string;
  category: string;
}

export interface ParsedPlaylist {
  header: M3UHeader;
  leadingComments: string[];
  channels: ChannelRecord[];
  trailingLines: string[];
  malformedLines: number;
}

export interface MediaProbeInfo {
  method: 'hls' | 'dash' | 'mpeg-ts' | 'container' | 'ffprobe' | 'none';
  mediaDataReceived: boolean;
  bytesSampled: number;
  contentType: string | null;
  codecVideo: string | null;
  codecAudio: string | null;
  resolution: string | null;
  videoQuality?: string | null;
  segmentChecked: boolean;
}

export interface ProbeAttemptResult {
  attempt: number;
  timestamp: string;
  connected: boolean;
  httpStatus: number | null;
  connectLatencyMs: number | null;
  timeToFirstByteMs: number | null;
  totalDurationMs: number;
  mediaReceived: boolean;
  accessible: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  probe: MediaProbeInfo;
}

export interface RegionalTestResult {
  region: RegionCode;
  regionName: string;
  status: 'AVAILABLE' | 'UNAVAILABLE' | 'SLOW' | 'INCONCLUSIVE' | 'SKIPPED';
  httpStatus: number | null;
  responseTimeMs: number | null;
  mediaReceived: boolean;
  checkedAt: string;
  runnerId: string | null;
  error: string | null;
}

export interface ChannelHistoryEntry {
  channelId: string;
  recentStatuses: HealthStatus[];
  consecutiveFailures: number;
  totalChecks: number;
  totalSuccesses: number;
  avgLatencyMs: number | null;
  lastWorkingAt: string | null;
  lastCheckedAt: string;
}

export interface ChannelHealthResult {
  id: string;
  sourceIndex: number;
  tvgId: string;
  name: string;
  tvgName: string;
  logo: string;
  country: string;
  countryCode?: string;
  language: string;
  category: string;
  publicUrl: string;
  hasSensitiveUrl: boolean;
  status: HealthStatus;
  statusReason: string;
  httpStatus: number | null;
  responseTimeMs: number | null;
  timeToFirstByteMs: number | null;
  mediaDataReceived: boolean;
  probeMethod: MediaProbeInfo['method'];
  codecVideo: string | null;
  codecAudio: string | null;
  resolution: string | null;
  videoQuality?: string | null;
  attemptsCount: number;
  successfulAttempts: number;
  attempts: ProbeAttemptResult[];
  regionalVerificationPending: boolean;
  regionalResults: RegionalTestResult[];
  lastCheckedAt: string;
  error: string | null;
  history: {
    consecutiveFailures: number;
    totalChecks: number;
    uptimePercent: number | null;
    recentStatuses: HealthStatus[];
    lastWorkingAt: string | null;
  };
  metadata: {
    duration: string;
    attributes: Record<string, string>;
    extraDirectives: string[];
  };
}

export interface HealthSummaryCounts {
  total: number;
  working: number;
  slow: number;
  unstable: number;
  regionRestricted: number;
  unavailable: number;
  inconclusive: number;
  healthyPlaylistCount: number;
  allPlaylistCount?: number;
  workingPlaylistCount?: number;
  inconsistentPlaylistCount?: number;
  unavailablePlaylistCount?: number;
  redactedUrlCount: number;
  avgResponseTimeMs: number | null;
  medianResponseTimeMs: number | null;
}

export interface ScanSnapshot {
  timestamp: string;
  total: number;
  working: number;
  slow: number;
  unstable: number;
  regionRestricted: number;
  unavailable: number;
  inconclusive: number;
  avgResponseTimeMs: number | null;
}

export interface HealthReport {
  schemaVersion: '1.0.0';
  project: 'Hikaru-IPTV';
  scanId: string;
  sourceLabel: string;
  sourceKind: 'remote' | 'fixture';
  primaryRegion: RegionCode;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  contentHash: string;
  ffprobeAvailable: boolean;
  ffprobeEnabled: boolean;
  regionalTestingConfigured: boolean;
  configuredRegions: RegionCode[];
  config: {
    concurrency: number;
    connectTimeoutMs: number;
    streamTimeoutMs: number;
    retries: number;
    rateLimitMs: number;
    slowThresholdMs: number;
  };
  summary: HealthSummaryCounts;
  regionalSummary: Record<
    RegionCode,
    {
      name: string;
      tested: number;
      available: number;
      slow: number;
      unavailable: number;
      inconclusive: number;
    }
  >;
  channels: ChannelHealthResult[];
}

export interface HistoryStore {
  schemaVersion: '1.0.0';
  updatedAt: string;
  snapshots: ScanSnapshot[];
  channels: Record<string, ChannelHistoryEntry>;
}

export interface ScanConfig {
  sourceUrl?: string;
  sourceKind: 'remote' | 'fixture';
  sourceLabel: string;
  primaryRegion: RegionCode;
  concurrency: number;
  maxPerHost?: number;
  connectTimeoutMs: number;
  streamTimeoutMs: number;
  retries: number;
  backoffBaseMs: number;
  rateLimitMs: number;
  slowThresholdMs: number;
  maxBytesPerProbe: number;
  useFfprobe: boolean;
  ffprobeMode?: 'always' | 'fallback' | 'off';
  maxChannels: number;
  deadlineAtMs?: number;
  includeSlowInHealthyPlaylist: boolean;
  includeRegionRestrictedInHealthyPlaylist: boolean;
  allowLocalNetwork: boolean;
  regionalEndpoints: Partial<Record<RegionCode, string>>;
  regionalAuthToken?: string;
  signal?: AbortSignal;
}

export interface ShardScanResult {
  schemaVersion: '1.0.0';
  shardIndex: number;
  shardTotal: number;
  sliceStart: number;
  sliceEnd: number;
  sourceTotal: number;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  timedOutGracefully: boolean;
  sourceLabel: string;
  sourceKind: 'remote' | 'fixture';
  primaryRegion: RegionCode;
  ffprobeAvailable: boolean;
  ffprobeEnabled: boolean;
  config: HealthReport['config'];
  channels: ChannelHealthResult[];
}

export interface ScanProgress {
  active: boolean;
  scanId: string | null;
  phase: 'idle' | 'fetching' | 'probing' | 'regional' | 'writing' | 'completed' | 'cancelled' | 'failed';
  totalChannels: number;
  checkedChannels: number;
  workingCount: number;
  failedCount: number;
  startedAt: string | null;
  error: string | null;
}
