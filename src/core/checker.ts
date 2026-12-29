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

const DEFAULT_PLAYER_USER_AGENT = 'VLC/3.0.20 LibVLC/3.0.20';

function stripHeaderControlChars(value: string): string {
  return value.replace(/[\r\n\0]+/g, '').trim();
}

/**
 * Extracts safe HTTP playback headers (User-Agent, Referer, Origin) from a channel's
 * #EXTVLCOPT directives so broadcaster-protected streams are tested accurately.
 */
export function extractChannelHeaders(channel: ChannelRecord): {
  userAgent: string;
  referer?: string;
  origin?: string;
} {
  let userAgent = DEFAULT_PLAYER_USER_AGENT;
  let referer: string | undefined;
  let origin: string | undefined;

  for (const rawLine of channel.extraDirectives) {
    const line = rawLine.trim();
    if (!line.toLowerCase().startsWith('#extvlcopt:')) continue;
    const body = line.slice('#extvlcopt:'.length);
    const eqIdx = body.indexOf('=');
    if (eqIdx === -1) continue;
    const key = body.slice(0, eqIdx).trim().toLowerCase();
    const val = stripHeaderControlChars(body.slice(eqIdx + 1));
    if (!val) continue;

    if (key === 'http-user-agent') {
      userAgent = val.slice(0, 256);
    } else if (key === 'http-referrer' || key === 'http-referer') {
      if (/^https?:\/\//i.test(val)) referer = val.slice(0, 512);
    } else if (key === 'http-origin') {
      if (/^https?:\/\//i.test(val)) origin = val.slice(0, 512);
    }
  }

  return { userAgent, referer, origin };
}

function buildRequestHeaders(playback: {
  userAgent: string;
  referer?: string;
  origin?: string;
}): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': playback.userAgent,
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
  };
  if (playback.referer) headers.Referer = playback.referer;
  if (playback.origin) headers.Origin = playback.origin;
  return headers;
}

function isLikelyBinaryPayload(chunk: Uint8Array): boolean {
  const sampleLen = Math.min(chunk.byteLength, 1024);
  if (sampleLen === 0) return false;
  let nonTextBytes = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = chunk[i];
    if (b === 0 || (b < 0x09) || (b > 0x0d && b < 0x20) || b > 0x7e) {
      nonTextBytes++;
    }
  }
  return nonTextBytes / sampleLen >= 0.08;
}

/**
 * Inspects a sample buffer to verify whether real media bytes arrived.
 * HTTP 200 alone with HTML, JSON, plain-text errors, or empty payload returns false.
 */
