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
    .replace(/^\uFEFF/, '')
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

  // MP4 / fMP4 / MOV box: "ftyp", "styp", or "moof" at offset 4
  if (chunk.byteLength >= 8) {
    const boxType = String.fromCharCode(chunk[4], chunk[5], chunk[6], chunk[7]);
    if (boxType === 'ftyp' || boxType === 'styp' || boxType === 'moof' || boxType === 'sidx') {
      return { isMedia: true, kind: 'container' };
    }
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

  // ID3 tag header (common in HLS AAC audio-only segments and shoutcast/icecast streams)
  if (chunk.byteLength >= 3 && chunk[0] === 0x49 && chunk[1] === 0x44 && chunk[2] === 0x33) {
    return { isMedia: true, kind: 'container' };
  }

  // ADTS AAC frame sync (0xFF 0xF1 or 0xFF 0xF9) or MP3 frame sync (0xFF 0xFB / 0xFA)
  if (
    chunk.byteLength >= 2 &&
    chunk[0] === 0xff &&
    (chunk[1] === 0xf1 || chunk[1] === 0xf9 || chunk[1] === 0xfb || chunk[1] === 0xfa)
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
 * Returns true if the HLS manifest is a master/multivariant playlist referencing variant streams.
 */
export function isHlsMasterPlaylist(manifestText: string): boolean {
  return /#EXT-X-STREAM-INF:/i.test(manifestText);
}

/**
 * Extracts the first playable media or nested variant URL from an HLS playlist body.
 */
export function extractFirstHlsUri(manifestText: string, baseUrl: string): string | null {
  const lines = manifestText.replace(/^\uFEFF/, '').split(/\r?\n/);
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

async function fetchWithSafeRedirects(
  initialUrl: string,
  allowLocalNetwork: boolean,
  signal: AbortSignal,
  maxRedirects = 3
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = validateExternalUrl(initialUrl, allowLocalNetwork).toString();
  let response = await fetch(currentUrl, {
    method: 'GET',
    redirect: 'manual',
    headers: { 'User-Agent': 'Hikaru-IPTV-Monitor/1.0', Accept: '*/*' },
    signal,
  });

  let redirects = 0;
  while (response.status >= 300 && response.status < 400 && redirects < maxRedirects) {
    const loc = response.headers.get('location');
    if (!loc) break;
    currentUrl = validateExternalUrl(new URL(loc, currentUrl).toString(), allowLocalNetwork).toString();
    redirects++;
    response = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': 'Hikaru-IPTV-Monitor/1.0', Accept: '*/*' },
      signal,
    });
  }

  return { response, finalUrl: currentUrl };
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
    const fetched = await fetchWithSafeRedirects(
      targetUrl.toString(),
      config.allowLocalNetwork,
      connectController.signal,
      3
    );
    const response = fetched.response;
    const currentUrl = fetched.finalUrl;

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

      // If it's an HLS playlist, validate recursively (master -> variant -> actual media segment).
      if (detection.kind === 'hls') {
        let manifestText = new TextDecoder('utf-8').decode(sample);
        let manifestUrl = currentUrl;
        let segmentVerified = false;
        let segErrorCode: string | null = null;
        let segErrorMsg: string | null = null;
        let segHttpStatus = httpStatus;

        for (let depth = 0; depth < 2; depth++) {
          const nextUri = extractFirstHlsUri(manifestText, manifestUrl);
          if (!nextUri) {
            segErrorCode = 'EMPTY_HLS';
            segErrorMsg =
              depth === 0
                ? 'HLS playlist returned HTTP 200 but contains no variants or media segments'
                : 'Nested HLS variant playlist contains no media segments';
            break;
          }

          const childFetch = await fetchWithSafeRedirects(
            nextUri,
            config.allowLocalNetwork,
            connectController.signal,
            2
          );
          const segResp = childFetch.response;
          probe.segmentChecked = true;
          if (!segResp.ok) {
            segHttpStatus = segResp.status;
            segErrorCode = depth === 0 && isHlsMasterPlaylist(manifestText) ? 'HLS_VARIANT_FAIL' : 'HLS_SEGMENT_FAIL';
            segErrorMsg = `${depth === 0 && isHlsMasterPlaylist(manifestText) ? 'HLS variant' : 'HLS segment'} returned HTTP ${segResp.status}`;
            break;
          }

          const segSample = await readSampleBytes(segResp, Math.min(config.maxBytesPerProbe, 64 * 1024), () => {
            if (timeToFirstByteMs === null) {
              timeToFirstByteMs = Date.now() - startedAt;
            }
          });
          probe.bytesSampled += segSample.byteLength;
          const segDetect = detectMediaSignature(segSample, segResp.headers.get('content-type'));

          if (segDetect.kind === 'hls' && depth === 0) {
            // Followed master -> variant playlist; recurse once to verify an actual media segment.
            manifestText = new TextDecoder('utf-8').decode(segSample);
            manifestUrl = childFetch.finalUrl;
            continue;
          }

          if (segDetect.isMedia && segDetect.kind !== 'hls') {
            segmentVerified = true;
            break;
          }

          segErrorCode = 'NO_MEDIA_DATA';
          segErrorMsg = 'HLS segment returned HTTP 200 without recognizable media data';
          break;
        }

        probe.mediaDataReceived = segmentVerified;
        if (!segmentVerified) {
          return {
            attempt: attemptNumber,
            timestamp,
            connected: true,
            httpStatus: segHttpStatus,
            connectLatencyMs,
            timeToFirstByteMs,
            totalDurationMs: Date.now() - startedAt,
            mediaReceived: false,
            accessible: false,
            errorCode: segErrorCode ?? 'NO_MEDIA_DATA',
            errorMessage: segErrorMsg ?? 'HLS stream could not verify a playable media segment',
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
      const ffprobeMode = config.ffprobeMode ?? (config.useFfprobe ? 'always' : 'off');
      const shouldRunFfprobe =
        config.useFfprobe &&
        ffprobeMode !== 'off' &&
        (ffprobeMode === 'always' || (ffprobeMode === 'fallback' && !probe.segmentChecked && probe.method === 'container'));

      if (shouldRunFfprobe && (await isFfprobeAvailable())) {
        const ff = await probeWithFfprobe(
          currentUrl,
          Math.min(config.streamTimeoutMs, 4000),
          connectController.signal
        );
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

    // Skip wasteful retries on deterministic permanent failures.
    const isPermanent =
      result.errorCode === 'INVALID_URL' ||
      result.errorCode === 'NO_MEDIA_DATA' ||
      result.errorCode === 'EMPTY_HLS' ||
      result.httpStatus === 400 ||
      result.httpStatus === 404 ||
      result.httpStatus === 410;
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
 * High-throughput rate-limited concurrency pool with optional per-host throttling
 * and graceful deadline cutoff so huge global playlists complete fast without
 * overwhelming any single broadcaster or losing progress on time limits.
 */
export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  rateLimitMs: number,
  worker: (item: T, index: number) => Promise<R>,
  options?: {
    signal?: AbortSignal;
    maxPerHost?: number;
    getKey?: (item: T) => string;
    deadlineAtMs?: number;
    onProgress?: (completed: number, total: number, result: R) => void;
  }
): Promise<R[]> {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const maxPerHost = Math.max(1, options?.maxPerHost ?? limit);
  const results = new Array<R>(items.length);
  const pending = items.map((_, i) => i);
  const activePerKey = new Map<string, number>();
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

  function claimNextIndex(): number | 'empty' | 'busy' {
    if (pending.length === 0) return 'empty';
    if (!options?.getKey || maxPerHost >= limit) {
      return pending.shift()!;
    }
    for (let i = 0; i < pending.length; i++) {
      const idx = pending[i];
      const key = options.getKey(items[idx]);
      if ((activePerKey.get(key) ?? 0) < maxPerHost) {
        pending.splice(i, 1);
        activePerKey.set(key, (activePerKey.get(key) ?? 0) + 1);
        return idx;
      }
    }
    return 'busy';
  }

  function releaseKey(idx: number) {
    if (!options?.getKey || maxPerHost >= limit) return;
    const key = options.getKey(items[idx]);
    const next = (activePerKey.get(key) ?? 1) - 1;
    if (next <= 0) activePerKey.delete(key);
    else activePerKey.set(key, next);
  }

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      if (options?.signal?.aborted) return;
      if (options?.deadlineAtMs && Date.now() >= options.deadlineAtMs) return;

      const next = claimNextIndex();
      if (next === 'empty') return;
      if (next === 'busy') {
        await sleepWithAbort(25, options?.signal);
        continue;
      }

      try {
        await waitRateSlot();
        if (options?.signal?.aborted) return;
        const res = await worker(items[next], next);
        results[next] = res;
        completed++;
        options?.onProgress?.(completed, items.length, res);
      } finally {
        releaseKey(next);
      }
    }
  });

  await Promise.all(runners);
  return results;
}
