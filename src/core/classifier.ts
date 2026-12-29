import type {
  ChannelHistoryEntry,
  HealthStatus,
  ProbeAttemptResult,
  RegionalTestResult,
} from './types.ts';

export interface ClassificationInput {
  attempts: ProbeAttemptResult[];
  regionalResults: RegionalTestResult[];
  slowThresholdMs: number;
  history: ChannelHistoryEntry | undefined;
  regionalTestingConfigured: boolean;
}

export interface ClassificationOutput {
  status: HealthStatus;
  reason: string;
  responseTimeMs: number | null;
  timeToFirstByteMs: number | null;
}

const HISTORY_WINDOW = 10;

/**
 * Classifies a channel using multi-attempt results, authorized regional tests,
 * and historical rolling performance.
 */
export function classifyChannel(input: ClassificationInput): ClassificationOutput {
  const { attempts, regionalResults, slowThresholdMs, history, regionalTestingConfigured } = input;

  if (attempts.length === 0) {
    return {
      status: 'INCONCLUSIVE',
      reason: 'No probe attempts were recorded.',
      responseTimeMs: null,
      timeToFirstByteMs: null,
    };
  }

  const lastAttempt = attempts[attempts.length - 1];
  const successes = attempts.filter((a) => a.accessible);
  const lastSuccess = successes[successes.length - 1];

  const responseTimeMs = lastSuccess
    ? lastSuccess.totalDurationMs
    : lastAttempt.connectLatencyMs ?? lastAttempt.totalDurationMs;
  const timeToFirstByteMs = lastSuccess
    ? lastSuccess.timeToFirstByteMs ?? lastSuccess.totalDurationMs
    : lastAttempt.timeToFirstByteMs;

  if (lastAttempt.errorCode === 'CANCELLED') {
    return {
      status: 'INCONCLUSIVE',
      reason: 'Scan was cancelled before completing verification.',
      responseTimeMs: null,
      timeToFirstByteMs: null,
    };
  }

  // Case 1: At least one attempt succeeded during this scan.
  if (successes.length > 0) {
    // Flaky within this scan (failed before succeeding on retry).
    if (successes.length < attempts.length) {
      return {
        status: 'UNSTABLE',
        reason: `Succeeded on retry (${successes.length}/${attempts.length} attempts passed).`,
        responseTimeMs,
        timeToFirstByteMs,
      };
    }

    // Check historical instability: frequently failing in recent scans.
    if (history && history.recentStatuses.length >= 3) {
      const recent = history.recentStatuses.slice(-(HISTORY_WINDOW - 1));
      const failureCount = recent.filter(
        (s) => s === 'UNAVAILABLE' || s === 'UNSTABLE' || s === 'INCONCLUSIVE'
      ).length;
      if (failureCount >= Math.ceil(recent.length * 0.4)) {
        return {
          status: 'UNSTABLE',
          reason: `Passed current scan but failed ${failureCount} of last ${recent.length} recorded scans.`,
          responseTimeMs,
          timeToFirstByteMs,
        };
      }
    }

    if ((responseTimeMs ?? 0) > slowThresholdMs) {
      return {
        status: 'SLOW',
        reason: `Stream delivered media in ${responseTimeMs}ms (above ${slowThresholdMs}ms threshold).`,
        responseTimeMs,
        timeToFirstByteMs,
      };
    }

    return {
      status: 'WORKING',
      reason: `Media verified in ${responseTimeMs}ms (${lastSuccess.probe.method}).`,
      responseTimeMs,
      timeToFirstByteMs,
    };
  }

  // Case 2: Primary test exhausted all attempts without media data.
  // Consult authorized regional results first.
  const activeRegional = regionalResults.filter((r) => r.status !== 'SKIPPED');
  if (activeRegional.length > 0) {
    const regionalAvailable = activeRegional.filter(
      (r) => r.status === 'AVAILABLE' || r.status === 'SLOW'
    );
    const regionalUnavailable = activeRegional.filter((r) => r.status === 'UNAVAILABLE');
    const regionalInconclusive = activeRegional.filter((r) => r.status === 'INCONCLUSIVE');

    if (regionalAvailable.length > 0) {
      const names = regionalAvailable.map((r) => r.regionName).join(', ');
      return {
        status: 'REGION_RESTRICTED',
        reason: `Failed primary check but verified reachable from: ${names}.`,
        responseTimeMs: regionalAvailable[0].responseTimeMs ?? responseTimeMs,
        timeToFirstByteMs,
      };
    }

    if (regionalUnavailable.length > 0 && regionalInconclusive.length === 0) {
      return {
        status: 'UNAVAILABLE',
        reason: `Unavailable across primary and all ${regionalUnavailable.length} regional runners.`,
        responseTimeMs,
        timeToFirstByteMs,
      };
    }

    return {
      status: 'INCONCLUSIVE',
      reason: `Primary check failed and ${regionalInconclusive.length} regional verification(s) were inconclusive.`,
      responseTimeMs,
      timeToFirstByteMs,
    };
  }

  // Case 3: No regional verification ran. Distinguish explicit permanent failures
  // from ambiguous/blocked errors (403 geo/auth block or timeout without regional checks).
  const permanent404 = attempts.every((a) => a.httpStatus === 404 || a.httpStatus === 410);
  const noMedia200 = attempts.every((a) => a.errorCode === 'NO_MEDIA_DATA' || a.errorCode === 'EMPTY_HLS');
  const invalidUrl = attempts.every((a) => a.errorCode === 'INVALID_URL');

  if (invalidUrl || permanent404 || noMedia200) {
    return {
      status: 'UNAVAILABLE',
      reason: lastAttempt.errorMessage ?? `Failed all ${attempts.length} attempt(s).`,
      responseTimeMs,
      timeToFirstByteMs,
    };
  }

  // If HTTP 403/451 (often geo-restriction) or timeout and regional testing is unavailable, mark INCONCLUSIVE.
  const possiblyGeoBlocked = attempts.some(
    (a) =>
      a.httpStatus === 403 ||
      a.httpStatus === 451 ||
      a.errorCode === 'CONNECT_TIMEOUT' ||
      a.errorCode === 'STREAM_TIMEOUT'
  );
  if (possiblyGeoBlocked && !regionalTestingConfigured) {
    return {
      status: 'INCONCLUSIVE',
      reason: `${lastAttempt.errorMessage ?? 'Primary probe failed'}. Regional verification unavailable to rule out geo-restriction.`,
      responseTimeMs,
      timeToFirstByteMs,
    };
  }

  // Multi-attempt history: a single transient failure for a previously working channel
  // becomes UNSTABLE until repeated failures confirm UNAVAILABLE.
  if (history && history.consecutiveFailures === 0 && history.totalSuccesses > 0) {
    return {
      status: 'UNSTABLE',
      reason: `Previously working channel failed current scan (${lastAttempt.errorMessage ?? 'error'}).`,
      responseTimeMs,
      timeToFirstByteMs,
    };
  }

  return {
    status: 'UNAVAILABLE',
    reason: lastAttempt.errorMessage ?? `Failed ${attempts.length} attempt(s).`,
    responseTimeMs,
    timeToFirstByteMs,
  };
}

