import crypto from 'node:crypto';
import type {
  ChannelRecord,
  M3UHeader,
  ParsedAttribute,
  ParsedPlaylist,
} from './types.ts';
import { redactUrl } from './security.ts';

/**
 * Parses key="value" / key='value' / key=value attributes from an #EXTM3U or #EXTINF
 * header segment while preserving exact order, casing, quotes, and unknown attributes.
 */
export function parseAttributesLossless(segment: string): ParsedAttribute[] {
  const attrs: ParsedAttribute[] = [];
  const regex = /([A-Za-z0-9_.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,"']+))/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(segment)) !== null) {
    const [raw, key, dqVal, sqVal, unqVal] = match;
    if (dqVal !== undefined) {
      attrs.push({ key, value: dqVal, quote: '"', raw });
    } else if (sqVal !== undefined) {
      attrs.push({ key, value: sqVal, quote: "'", raw });
    } else {
      attrs.push({ key, value: unqVal ?? '', quote: '', raw });
    }
  }

  return attrs;
}

/**
 * Finds the comma separating #EXTINF attributes from the display name,
 * ignoring commas that appear inside single- or double-quoted attribute values.
 */
function findExtInfTitleComma(line: string): number {
  let activeQuote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (activeQuote) {
      if (ch === '\\' && i + 1 < line.length) {
        i++;
        continue;
      }
      if (ch === activeQuote) {
        activeQuote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      activeQuote = ch;
    } else if (ch === ',') {
      return i;
    }
  }
  return -1;
}

/**
 * Builds a deterministic channel ID that stays stable across scans and never
 * embeds sensitive tokenized query strings.
 */
export function buildChannelId(
  tvgId: string,
  name: string,
  publicUrl: string,
  sourceIndex: number
): string {
  const cleanTvgId = tvgId.trim();
  const base = cleanTvgId
    ? `${cleanTvgId}|${publicUrl}`
    : `${name.trim()}|${publicUrl}|${sourceIndex}`;
  const hash = crypto.createHash('sha256').update(base).digest('hex').slice(0, 10);
  if (cleanTvgId) {
    const slug = cleanTvgId
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    return slug ? `${slug}-${hash}` : `ch-${hash}`;
  }
  const nameSlug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  return nameSlug ? `${nameSlug}-${hash}` : `ch-${hash}`;
}

function getAttr(attrMap: Record<string, string>, keys: string[]): string {
  for (const key of keys) {
    const value = attrMap[key.toLowerCase()];
    if (value !== undefined && value.trim() !== '') {
      return value.trim();
    }
  }
  return '';
}

const regionDisplayNames =
  typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames(['en'], { type: 'region' })
    : null;

/**
 * Resolves an ISO-3166 alpha-2 code (e.g. "us", "bd", "uk") into { code, name }.
 */
export function resolveRegionCode(rawCode: string): { code: string; name: string } | null {
  const cleaned = rawCode.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cleaned)) return null;
  // Normalize common non-standard alias "UK" -> "GB" for ISO-3166 DisplayNames.
  const isoCode = cleaned === 'UK' ? 'GB' : cleaned;
  try {
    const display = regionDisplayNames?.of(isoCode);
    if (display && display.toUpperCase() !== isoCode && !/\bunknown\b/i.test(display)) {
      return { code: isoCode, name: display };
    }
  } catch {
    // Ignore unrecognized region codes.
  }
  return null;
}

/**
 * Extracts country code and English name from iptv-org-style tvg-id values
 * (e.g. "00sReplay.us@SD" -> { code: "US", name: "United States" }).
 */
export function extractCountryFromTvgId(tvgId: string): { code: string; name: string } | null {
  const trimmed = tvgId.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/\.([A-Za-z]{2})(?:@|$)/);
  if (!match?.[1]) return null;
  return resolveRegionCode(match[1]);
}

/**
 * Inserts or updates specific key="value" attributes inside an #EXTINF line
 * before the display-name comma while keeping every existing attribute, quote,
 * order, and channel name completely intact.
 */
