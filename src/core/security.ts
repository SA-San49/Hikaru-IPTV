import net from 'node:net';

const SENSITIVE_PARAM_PATTERN =
  /^(token|access_token|auth|auth_token|sig|signature|key|api_key|apikey|password|pass|pwd|secret|session|sid|jwt|expires|exp|hmac|md5|wmsauthsign|e|h)$/i;

/**
 * Redacts credentials and sensitive query parameters from URLs before logging
 * or publishing to public reports/playlists.
 */
export function redactUrl(rawUrl: string): { redacted: string; wasSensitive: boolean } {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { redacted: '', wasSensitive: false };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { redacted: rawUrl.trim(), wasSensitive: false };
  }

  let wasSensitive = false;

  if (parsed.username || parsed.password) {
    parsed.username = '***';
    parsed.password = '***';
    wasSensitive = true;
  }

  const nextParams = new URLSearchParams();
  for (const [key, value] of parsed.searchParams.entries()) {
    if (SENSITIVE_PARAM_PATTERN.test(key)) {
      nextParams.set(key, 'REDACTED');
      wasSensitive = true;
    } else if (value.length >= 36 && /^[A-Za-z0-9\-_=.]+$/.test(value)) {
      // Heuristic for long opaque bearer-like tokens in query params.
      nextParams.set(key, 'REDACTED');
      wasSensitive = true;
    } else {
      nextParams.set(key, value);
    }
  }

  parsed.search = nextParams.toString();
  return {
    redacted: parsed.toString(),
    wasSensitive,
  };
}

/**
 * Checks whether an IPv4/IPv6 string points to loopback, private, link-local,
 * or metadata address space. Used to guard outbound server fetches.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIp(mapped);
    }
  }

  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map((p) => Number.parseInt(p, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast/reserved
    return false;
  }

  if (net.isIPv6(normalized)) {
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA
    if (normalized.startsWith('fe80') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
      return true; // link-local
    }
    if (normalized.startsWith('ff')) return true; // multicast
    return false;
  }

  return false;
}

/**
 * Validates that a URL uses http: or https: and (unless allowLocalNetwork is
 * explicitly true for local unit tests) does not target loopback or private networks.
 */
export function validateExternalUrl(rawUrl: string, allowLocalNetwork = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Only http and https are allowed.`);
  }

  if (!allowLocalNetwork) {
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname === 'metadata.google.internal' ||
      hostname === 'metadata'
    ) {
      throw new Error('Target hostname is restricted for security.');
    }
    if (net.isIP(hostname) && isPrivateOrReservedIp(hostname)) {
      throw new Error('Target IP address is in a private or reserved range.');
    }
  }

  return parsed;
}

/**
 * Strips any occurrence of a known URL or token string from error messages
 * before writing to logs or public reports.
 */
export function sanitizeLogMessage(message: string): string {
  return message.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => redactUrl(match).redacted);
}

/**
 * Validates safe image/link URLs for rendering inside HTML/React attributes.
 */
export function isSafeHttpUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