export function detectMediaSignature(
  chunk: Uint8Array,
  contentType: string | null
): { isMedia: boolean; kind: 'hls' | 'dash' | 'mpeg-ts' | 'container' | 'none' } {
  if (chunk.byteLength === 0) {
    return { isMedia: false, kind: 'none' };
  }

  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(chunk.subarray(0, Math.min(chunk.byteLength, 1024)))
    .replace(/^\uFEFF/, '')
    .trimStart();

  const lowerCt = (contentType ?? '').toLowerCase();
  const lowerHead = headText.toLowerCase();

  // Reject obvious HTML/JSON error pages disguised as HTTP 200.
  if (
    lowerHead.startsWith('<!doctype html') ||
    lowerHead.startsWith('<html') ||
    (lowerCt.includes('text/html') && !headText.startsWith('#EXTM3U'))
  ) {
    return { isMedia: false, kind: 'none' };
  }

  // HLS playlist detection
  if (headText.startsWith('#EXTM3U')) {
    return { isMedia: true, kind: 'hls' };
  }

  // MPEG-DASH manifest detection (must contain MPD root + period/adaptation structure)
  if (
    (lowerHead.startsWith('<?xml') || lowerHead.startsWith('<mpd')) &&
    /<mpd[\s>]/i.test(headText) &&
    (headText.includes('urn:mpeg:dash:schema:mpd') ||
      lowerCt.includes('dash+xml') ||
      /<period[\s>]/i.test(headText) ||
      /<adaptationset[\s>]/i.test(headText))
  ) {
    return { isMedia: true, kind: 'dash' };
  }

  // Reject generic XML/JSON error payloads after DASH check
  if (
    lowerHead.startsWith('<?xml') ||
    lowerHead.startsWith('{') ||
    lowerHead.startsWith('[') ||
    lowerCt.includes('application/json') ||
    lowerCt.includes('application/xml')
  ) {
    return { isMedia: false, kind: 'none' };
  }

  // MPEG-TS sync byte 0x47 recurring at 188-byte packet stride (require >= 2 packets, 3 if sample allows)
  if (chunk.byteLength >= 376) {
    const searchLimit = Math.min(188, chunk.byteLength - 188);
    for (let offset = 0; offset < searchLimit; offset++) {
      if (chunk[offset] === 0x47 && chunk[offset + 188] === 0x47) {
        if (offset + 376 < chunk.byteLength && chunk[offset + 376] !== 0x47) {
          continue;
        }
        return { isMedia: true, kind: 'mpeg-ts' };
      }
    }
  }

  // FLV magic bytes: "FLV"
  if (chunk.byteLength >= 9 && chunk[0] === 0x46 && chunk[1] === 0x4c && chunk[2] === 0x56) {
    return { isMedia: true, kind: 'container' };
  }

  // MP4 / fMP4 / MOV box: "ftyp", "styp", "moof", "sidx", or "mdat" at offset 4
  if (chunk.byteLength >= 8) {
    const boxType = String.fromCharCode(chunk[4], chunk[5], chunk[6], chunk[7]);
    if (
      boxType === 'ftyp' ||
      boxType === 'styp' ||
      boxType === 'moof' ||
      boxType === 'sidx' ||
      boxType === 'mdat'
    ) {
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
  if (chunk.byteLength >= 10 && chunk[0] === 0x49 && chunk[1] === 0x44 && chunk[2] === 0x33) {
    return { isMedia: true, kind: 'container' };
  }

  // ADTS AAC frame sync (0xFF 0xF1 or 0xFF 0xF9) or MP3 frame sync (0xFF 0xFB / 0xFA)
  if (
    chunk.byteLength >= 16 &&
    !lowerCt.startsWith('text/') &&
    chunk[0] === 0xff &&
    (chunk[1] === 0xf1 || chunk[1] === 0xf9 || chunk[1] === 0xfb || chunk[1] === 0xfa)
  ) {
    return { isMedia: true, kind: 'container' };
  }

  // Known binary video/audio MIME types require substantial genuine binary payload (rejects text error bodies)
  if (
    (lowerCt.startsWith('video/') ||
      lowerCt.startsWith('audio/') ||
      lowerCt.includes('mp2t') ||
      lowerCt.includes('application/octet-stream')) &&
    chunk.byteLength >= 512 &&
    isLikelyBinaryPayload(chunk)
  ) {
    return { isMedia: true, kind: 'container' };
  }

  return { isMedia: false, kind: 'none' };
}

/**
 * Converts a measured WIDTHxHEIGHT string (or audio-only codecs) into a crisp
 * standardized quality tier label (4K, 1440p, 1080p, 720p, 576p, 480p, 360p, 240p, Audio).
 */
export function formatVideoQuality(
  resolution: string | null | undefined,
  codecVideo?: string | null,
  codecAudio?: string | null
): string | null {
  if (resolution) {
    const match = resolution.trim().match(/^(\d{2,5})x(\d{2,5})$/i);
    if (match) {
      const width = Number.parseInt(match[1], 10);
      const height = Number.parseInt(match[2], 10);
      if (height >= 2000 || width >= 3800) return '4K';
      if (height >= 1400 || width >= 2500) return '1440p';
      if (height >= 1000 || width >= 1900) return '1080p';
      if (height >= 680 || width >= 1200) return '720p';
      if (height >= 540) return '576p';
      if (height >= 440) return '480p';
      if (height >= 320) return '360p';
      if (height >= 200) return '240p';
      if (height > 0) return `${height}p`;
    }
  }
  if (!codecVideo && codecAudio) return 'Audio';
  return null;
}

function parseCodecsHint(rawCodecs: string | null | undefined): {
  codecVideo: string | null;
  codecAudio: string | null;
} {
  if (!rawCodecs) return { codecVideo: null, codecAudio: null };
  let codecVideo: string | null = null;
  let codecAudio: string | null = null;
  for (const part of rawCodecs.split(',')) {
    const c = part.trim().toLowerCase();
    if (!codecVideo) {
      if (c.startsWith('avc1') || c.startsWith('h264')) codecVideo = 'h264';
      else if (c.startsWith('hev1') || c.startsWith('hvc1')) codecVideo = 'hevc';
      else if (c.startsWith('av01')) codecVideo = 'av1';
      else if (c.startsWith('vp9') || c.startsWith('vp09')) codecVideo = 'vp9';
      else if (c.startsWith('vp8')) codecVideo = 'vp8';
      else if (c.startsWith('mp2v') || c.startsWith('mpg')) codecVideo = 'mpeg2video';
    }
    if (!codecAudio) {
      if (c.startsWith('mp4a.40.2') || c.startsWith('mp4a.40.5') || c === 'aac') codecAudio = 'aac';
      else if (c.startsWith('ec-3')) codecAudio = 'eac3';
      else if (c.startsWith('ac-3')) codecAudio = 'ac3';
      else if (c.startsWith('opus')) codecAudio = 'opus';
      else if (c.startsWith('mp3') || c.startsWith('mp4a.69') || c.startsWith('mp4a.6b')) codecAudio = 'mp3';
    }
  }
  return { codecVideo, codecAudio };
}

/**
 * Extracts the highest real RESOLUTION=WxH and codec hints declared across all
 * #EXT-X-STREAM-INF entries in an HLS master playlist.
 */
export function parseHlsManifestQuality(manifestText: string): {
  resolution: string | null;
  videoQuality: string | null;
  codecVideo: string | null;
  codecAudio: string | null;
} {
  let bestArea = 0;
  let bestRes: string | null = null;
  let bestCodecsRaw: string | null = null;

  const streamInfLines = manifestText.match(/#EXT-X-STREAM-INF:[^\r\n]+/gi) ?? [];
  for (const line of streamInfLines) {
    const resMatch = line.match(/RESOLUTION\s*=\s*(\d{2,5})x(\d{2,5})/i);
    const codecsMatch = line.match(/CODECS\s*=\s*"([^"]+)"/i);
    if (resMatch) {
      const w = Number.parseInt(resMatch[1], 10);
      const h = Number.parseInt(resMatch[2], 10);
      const area = w * h;
      if (w > 0 && h > 0 && area >= bestArea) {
        bestArea = area;
        bestRes = `${w}x${h}`;
        if (codecsMatch?.[1]) bestCodecsRaw = codecsMatch[1];
      }
    } else if (!bestCodecsRaw && codecsMatch?.[1]) {
      bestCodecsRaw = codecsMatch[1];
    }
  }

  const codecs = parseCodecsHint(bestCodecsRaw);
  return {
    resolution: bestRes,
    videoQuality: formatVideoQuality(bestRes, codecs.codecVideo, codecs.codecAudio),
    codecVideo: codecs.codecVideo,
    codecAudio: codecs.codecAudio,
  };
}

/**
 * Extracts the highest real width/height and codec hints declared across
 * <Representation> elements in an MPEG-DASH MPD manifest.
 */
export function parseDashManifestQuality(manifestText: string): {
  resolution: string | null;
  videoQuality: string | null;
  codecVideo: string | null;
  codecAudio: string | null;
} {
  let bestArea = 0;
  let bestRes: string | null = null;
  let bestCodecVideo: string | null = null;
  let fallbackCodecVideo: string | null = null;
  let codecAudio: string | null = null;

  const repTags = manifestText.match(/<Representation\b[^>]*>/gi) ?? [];
  for (const tag of repTags) {
    const wMatch = tag.match(/\bwidth="(\d{2,5})"/i);
    const hMatch = tag.match(/\bheight="(\d{2,5})"/i);
    const cMatch = tag.match(/\bcodecs="([^"]+)"/i);
    const parsedCodecs = parseCodecsHint(cMatch?.[1]);
    if (!fallbackCodecVideo && parsedCodecs.codecVideo) fallbackCodecVideo = parsedCodecs.codecVideo;
    if (!codecAudio && parsedCodecs.codecAudio) codecAudio = parsedCodecs.codecAudio;
    if (wMatch && hMatch) {
      const w = Number.parseInt(wMatch[1], 10);
      const h = Number.parseInt(hMatch[1], 10);
      const area = w * h;
      if (w > 0 && h > 0 && area >= bestArea) {
        bestArea = area;
        bestRes = `${w}x${h}`;
        if (parsedCodecs.codecVideo) bestCodecVideo = parsedCodecs.codecVideo;
      }
    }
  }

  const codecVideo = bestCodecVideo ?? fallbackCodecVideo;

  return {
    resolution: bestRes,
    videoQuality: formatVideoQuality(bestRes, codecVideo, codecAudio),
    codecVideo,
    codecAudio,
  };
}

/**
 * Returns true if the HLS manifest is a master/multivariant playlist referencing variant streams.
 */
export function isHlsMasterPlaylist(manifestText: string): boolean {
  return /#EXT-X-STREAM-INF:/i.test(manifestText);
}

/**
 * Detects AES-128 encryption metadata in an HLS media playlist.
 */
export function parseHlsAes128KeyUri(manifestText: string, baseUrl: string): {
  isAes128: boolean;
  keyUri: string | null;
} {
  const match = manifestText.match(/#EXT-X-KEY:[^\r\n]*METHOD=AES-128[^\r\n]*/i);
  if (!match) {
    return { isAes128: false, keyUri: null };
  }
  const uriMatch = match[0].match(/URI="([^"]+)"/i) ?? match[0].match(/URI='([^']+)'/i);
  if (!uriMatch?.[1]) {
    return { isAes128: true, keyUri: null };
  }
  try {
    const resolved = new URL(uriMatch[1].trim(), baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return { isAes128: true, keyUri: null };
    }
    return { isAes128: true, keyUri: resolved.toString() };
  } catch {
    return { isAes128: true, keyUri: null };
  }
}

/**
 * Extracts valid HTTP(S) variant or segment URIs from an HLS playlist body.
 * Skips malformed bare directive lines (e.g., `EXT-X-VERSION:6` missing its `#`).
 */
export function extractHlsUris(
  manifestText: string,
  baseUrl: string,
  wasTruncated = false
): string[] {
  const cleaned = manifestText.replace(/^\uFEFF/, '');
  const rawLines = cleaned.split(/\r?\n/);
  if (wasTruncated && rawLines.length > 0 && !cleaned.endsWith('\n')) {
    // Drop the last potentially cut-off URI line when a manifest exceeded our byte cap.
    rawLines.pop();
  }

  const uris: string[] = [];
  for (const raw of rawLines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    // Skip bare HLS directive tags emitted by broken packagers (missing leading '#').
    if (/^EXT[-A-Z0-9]*:/i.test(line)) continue;
    try {
      const parsed = new URL(line, baseUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        uris.push(parsed.toString());
      }
    } catch {
      continue;
    }
  }
  return uris;
}

/**
 * Extracts the first playable media or nested variant URL from an HLS playlist body.
 */
export function extractFirstHlsUri(manifestText: string, baseUrl: string): string | null {
  return extractHlsUris(manifestText, baseUrl)[0] ?? null;
}

/**
 * Runs ffprobe safely via execFile (no shell interpolation) to verify codecs
 * and actual decodable stream properties.
 */
export async function probeWithFfprobe(
  streamUrl: string,
  timeoutMs: number,
  signal?: AbortSignal,
  playbackHeaders?: { userAgent: string; referer?: string; origin?: string }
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
    '-protocol_whitelist', 'http,https,tcp,tls,crypto',
    '-analyzeduration', String(Math.min(timeoutMs * 1000, 5_000_000)),
    '-probesize', '1048576',
  ];
  if (playbackHeaders?.userAgent) {
    args.push('-user_agent', stripHeaderControlChars(playbackHeaders.userAgent));
  }
  const extraHeaderLines: string[] = [];
  if (playbackHeaders?.referer) {
    extraHeaderLines.push(`Referer: ${stripHeaderControlChars(playbackHeaders.referer)}`);
  }
  if (playbackHeaders?.origin) {
    extraHeaderLines.push(`Origin: ${stripHeaderControlChars(playbackHeaders.origin)}`);
  }
  if (extraHeaderLines.length > 0) {
    args.push('-headers', extraHeaderLines.join('\r\n') + '\r\n');
  }
  args.push(streamUrl);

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

async function readTextManifestOrSample(
  response: Response,
  initialSampleBytes: number,
  maxManifestBytes: number,
  onFirstByte: () => void
): Promise<{ data: Uint8Array; truncated: boolean }> {
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > 0) onFirstByte();
    return {
      data: buf.byteLength > maxManifestBytes ? buf.subarray(0, maxManifestBytes) : buf,
      truncated: buf.byteLength > maxManifestBytes,
    };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let sawFirst = false;
  let limit = initialSampleBytes;
  let checkedKind = false;
  let truncated = false;

  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        if (!sawFirst) {
          sawFirst = true;
          onFirstByte();
        }
        if (!checkedKind && total + value.byteLength >= Math.min(256, initialSampleBytes)) {
          checkedKind = true;
          const previewLen = Math.min(256, total + value.byteLength);
          const previewBuf = new Uint8Array(previewLen);
          let copied = 0;
          for (const c of chunks) {
            if (copied >= previewLen) break;
            const take = Math.min(c.byteLength, previewLen - copied);
            previewBuf.set(c.subarray(0, take), copied);
            copied += take;
          }
          if (copied < previewLen) {
            previewBuf.set(value.subarray(0, previewLen - copied), copied);
          }
          const head = new TextDecoder('utf-8', { fatal: false })
            .decode(previewBuf)
            .replace(/^\uFEFF/, '')
            .trimStart();
          if (head.startsWith('#EXTM3U') || /^<\?xml/i.test(head) || /^<mpd[\s>]/i.test(head)) {
            limit = maxManifestBytes;
          }
        }
        const remaining = limit - total;
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        chunks.push(slice);
        total += slice.byteLength;
        if (value.byteLength > remaining) {
          truncated = true;
        }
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
  return { data: merged, truncated };
}

