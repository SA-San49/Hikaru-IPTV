import { sanitizeLogMessage, validateExternalUrl } from './security.ts';
import {
  SUPPORTED_REGIONS,
  type ChannelRecord,
  type RegionCode,
  type RegionalTestResult,
} from './types.ts';

export interface RegionalVerifyOptions {
  endpoints: Partial<Record<RegionCode, string>>;
  authToken?: string;
  timeoutMs?: number;
  allowLocalNetwork?: boolean;
  signal?: AbortSignal;
}

/**
 * Queries legitimate, authorized regional verification runners for a channel
 * that failed its primary check. Never spoofs IP headers.
 */
export async function verifyChannelAcrossRegions(
  channel: ChannelRecord,
  options: RegionalVerifyOptions
): Promise<RegionalTestResult[]> {
  const configuredRegions = SUPPORTED_REGIONS.filter((r) => Boolean(options.endpoints[r.code]));
  if (configuredRegions.length === 0) {
    return [];
  }

  const timeoutMs = options.timeoutMs ?? 8000;

  const tasks = configuredRegions.map(async (region): Promise<RegionalTestResult> => {
    const endpoint = options.endpoints[region.code];
    const checkedAt = new Date().toISOString();

    if (!endpoint) {
      return {
        region: region.code,
        regionName: region.name,
        status: 'SKIPPED',
        httpStatus: null,
        responseTimeMs: null,
        mediaReceived: false,
        checkedAt,
        runnerId: null,
        error: 'Regional runner not configured',
      };
    }

    let safeEndpoint: URL;
    try {
      safeEndpoint = validateExternalUrl(endpoint, options.allowLocalNetwork ?? false);
    } catch (err) {
      return {
        region: region.code,
        regionName: region.name,
        status: 'INCONCLUSIVE',
        httpStatus: null,
        responseTimeMs: null,
        mediaReceived: false,
        checkedAt,
        runnerId: null,
        error: err instanceof Error ? err.message : 'Invalid regional runner URL',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Regional runner timeout')), timeoutMs);
    const onParentAbort = () => controller.abort(new Error('Scan cancelled'));
    if (options.signal) {
      options.signal.addEventListener('abort', onParentAbort, { once: true });
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': 'Hikaru-IPTV-Coordinator/1.0',
      };
      if (options.authToken) {
        headers.Authorization = `Bearer ${options.authToken}`;
      }

      const response = await fetch(safeEndpoint.toString(), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          channelId: channel.id,
          url: channel.url,
          region: region.code,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        return {
          region: region.code,
          regionName: region.name,
          status: 'INCONCLUSIVE',
          httpStatus: response.status,
          responseTimeMs: null,
          mediaReceived: false,
          checkedAt,
          runnerId: null,
          error: `Regional runner returned HTTP ${response.status}`,
        };
      }

      const data = (await response.json()) as {
        status?: 'AVAILABLE' | 'UNAVAILABLE' | 'SLOW' | 'INCONCLUSIVE';
        httpStatus?: number | null;
        responseTimeMs?: number | null;
        mediaReceived?: boolean;
        runnerId?: string | null;
        error?: string | null;
      };

      const status =
        data.status === 'AVAILABLE' ||
        data.status === 'UNAVAILABLE' ||
        data.status === 'SLOW' ||
        data.status === 'INCONCLUSIVE'
          ? data.status
          : 'INCONCLUSIVE';

      return {
        region: region.code,
        regionName: region.name,
        status,
        httpStatus: typeof data.httpStatus === 'number' ? data.httpStatus : null,
        responseTimeMs: typeof data.responseTimeMs === 'number' ? data.responseTimeMs : null,
        mediaReceived: Boolean(data.mediaReceived),
        checkedAt,
        runnerId: typeof data.runnerId === 'string' ? data.runnerId : `runner-${region.code}`,
        error: data.error ? sanitizeLogMessage(data.error) : null,
      };
    } catch (err) {
      return {
        region: region.code,
        regionName: region.name,
        status: 'INCONCLUSIVE',
        httpStatus: null,
        responseTimeMs: null,
        mediaReceived: false,
        checkedAt,
        runnerId: null,
        error: sanitizeLogMessage(err instanceof Error ? err.message : 'Regional runner error'),
      };
    } finally {
      clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener('abort', onParentAbort);
      }
    }
  });

  return await Promise.all(tasks);
}

/**
 * Parses HIKARU_REGIONAL_ENDPOINTS_JSON safely into a typed map.
 */
export function parseRegionalEndpointsEnv(raw: string | undefined): Partial<Record<RegionCode, string>> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const result: Partial<Record<RegionCode, string>> = {};
    for (const region of SUPPORTED_REGIONS) {
      const value = parsed[region.code];
      if (typeof value === 'string' && value.trim()) {
        result[region.code] = value.trim();
      }
    }
    return result;
  } catch {
    return {};
  }
}
