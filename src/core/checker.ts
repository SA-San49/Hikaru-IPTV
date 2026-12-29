import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { redactUrl, sanitizeLogMessage, validateExternalUrl } from './security.ts';
import type {
  ChannelRecord,
  MediaProbeInfo,
  ProbeAttemptResult,
  ScanConfig,
} from './types.ts';

const execFileAsync = promisify(execFile);

let cachedFfprobeAvailable: boolean | null = null;

/**
 * Checks once whether `ffprobe` is installed on the host runner.
 */
export async function isFfprobeAvailable(): Promise<boolean> {
  if (cachedFfprobeAvailable !== null) {
    return cachedFfprobeAvailable;
  }
  try {
    await execFileAsync('ffprobe', ['-version'], { timeout: 3000 });
    cachedFfprobeAvailable = true;
  } catch {
    cachedFfprobeAvailable = false;
  }
  return cachedFfprobeAvailable;
}

/**
 * Inspects a sample buffer to verify whether real media bytes arrived.
 * HTTP 200 alone with HTML, JSON errors, or empty payload returns false.
 */
export function detectMediaSignature(
  chunk: Uint8Array,
  contentType: string | null
): { isMedia: boolean; kind: 'hls' | 'mpeg-ts' | 'container' | 'none' } {
  if (chunk.byteLength === 0) {
    return { isMedia: false, kind: 'none' };
  }

  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(chunk.subarray(0, Math.min(chunk.byteLength, 512)))
    .trimStart();

  // Reject obvious HTML/error responses disguised as HTTP 200.
  const lowerCt = (contentType ?? '').toLowerCase();
  const lowerHead = headText.toLowerCase();
  if (
    lowerHead.startsWith('<!doctype html') ||
    lowerHead.startsWith('<html') ||
    lowerHead.startsWith('<?xml') ||
    (lowerCt.includes('text/html') && !headText.startsWith('#EXTM3U'))
  ) {
    return { isMedia: false, kind: 'none' };
  }

  // HLS playlist detection
  if (headText.startsWith('#EXTM3U')) {
    return { isMedia: true, kind: 'hls' };
  }

  // MPEG-TS sync byte 0x47 recurring at 188-byte packet stride
  if (chunk[0] === 0x47) {
    if (chunk.byteLength < 189 || chunk[188] === 0x47) {
      return { isMedia: true, kind: 'mpeg-ts' };
    }
  }

  // Scan first few bytes for a 0x47 MPEG-TS packet alignment
  if (chunk.byteLength >= 376) {
    for (let offset = 0; offset < Math.min(188, chunk.byteLength - 188); offset++) {
      if (chunk[offset] === 0x47 && chunk[offset + 188] === 0x47) {
        return { isMedia: true, kind: 'mpeg-ts' };
      }
    }
  }

  // FLV magic bytes: "FLV"
  if (chunk.byteLength >= 3 && chunk[0] === 0x46 && chunk[1] === 0x4c && chunk[2] === 0x56) {
    return { isMedia: true, kind: 'container' };
  }

  // MP4 / fMP4 / MOV box: "ftyp" at offset 4
  if (
    chunk.byteLength >= 8 &&
    chunk[4] === 0x66 &&
    chunk[5] === 0x74 &&
    chunk[6] === 0x79 &&
    chunk[7] === 0x70
  ) {
    return { isMedia: true, kind: 'container' };
  }

  // WebM / Matroska EBML header: 1A 45 DF A3
  if (
    chunk.byteLength >= 4 &&
    chunk[0] === 0x1a &&
    chunk[1] === 0x45 &&
    chunk[2] === 0xdf &&
    chunk[3] === 0xa3
  ) {
    return { isMedia: true, kind: 'container' };
  }

  // Ogg header: "OggS"
  if (
    chunk.byteLength >= 4 &&
    chunk[0] === 0x4f &&
    chunk[1] === 0x67 &&
    chunk[2] === 0x67 &&
    chunk[3] === 0x53
  ) {
    return { isMedia: true, kind: 'container' };
  }

  // Known binary video/audio MIME types with substantial non-text bytes
  if (
    (lowerCt.startsWith('video/') ||
      lowerCt.startsWith('audio/') ||
      lowerCt.includes('mp2t') ||
      lowerCt.includes('application/octet-stream')) &&
    chunk.byteLength >= 188 &&
    !headText.startsWith('{') &&
    !headText.startsWith('[')
  ) {
    return { isMedia: true, kind: 'container' };
  }

  return { isMedia: false, kind: 'none' };
}