export function injectExtInfAttributes(
  rawExtInf: string,
  additions: Record<string, string | null | undefined>,
  options?: { onlyIfMissingKeys?: Set<string> }
): string {
  const entries = Object.entries(additions).filter(
    (pair): pair is [string, string] => typeof pair[1] === 'string' && pair[1].trim() !== ''
  );
  if (entries.length === 0) return rawExtInf;

  const prefix = rawExtInf.startsWith('#EXTINF:') ? '#EXTINF:' : '';
  const body = prefix ? rawExtInf.slice(prefix.length) : rawExtInf;
  const commaIdx = findExtInfTitleComma(body);
  let metaPart = commaIdx >= 0 ? body.slice(0, commaIdx) : body;
  const titlePart = commaIdx >= 0 ? body.slice(commaIdx) : '';

  for (const [key, rawVal] of entries) {
    const safeVal = rawVal.replace(/[\r\n"]/g, ' ').trim();
    if (!safeVal) continue;
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const existingRegex = new RegExp(
      `(\\s+)${escapedKey}\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s,"']+)`,
      'i'
    );
    if (existingRegex.test(metaPart)) {
      if (options?.onlyIfMissingKeys?.has(key.toLowerCase())) {
        continue;
      }
      metaPart = metaPart.replace(existingRegex, `$1${key}="${safeVal}"`);
    } else {
      metaPart = `${metaPart} ${key}="${safeVal}"`;
    }
  }

  return `${prefix}${metaPart}${titlePart}`;
}

/**
 * Losslessly parses an M3U/M3U8 playlist string into structured records.
 * Preserves #EXTM3U header attributes, all #EXTINF attributes (including custom ones),
 * #EXTVLCOPT / #KODIPROP / #EXTGRP directive lines, original names, and stream URLs.
 */
export function parseM3U(content: string): ParsedPlaylist {
  const stripped = content.replace(/^\uFEFF/, '');
  const lines = stripped.split(/\r?\n/);

  let header: M3UHeader = {
    rawLine: '#EXTM3U',
    attributes: [],
    epgUrl: null,
  };
  let headerSeen = false;
  const leadingComments: string[] = [];
  const channels: ChannelRecord[] = [];
  const trailingLines: string[] = [];
  let malformedLines = 0;

  let pendingExtInf: {
    rawLine: string;
    duration: string;
    attributes: ParsedAttribute[];
    attrMap: Record<string, string>;
    name: string;
  } | null = null;
  let pendingDirectives: string[] = [];
  let pendingGroupFallback = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXTM3U')) {
      headerSeen = true;
      const attrs = parseAttributesLossless(line.slice('#EXTM3U'.length));
      const epgAttr = attrs.find(
        (a) =>
          a.key.toLowerCase() === 'url-tvg' ||
          a.key.toLowerCase() === 'x-tvg-url' ||
          a.key.toLowerCase() === 'epg-url'
      );
      header = {
        rawLine: line,
        attributes: attrs,
        epgUrl: epgAttr ? epgAttr.value : null,
      };
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      if (pendingExtInf) {
        // Previous #EXTINF had no stream URL before a new one began.
        malformedLines++;
      }
      const afterPrefix = line.slice('#EXTINF:'.length);
      const commaIdx = findExtInfTitleComma(afterPrefix);
      const metaPart = commaIdx >= 0 ? afterPrefix.slice(0, commaIdx) : afterPrefix;
      const name = commaIdx >= 0 ? afterPrefix.slice(commaIdx + 1) : '';

      const durationMatch = metaPart.match(/^\s*(-?\d+(?:\.\d+)?)/);
      const duration = durationMatch ? durationMatch[1] : '-1';
      const attrsSegment = durationMatch ? metaPart.slice(durationMatch[0].length) : metaPart;

      const attributes = parseAttributesLossless(attrsSegment);
      const attrMap: Record<string, string> = {};
      for (const attr of attributes) {
        attrMap[attr.key.toLowerCase()] = attr.value;
      }

      pendingExtInf = {
        rawLine: line,
        duration,
        attributes,
        attrMap,
        name: name.trim(),
      };
      pendingDirectives = [];
      pendingGroupFallback = '';
      continue;
    }

    if (line.startsWith('#')) {
      if (pendingExtInf) {
        pendingDirectives.push(line);
        if (line.startsWith('#EXTGRP:')) {
          pendingGroupFallback = line.slice('#EXTGRP:'.length).trim();
        }
      } else if (!headerSeen || channels.length === 0) {
        leadingComments.push(line);
      } else {
        trailingLines.push(line);
      }
      continue;
    }

    // Stream URL line
    if (pendingExtInf) {
      const { redacted, wasSensitive } = redactUrl(line);
      const attrMap = pendingExtInf.attrMap;
      const tvgId = getAttr(attrMap, ['tvg-id']);
      const tvgName = getAttr(attrMap, ['tvg-name']);
      const tvgLogo = getAttr(attrMap, ['tvg-logo']);
      const rawCountry = getAttr(attrMap, ['tvg-country', 'country']);
      const resolvedExplicit = rawCountry ? resolveRegionCode(rawCountry) : null;
      const resolvedFromTvgId = !rawCountry ? extractCountryFromTvgId(tvgId) : null;
      const country = rawCountry || resolvedFromTvgId?.name || 'Unknown';
      const countryCode = resolvedExplicit?.code || resolvedFromTvgId?.code || '';
      const language = getAttr(attrMap, ['tvg-language', 'language']);
      const category = getAttr(attrMap, ['group-title']) || pendingGroupFallback || 'Uncategorized';
      const sourceIndex = channels.length;
      const name = pendingExtInf.name || tvgName || `Channel ${sourceIndex + 1}`;

      channels.push({
        id: buildChannelId(tvgId, name, redacted, sourceIndex),
        sourceIndex,
        duration: pendingExtInf.duration,
        attributes: pendingExtInf.attributes,
        attrMap,
        rawExtInf: pendingExtInf.rawLine,
        extraDirectives: pendingDirectives,
        name,
        url: line,
        publicUrl: redacted,
        hasSensitiveUrl: wasSensitive,
        tvgId,
        tvgName,
        tvgLogo,
        country,
        countryCode,
        language: language || 'Unknown',
        category,
      });

      pendingExtInf = null;
      pendingDirectives = [];
      pendingGroupFallback = '';
    } else {
      malformedLines++;
    }
  }

  if (pendingExtInf) {
    malformedLines++;
  }

  return {
    header,
    leadingComments,
    channels,
    trailingLines,
    malformedLines,
  };
}