async function fetchWithSafeRedirects(
  initialUrl: string,
  allowLocalNetwork: boolean,
  signal: AbortSignal,
  requestHeaders: Record<string, string>,
  maxRedirects = 4
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = validateExternalUrl(initialUrl, allowLocalNetwork).toString();
  let response = await fetch(currentUrl, {
    method: 'GET',
    redirect: 'manual',
    headers: requestHeaders,
    signal,
  });

  let redirects = 0;
  while (response.status >= 300 && response.status < 400 && redirects < maxRedirects) {
    const loc = response.headers.get('location');
    if (!loc) break;
    await response.body?.cancel().catch(() => {});
    currentUrl = validateExternalUrl(new URL(loc, currentUrl).toString(), allowLocalNetwork).toString();
    redirects++;
    response = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: requestHeaders,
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
    videoQuality: null,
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
  const playbackHeaders = extractChannelHeaders(channel);
  const requestHeaders = buildRequestHeaders(playbackHeaders);

  try {
    const fetched = await fetchWithSafeRedirects(
      targetUrl.toString(),
      config.allowLocalNetwork,
      connectController.signal,
      requestHeaders,
      4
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
      const MAX_MANIFEST_BYTES = 512 * 1024;
      const initialRead = await readTextManifestOrSample(
        response,
        config.maxBytesPerProbe,
        MAX_MANIFEST_BYTES,
        () => {
          if (timeToFirstByteMs === null) {
            timeToFirstByteMs = Date.now() - startedAt;
          }
        }
      );
      const sample = initialRead.data;

      const detection = detectMediaSignature(sample, contentType);
      const probe: MediaProbeInfo = {
        method: detection.kind,
        mediaDataReceived: detection.isMedia,
        bytesSampled: sample.byteLength,
        contentType,
        codecVideo: null,
        codecAudio: null,
        resolution: null,
        videoQuality: null,
        segmentChecked: false,
      };

      // Extract real resolution/codecs directly from MPEG-DASH manifest when present (zero extra requests).
      if (detection.kind === 'dash') {
        const dashMeta = parseDashManifestQuality(new TextDecoder('utf-8', { fatal: false }).decode(sample));
        if (dashMeta.resolution) probe.resolution = dashMeta.resolution;
        if (dashMeta.videoQuality) probe.videoQuality = dashMeta.videoQuality;
        if (dashMeta.codecVideo) probe.codecVideo = dashMeta.codecVideo;
        if (dashMeta.codecAudio) probe.codecAudio = dashMeta.codecAudio;
      }

      // If it's an HLS playlist, validate recursively (up to 3 levels: master -> variant -> nested -> live-edge segment).
      if (detection.kind === 'hls') {
        let manifestText = new TextDecoder('utf-8').decode(sample);
        let manifestTruncated = initialRead.truncated;
        let manifestUrl = currentUrl;
        let segmentVerified = false;
        let segErrorCode: string | null = null;
        let segErrorMsg: string | null = null;
        let segHttpStatus = httpStatus;

        for (let depth = 0; depth < 3; depth++) {
          const isMaster = isHlsMasterPlaylist(manifestText);
          if (isMaster) {
            const hlsMeta = parseHlsManifestQuality(manifestText);
            if (hlsMeta.resolution && !probe.resolution) {
              probe.resolution = hlsMeta.resolution;
              probe.videoQuality = hlsMeta.videoQuality;
            }
            if (hlsMeta.codecVideo && !probe.codecVideo) probe.codecVideo = hlsMeta.codecVideo;
            if (hlsMeta.codecAudio && !probe.codecAudio) probe.codecAudio = hlsMeta.codecAudio;
          }
          const candidateUris = extractHlsUris(manifestText, manifestUrl, manifestTruncated);
          if (candidateUris.length === 0) {
            segErrorCode = 'EMPTY_HLS';
            segErrorMsg =
              depth === 0
                ? 'HLS playlist returned HTTP 200 but contains no variants or media segments'
                : 'Nested HLS variant playlist contains no media segments';
            break;
          }

          // For master playlists, try up to 2 variants in case the first is HEVC/offline.
          // For media playlists, test the live-edge (latest) segment first rather than a stale seg0.
          const targetsToTry = isMaster
            ? candidateUris.slice(0, 2)
            : [candidateUris[candidateUris.length - 1]];

          const aesInfo = isMaster ? { isAes128: false, keyUri: null } : parseHlsAes128KeyUri(manifestText, manifestUrl);
          let descendedToVariant = false;

          for (let ti = 0; ti < targetsToTry.length; ti++) {
            const nextUri = targetsToTry[ti];
            let childFetch: { response: Response; finalUrl: string };
            try {
              childFetch = await fetchWithSafeRedirects(
                nextUri,
                config.allowLocalNetwork,
                connectController.signal,
                requestHeaders,
                3
              );
            } catch (childErr) {
              if (ti + 1 < targetsToTry.length) continue;
              throw childErr;
            }

            const segResp = childFetch.response;
            probe.segmentChecked = true;
            if (!segResp.ok) {
              await segResp.body?.cancel().catch(() => {});
              segHttpStatus = segResp.status;
              segErrorCode = isMaster ? 'HLS_VARIANT_FAIL' : 'HLS_SEGMENT_FAIL';
              segErrorMsg = `${isMaster ? 'HLS variant' : 'HLS segment'} returned HTTP ${segResp.status}`;
              if (ti + 1 < targetsToTry.length) continue;
              break;
            }

            const childRead = await readTextManifestOrSample(
              segResp,
              Math.min(config.maxBytesPerProbe, 64 * 1024),
              MAX_MANIFEST_BYTES,
              () => {
                if (timeToFirstByteMs === null) {
                  timeToFirstByteMs = Date.now() - startedAt;
                }
              }
            );
            const segSample = childRead.data;
            const segCt = segResp.headers.get('content-type');
            probe.bytesSampled += segSample.byteLength;
            const segDetect = detectMediaSignature(segSample, segCt);

            if (segDetect.kind === 'hls' && depth < 2) {
              // Followed master -> variant (or nested playlist); recurse to verify an actual media segment.
              manifestText = new TextDecoder('utf-8').decode(segSample);
              manifestTruncated = childRead.truncated;
              manifestUrl = childFetch.finalUrl;
              descendedToVariant = true;
              break;
            }

            // Always verify AES-128 key reachability & size first when manifest declares encryption,
            // so encrypted streams with expired/404 keys never falsely pass via video/mp2t fallback.
            if (aesInfo.isAes128) {
              const lowerSegCt = (segCt ?? '').toLowerCase();
              const isNonTextSeg =
                !lowerSegCt.includes('text/html') &&
                !lowerSegCt.includes('application/json') &&
                !lowerSegCt.includes('application/xml');
              if (!isNonTextSeg || segSample.byteLength < 512 || !isLikelyBinaryPayload(segSample)) {
                segErrorCode = 'NO_MEDIA_DATA';
                segErrorMsg = 'Encrypted HLS segment returned HTTP 200 without valid binary payload';
              } else if (aesInfo.keyUri) {
                try {
                  const keyFetch = await fetchWithSafeRedirects(
                    aesInfo.keyUri,
                    config.allowLocalNetwork,
                    connectController.signal,
                    requestHeaders,
                    2
                  );
                  if (keyFetch.response.ok) {
                    const keyBuf = await readSampleBytes(keyFetch.response, 128, () => {});
                    if (keyBuf.byteLength === 16) {
                      segmentVerified = true;
                      break;
                    }
                    segErrorCode = 'HLS_KEY_INVALID';
                    segErrorMsg = `HLS AES-128 key returned unexpected size (${keyBuf.byteLength} bytes)`;
                  } else {
                    await keyFetch.response.body?.cancel().catch(() => {});
                    segHttpStatus = keyFetch.response.status;
                    segErrorCode = 'HLS_KEY_FAIL';
                    segErrorMsg = `HLS AES-128 key returned HTTP ${keyFetch.response.status}`;
                  }
                } catch {
                  segErrorCode = 'HLS_KEY_FAIL';
                  segErrorMsg = 'HLS AES-128 key endpoint could not be reached';
                }
              } else {
                segErrorCode = 'HLS_KEY_INVALID';
                segErrorMsg = 'HLS AES-128 manifest is missing a valid HTTP(S) key URI';
              }
            } else if (segDetect.isMedia && segDetect.kind !== 'hls') {
              segmentVerified = true;
              break;
            } else {
              segErrorCode = 'NO_MEDIA_DATA';
              segErrorMsg = 'HLS segment returned HTTP 200 without recognizable media data';
            }
          }

          if (segmentVerified || !descendedToVariant) {
            break;
          }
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

      const ffprobeMode = config.ffprobeMode ?? (config.useFfprobe ? 'always' : 'off');
      const headPreview = new TextDecoder('utf-8', { fatal: false })
        .decode(sample.subarray(0, Math.min(sample.byteLength, 256)))
        .trimStart()
        .toLowerCase();
      const isObviousHtml =
        headPreview.startsWith('<!doctype html') ||
        headPreview.startsWith('<html') ||
        (contentType ?? '').toLowerCase().includes('text/html');

      // Before rejecting a non-HTML HTTP 200 stream without a recognized signature, run ffprobe fallback if available.
      if (
        !probe.mediaDataReceived &&
        !isObviousHtml &&
        sample.byteLength >= 188 &&
        config.useFfprobe &&
        ffprobeMode !== 'off' &&
        (await isFfprobeAvailable())
      ) {
        const ff = await probeWithFfprobe(
          currentUrl,
          Math.min(config.streamTimeoutMs, 4500),
          connectController.signal,
          playbackHeaders
        );
        if (ff.ok) {
          probe.mediaDataReceived = true;
          probe.method = 'ffprobe';
          probe.codecVideo = ff.codecVideo;
          probe.codecAudio = ff.codecAudio;
          probe.resolution = ff.resolution;
          probe.videoQuality = formatVideoQuality(ff.resolution, ff.codecVideo, ff.codecAudio);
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

      // Measure real resolution/codecs via ffprobe whenever missing from manifest (single-bitrate HLS,
      // direct MPEG-TS, FLV/MP4) or when ffprobeMode === 'always'.
      const shouldRunFfprobe =
        probe.method !== 'ffprobe' &&
        config.useFfprobe &&
        ffprobeMode !== 'off' &&
        (ffprobeMode === 'always' ||
          (ffprobeMode === 'fallback' && !probe.resolution));

      if (shouldRunFfprobe && (await isFfprobeAvailable())) {
        const ff = await probeWithFfprobe(
          currentUrl,
          Math.min(config.streamTimeoutMs, 3500),
          connectController.signal,
          playbackHeaders
        );
        if (ff.ok) {
          probe.codecVideo = ff.codecVideo ?? probe.codecVideo;
          probe.codecAudio = ff.codecAudio ?? probe.codecAudio;
          if (ff.resolution) {
            probe.resolution = ff.resolution;
            probe.method = 'ffprobe';
          }
          probe.videoQuality = formatVideoQuality(probe.resolution, probe.codecVideo, probe.codecAudio);
        }
      }

      if (!probe.videoQuality) {
        probe.videoQuality = formatVideoQuality(probe.resolution, probe.codecVideo, probe.codecAudio);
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