/**
 * Extracts the first playable media or nested variant URL from an HLS playlist body.
 */
export function extractFirstHlsUri(manifestText: string, baseUrl: string): string | null {
  const lines = manifestText.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    try {
      return new URL(line, baseUrl).toString();
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Runs ffprobe safely via execFile (no shell interpolation) to verify codecs
 * and actual decodable stream properties.
 */
export async function probeWithFfprobe(
  streamUrl: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{
  ok: boolean;
  codecVideo: string | null;
  codecAudio: string | null;
  resolution: string | null;
  error: string | null;
}> {
  const available = await isFfprobeAvailable();
  if (!available) {
    return { ok: false, codecVideo: null, codecAudio: null, resolution: null, error: 'ffprobe unavailable' };
  }

  const args = [
    '-v', 'error',
    '-print_format', 'json',
    '-show_streams',
    '-analyzeduration', String(Math.min(timeoutMs * 1000, 5_000_000)),
    '-probesize', '1048576',
    streamUrl,
  ];

  try {
    const { stdout } = await execFileAsync('ffprobe', args, {
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      signal,
    });
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
      }>;
    };
    const streams = parsed.streams ?? [];
    const video = streams.find((s) => s.codec_type === 'video');
    const audio = streams.find((s) => s.codec_type === 'audio');
    if (!video && !audio) {
      return {
        ok: false,
        codecVideo: null,
        codecAudio: null,
        resolution: null,
        error: 'ffprobe found no audio or video streams',
      };
    }
    const resolution = video?.width && video?.height ? `${video.width}x${video.height}` : null;
    return {
      ok: true,
      codecVideo: video?.codec_name ?? null,
      codecAudio: audio?.codec_name ?? null,
      resolution,
      error: null,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'ffprobe failed';
    return {
      ok: false,
      codecVideo: null,
      codecAudio: null,
      resolution: null,
      error: sanitizeLogMessage(msg).slice(0, 180),
    };
  }
}

async function readSampleBytes(
  response: Response,
  maxBytes: number,
  onFirstByte: () => void
): Promise<Uint8Array> {
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > 0) onFirstByte();
    return buf.subarray(0, maxBytes);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let sawFirst = false;

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        if (!sawFirst) {
          sawFirst = true;
          onFirstByte();
        }
        const remaining = maxBytes - total;
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        chunks.push(slice);
        total += slice.byteLength;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore stream cancel errors after sample capture.
    }
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Executes a single channel availability + media probe attempt.
 */
export async function probeChannelOnce(
  channel: ChannelRecord,
  attemptNumber: number,
  config: ScanConfig
): Promise<ProbeAttemptResult> {
  const startedAt = Date.now();
  const timestamp = new Date(startedAt).toISOString();

  const emptyProbe: MediaProbeInfo = {
    method: 'none',
    mediaDataReceived: false,
    bytesSampled: 0,
    contentType: null,
    codecVideo: null,
    codecAudio: null,
    resolution: null,
    segmentChecked: false,
  };

  let targetUrl: URL;
  try {
    targetUrl = validateExternalUrl(channel.url, config.allowLocalNetwork);
  } catch (err) {
    return {
      attempt: attemptNumber,
      timestamp,
      connected: false,
      httpStatus: null,
      connectLatencyMs: null,
      timeToFirstByteMs: null,
      totalDurationMs: Date.now() - startedAt,
      mediaReceived: false,
      accessible: false,
      errorCode: 'INVALID_URL',
      errorMessage: err instanceof Error ? err.message : 'Invalid stream URL',
      probe: emptyProbe,
    };
  }

  const connectController = new AbortController();
  let timedOutStage: 'connect' | 'stream' | null = null;
  const connectTimer = setTimeout(() => {
    timedOutStage = 'connect';
    connectController.abort(new Error('Connection timeout'));
  }, config.connectTimeoutMs);

  const onParentAbort = () => connectController.abort(new Error('Scan cancelled'));
  if (config.signal) {
    if (config.signal.aborted) {
      clearTimeout(connectTimer);
      return {
        attempt: attemptNumber,
        timestamp,
        connected: false,
        httpStatus: null,
        connectLatencyMs: null,
        timeToFirstByteMs: null,
        totalDurationMs: 0,
        mediaReceived: false,
        accessible: false,
        errorCode: 'CANCELLED',
        errorMessage: 'Scan cancelled',
        probe: emptyProbe,
      };
    }
    config.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  let httpStatus: number | null = null;
  let connectLatencyMs: number | null = null;
  let timeToFirstByteMs: number | null = null;

  try {
    let response = await fetch(targetUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'Hikaru-IPTV-Monitor/1.0',
        Accept: '*/*',
      },
      signal: connectController.signal,
    });

    // Follow up to 3 validated redirects safely.
    let currentUrl = targetUrl.toString();
    let redirects = 0;
    while (response.status >= 300 && response.status < 400 && redirects < 3) {
      const loc = response.headers.get('location');
      if (!loc) break;
      const nextUrl = validateExternalUrl(new URL(loc, currentUrl).toString(), config.allowLocalNetwork).toString();
      currentUrl = nextUrl;
      redirects++;
      response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': 'Hikaru-IPTV-Monitor/1.0', Accept: '*/*' },
        signal: connectController.signal,
      });
    }

    clearTimeout(connectTimer);
    connectLatencyMs = Date.now() - startedAt;
    httpStatus = response.status;

    if (!response.ok) {
      return {
        attempt: attemptNumber,
        timestamp,
        connected: true,
        httpStatus,
        connectLatencyMs,
        timeToFirstByteMs: null,
        totalDurationMs: Date.now() - startedAt,
        mediaReceived: false,
        accessible: false,
        errorCode: `HTTP_${httpStatus}`,
        errorMessage: `Stream returned HTTP ${httpStatus}`,
        probe: {
          ...emptyProbe,
          contentType: response.headers.get('content-type'),
        },
      };
    }

    // Apply stream read timeout now that connection succeeded.
    const streamTimer = setTimeout(() => {
      timedOutStage = 'stream';
      connectController.abort(new Error('Stream validation timeout'));
    }, config.streamTimeoutMs);

    try {
      const contentType = response.headers.get('content-type');
      const sample = await readSampleBytes(response, config.maxBytesPerProbe, () => {
        if (timeToFirstByteMs === null) {
          timeToFirstByteMs = Date.now() - startedAt;
        }
      });

      const detection = detectMediaSignature(sample, contentType);
      const probe: MediaProbeInfo = {
        method: detection.kind,
        mediaDataReceived: detection.isMedia,
        bytesSampled: sample.byteLength,
        contentType,
        codecVideo: null,
        codecAudio: null,
        resolution: null,
        segmentChecked: false,
      };

      // If it's an HLS playlist, validate that it references a reachable nested playlist/segment
      if (detection.kind === 'hls') {
        const text = new TextDecoder('utf-8').decode(sample);
        const firstUri = extractFirstHlsUri(text, currentUrl);
        if (!firstUri) {
          return {
            attempt: attemptNumber,
            timestamp,
            connected: true,
            httpStatus,
            connectLatencyMs,
            timeToFirstByteMs,
            totalDurationMs: Date.now() - startedAt,
            mediaReceived: false,
            accessible: false,
            errorCode: 'EMPTY_HLS',
            errorMessage: 'HLS playlist returned HTTP 200 but contains no media segments',
            probe: { ...probe, mediaDataReceived: false },
          };
        }

        const safeChild = validateExternalUrl(firstUri, config.allowLocalNetwork).toString();
        const segResp = await fetch(safeChild, {
          method: 'GET',
          headers: { 'User-Agent': 'Hikaru-IPTV-Monitor/1.0' },
          signal: connectController.signal,
        });
        if (!segResp.ok) {
          return {
            attempt: attemptNumber,
            timestamp,
            connected: true,
            httpStatus: segResp.status,
            connectLatencyMs,
            timeToFirstByteMs,
            totalDurationMs: Date.now() - startedAt,
            mediaReceived: false,
            accessible: false,
            errorCode: 'HLS_SEGMENT_FAIL',
            errorMessage: `HLS segment returned HTTP ${segResp.status}`,
            probe: { ...probe, mediaDataReceived: false, segmentChecked: true },
          };
        }

        const segSample = await readSampleBytes(segResp, Math.min(config.maxBytesPerProbe, 64 * 1024), () => {
          if (timeToFirstByteMs === null) {
            timeToFirstByteMs = Date.now() - startedAt;
          }
        });
        const segDetect = detectMediaSignature(segSample, segResp.headers.get('content-type'));
        probe.segmentChecked = true;
        probe.bytesSampled += segSample.byteLength;
        probe.mediaDataReceived = segDetect.isMedia;

        if (!segDetect.isMedia) {
          return {
            attempt: attemptNumber,
            timestamp,
            connected: true,
            httpStatus,
            connectLatencyMs,
            timeToFirstByteMs,
            totalDurationMs: Date.now() - startedAt,
            mediaReceived: false,
            accessible: false,
            errorCode: 'NO_MEDIA_DATA',
            errorMessage: 'HLS segment returned HTTP 200 without recognizable media data',
            probe,
          };
        }
      }

      // HTTP 200 alone without valid media data must NOT pass.
      if (!probe.mediaDataReceived) {
        return {
          attempt: attemptNumber,
          timestamp,
          connected: true,
          httpStatus,
          connectLatencyMs,
          timeToFirstByteMs,
          totalDurationMs: Date.now() - startedAt,
          mediaReceived: false,
          accessible: false,
          errorCode: 'NO_MEDIA_DATA',
          errorMessage: 'Endpoint returned HTTP 200 without valid media stream data',
          probe,
        };
      }

      // Optional deeper validation using ffprobe when enabled and installed.
      if (config.useFfprobe && (await isFfprobeAvailable())) {
        const ff = await probeWithFfprobe(currentUrl, Math.min(config.streamTimeoutMs, 6000), connectController.signal);
        if (ff.ok) {
          probe.method = 'ffprobe';
          probe.codecVideo = ff.codecVideo;
          probe.codecAudio = ff.codecAudio;
          probe.resolution = ff.resolution;
        }
      }

      return {
        attempt: attemptNumber,
        timestamp,
        connected: true,
        httpStatus,
        connectLatencyMs,
        timeToFirstByteMs: timeToFirstByteMs ?? connectLatencyMs,
        totalDurationMs: Date.now() - startedAt,
        mediaReceived: true,
        accessible: true,
        errorCode: null,
        errorMessage: null,
        probe,
      };
    } finally {
      clearTimeout(streamTimer);
    }
  } catch (err) {
    clearTimeout(connectTimer);
    const isAbort = config.signal?.aborted;
    if (isAbort) {
      return {
        attempt: attemptNumber,
        timestamp,
        connected: false,
        httpStatus,
        connectLatencyMs,
        timeToFirstByteMs,
        totalDurationMs: Date.now() - startedAt,
        mediaReceived: false,
        accessible: false,
        errorCode: 'CANCELLED',
        errorMessage: 'Scan cancelled',
        probe: emptyProbe,
      };
    }

    const rawMsg = err instanceof Error ? err.message : 'Network error';
    const safeMsg = sanitizeLogMessage(rawMsg.replaceAll(channel.url, redactUrl(channel.url).redacted));
    const errorCode =
      timedOutStage === 'connect'
        ? 'CONNECT_TIMEOUT'
        : timedOutStage === 'stream'
          ? 'STREAM_TIMEOUT'
          : 'NETWORK_ERROR';

    return {
      attempt: attemptNumber,
      timestamp,
      connected: timedOutStage === 'stream',
      httpStatus,
      connectLatencyMs,
      timeToFirstByteMs,
      totalDurationMs: Date.now() - startedAt,
      mediaReceived: false,
      accessible: false,
      errorCode,
      errorMessage: safeMsg,
      probe: emptyProbe,
    };
  } finally {
    clearTimeout(connectTimer);
    if (config.signal) {
      config.signal.removeEventListener('abort', onParentAbort);
    }
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        resolve();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Checks a channel with retry attempts and exponential backoff.
 * On first success after a failure, records both attempts so classification can
 * detect unstable/flaky streams accurately.
 */
export async function probeChannelWithRetries(
  channel: ChannelRecord,
  config: ScanConfig
): Promise<ProbeAttemptResult[]> {
  const attempts: ProbeAttemptResult[] = [];
  const totalAllowed = Math.max(1, 1 + config.retries);

  for (let attempt = 1; attempt <= totalAllowed; attempt++) {
    if (config.signal?.aborted) break;

    const result = await probeChannelOnce(channel, attempt, config);
    attempts.push(result);

    if (result.errorCode === 'CANCELLED') {
      break;
    }

    // Immediate exit on clean success during first attempt.
    if (result.accessible) {
      break;
    }

    // Don't waste retries on invalid URL or permanent 404/410 if not retrying?
    // Keep retrying on 5xx, timeouts, network errors, and transient 403/429.
    const isPermanent = result.errorCode === 'INVALID_URL' || result.httpStatus === 404 || result.httpStatus === 410;
    if (isPermanent || attempt === totalAllowed) {
      break;
    }

    const backoff = config.backoffBaseMs * Math.pow(2, attempt - 1);
    const jitter = Math.floor(Math.random() * Math.min(200, Math.max(10, config.backoffBaseMs / 2)));
    await sleepWithAbort(backoff + jitter, config.signal);
  }

  return attempts;
}

/**
 * Simple rate-limited concurrency pool to test channels without overwhelming
 * IPTV providers or CI runners.
 */
export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  rateLimitMs: number,
  worker: (item: T, index: number) => Promise<R>,
  options?: {
    signal?: AbortSignal;
    onProgress?: (completed: number, total: number, result: R) => void;
  }
): Promise<R[]> {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let completed = 0;
  let lastLaunchAt = 0;

  async function waitRateSlot() {
    if (rateLimitMs <= 0) return;
    const now = Date.now();
    const wait = lastLaunchAt + rateLimitMs - now;
    lastLaunchAt = Math.max(now, lastLaunchAt + rateLimitMs);
    if (wait > 0) {
      await sleepWithAbort(wait, options?.signal);
    }
  }

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      if (options?.signal?.aborted) return;
      const idx = nextIndex++;
      if (idx >= items.length) return;
      await waitRateSlot();
      if (options?.signal?.aborted) return;
      const res = await worker(items[idx], idx);
      results[idx] = res;
      completed++;
      options?.onProgress?.(completed, items.length, res);
    }
  });

  await Promise.all(runners);
  return results;
}