export interface SerializeOptions {
  /** Omit channels whose original URL contains credentials/auth tokens from public playlists */
  omitSensitiveUrls?: boolean;
  /** Redact sensitive URL parameters instead of omitting the channel */
  redactSensitiveUrls?: boolean;
  /** Include only this ordered subset of channels (e.g. healthy channels) */
  filterIds?: Set<string>;
  /** Sets player-visible playlist name via both #EXTM3U name="..." and #PLAYLIST:... */
  playlistTitle?: string;
  /** Optional per-channel #EXTINF attributes to inject/update (e.g. tvg-resolution, tvg-quality, tvg-country) */
  extraExtInfAttrs?: Map<string, Record<string, string | null | undefined>>;
  /** Attribute keys (lowercased) that should only be added when missing in the source #EXTINF */
  onlyIfMissingAttrKeys?: Set<string>;
}

/**
 * Injects or replaces name="..." on an #EXTM3U header line while preserving all
 * other attributes (url-tvg, x-tvg-url, custom tags) in their exact order.
 */
export function applyExtM3uTitle(rawHeaderLine: string, title: string): string {
  const safeTitle = title.replace(/[\r\n"]/g, ' ').trim();
  if (!safeTitle) return rawHeaderLine || '#EXTM3U';
  const base = (rawHeaderLine || '#EXTM3U').trim();
  if (!base.startsWith('#EXTM3U')) {
    return `#EXTM3U name="${safeTitle}"`;
  }
  const suffix = base.slice('#EXTM3U'.length);
  const nameAttrRegex = /\s+name\s*=\s*(?:"[^"]*"|'[^']*'|[^\s,"']+)/i;
  if (nameAttrRegex.test(suffix)) {
    return `#EXTM3U${suffix.replace(nameAttrRegex, ` name="${safeTitle}"`)}`;
  }
  return `#EXTM3U name="${safeTitle}"${suffix}`;
}

/**
 * Serializes a parsed playlist back into M3U format losslessly.
 * Preserves exact #EXTM3U header, #EXTINF raw lines (all custom attributes in original order),
 * #EXTVLCOPT / #KODIPROP directives, original channel names, and stream URLs.
 */
export function serializeM3U(playlist: ParsedPlaylist, options: SerializeOptions = {}): string {
  const output: string[] = [];
  const rawHeader = playlist.header.rawLine || '#EXTM3U';

  if (options.playlistTitle) {
    const cleanTitle = options.playlistTitle.replace(/[\r\n]+/g, ' ').trim();
    output.push(applyExtM3uTitle(rawHeader, cleanTitle));
    output.push(`#PLAYLIST:${cleanTitle}`);
  } else {
    output.push(rawHeader);
  }

  for (const comment of playlist.leadingComments) {
    if (options.playlistTitle && /^#PLAYLIST:/i.test(comment.trim())) {
      continue;
    }
    output.push(comment);
  }

  for (const channel of playlist.channels) {
    if (options.filterIds && !options.filterIds.has(channel.id)) {
      continue;
    }
    if (options.omitSensitiveUrls && channel.hasSensitiveUrl) {
      continue;
    }

    const extraAttrs = options.extraExtInfAttrs?.get(channel.id);
    output.push(
      extraAttrs
        ? injectExtInfAttributes(channel.rawExtInf, extraAttrs, {
            onlyIfMissingKeys: options.onlyIfMissingAttrKeys,
          })
        : channel.rawExtInf
    );
    for (const directive of channel.extraDirectives) {
      output.push(directive);
    }
    output.push(options.redactSensitiveUrls && channel.hasSensitiveUrl ? channel.publicUrl : channel.url);
  }

  for (const trailing of playlist.trailingLines) {
    output.push(trailing);
  }

  return output.join('\n') + '\n';
}

/**
 * Checks whether a playlist string looks like a valid M3U document.
 */
export function isValidM3UContent(content: string): boolean {
  const trimmed = content.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return false;
  return trimmed.startsWith('#EXTM3U') || trimmed.includes('#EXTINF:');
}