/**
 * Computes the updated historical entry for a channel after a scan.
 */
export function updateChannelHistory(
  previous: ChannelHistoryEntry | undefined,
  channelId: string,
  status: HealthStatus,
  responseTimeMs: number | null,
  checkedAt: string
): ChannelHistoryEntry {
  const prevRecent = previous?.recentStatuses ?? [];
  const nextRecent = [...prevRecent, status].slice(-HISTORY_WINDOW);
  const isSuccess = status === 'WORKING' || status === 'SLOW';
  const totalChecks = (previous?.totalChecks ?? 0) + 1;
  const totalSuccesses = (previous?.totalSuccesses ?? 0) + (isSuccess ? 1 : 0);
  const consecutiveFailures = isSuccess ? 0 : (previous?.consecutiveFailures ?? 0) + 1;

  let avgLatencyMs = previous?.avgLatencyMs ?? null;
  if (isSuccess && responseTimeMs !== null) {
    avgLatencyMs =
      avgLatencyMs === null
        ? responseTimeMs
        : Math.round(avgLatencyMs * 0.7 + responseTimeMs * 0.3);
  }

  return {
    channelId,
    recentStatuses: nextRecent,
    consecutiveFailures,
    totalChecks,
    totalSuccesses,
    avgLatencyMs,
    lastWorkingAt: isSuccess ? checkedAt : previous?.lastWorkingAt ?? null,
    lastCheckedAt: checkedAt,
  };
}
