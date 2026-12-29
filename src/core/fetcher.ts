import fs from 'node:fs/promises';
import { isValidM3UContent, parseM3U } from './m3u.ts';
import { sanitizeLogMessage, validateExternalUrl } from './security.ts';
import type { ParsedPlaylist } from './types.ts';

export interface FetchPlaylistOptions {
  url: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  allowLocalNetwork?: boolean;
  userAgent?: string;
  signal?: AbortSignal;
}

export interface FetchPlaylistResult {
  content: string;
  playlist: ParsedPlaylist;
  httpStatus: number;
  fetchedAt: string;
  byteLength: number;
}

/**
 * Fetches an M3U playlist from an HTTP/HTTPS URL with timeout, redirect caps,
 * size limits, SSRF checks, and credential-safe error reporting.
 * Never mutates the original source playlist.
 */
export async function fetchPlaylistFromUrl(options: FetchPlaylistOptions): Promise<FetchPlaylistResult> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const maxBytes = options.maxBytes ?? 25 * 1024 * 1024; // 25 MB safety limit
  const maxRedirects = options.maxRedirects ?? 5;
  const allowLocalNetwork = options.allowLocalNetwork ?? false;
  const userAgent = options.userAgent ?? 'Hikaru-IPTV-Monitor/1.0 (+https://github.com/hikaru-iptv)';

  let currentUrl = validateExternalUrl(options.url, allowLocalNetwork).toString();
  let redirects = 0;

  while (true) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Playlist fetch timed out.')), timeoutMs);
    const onExternalAbort = () => controller.abort(options.signal?.reason ?? new Error('Cancelled'));
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        throw new Error('Playlist fetch cancelled.');
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': userAgent,
          Accept: 'application/x-mpegURL, audio/x-mpegurl, application/vnd.apple.mpegurl, text/plain, */*',
        },
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`Redirect response (${response.status}) missing Location header.`);
        }
        if (redirects >= maxRedirects) {
          throw new Error(`Exceeded maximum redirects (${maxRedirects}) while fetching playlist.`);
        }
        const resolved = new URL(location, currentUrl).toString();
        currentUrl = validateExternalUrl(resolved, allowLocalNetwork).toString();
        redirects++;
        continue;
      }

      if (!response.ok) {
        throw new Error(`Playlist source returned HTTP ${response.status}.`);
      }

      const contentLength = Number.parseInt(response.headers.get('content-length') ?? '0', 10);
      if (contentLength > maxBytes) {
        throw new Error(`Playlist exceeds maximum allowed size (${maxBytes} bytes).`);
      }

      const content = await readBodyWithLimit(response, maxBytes);
      if (!isValidM3UContent(content)) {
        throw new Error('Fetched content is not a valid M3U playlist (missing #EXTM3U / #EXTINF markers).');
      }

      const playlist = parseM3U(content);
      if (playlist.channels.length === 0) {
        throw new Error('Parsed M3U playlist contains zero valid channel entries.');
      }

      return {
        content,
        playlist,
        httpStatus: response.status,
        fetchedAt: new Date().toISOString(),
        byteLength: Buffer.byteLength(content, 'utf8'),
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Unknown network error';
      throw new Error(`Failed to fetch playlist: ${sanitizeLogMessage(rawMsg)}`);
    } finally {
      clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }
}

async function readBodyWithLimit(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    return await response.text();
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          throw new Error(`Playlist stream exceeded maximum size (${maxBytes} bytes).`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

/**
 * Reads and parses a local M3U fixture file.
 */
export async function loadPlaylistFromFile(filePath: string): Promise<FetchPlaylistResult> {
  const content = await fs.readFile(filePath, 'utf8');
  if (!isValidM3UContent(content)) {
    throw new Error('Local playlist file is not a valid M3U playlist.');
  }
  const playlist = parseM3U(content);
  return {
    content,
    playlist,
    httpStatus: 200,
    fetchedAt: new Date().toISOString(),
    byteLength: Buffer.byteLength(content, 'utf8'),
  };
}
