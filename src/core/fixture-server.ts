import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ParsedPlaylist, RegionalTestResult } from './types.ts';
import { parseM3U } from './m3u.ts';

/**
 * Generates a synthetic valid MPEG-TS buffer (3 x 188-byte packets with 0x47 sync byte).
 */
export function buildValidMpegTsBuffer(packets = 6): Buffer {
  const buf = Buffer.alloc(packets * 188, 0xff);
  for (let i = 0; i < packets; i++) {
    buf[i * 188] = 0x47;
    buf[i * 188 + 1] = i === 0 ? 0x40 : 0x00;
    buf[i * 188 + 2] = 0x11;
    buf[i * 188 + 3] = 0x10 | (i & 0x0f);
  }
  return buf;
}

export interface FixtureStreamServer {
  baseUrl: string;
  playlist: ParsedPlaylist;
  m3uContent: string;
  regionalOverrides: Map<string, RegionalTestResult[]>;
  close: () => Promise<void>;
}

/**
 * Starts a temporary local HTTP server serving realistic test streams
 * (valid MPEG-TS, HLS playlist + segment, slow stream, unstable alternating stream,
 * fake HTTP-200 HTML page, 404 dead stream, 403 geo-blocked stream, timeout stream,
 * and tokenized URL) to verify the entire Hikaru-IPTV engine deterministically.
 */
export async function startFixtureStreamServer(options?: {
  slowDelayMs?: number;
  hangDelayMs?: number;
}): Promise<FixtureStreamServer> {
  const slowDelayMs = options?.slowDelayMs ?? 350;
  const hangDelayMs = options?.hangDelayMs ?? 4000;
  const tsPayload = buildValidMpegTsBuffer(8);
  const hitCounters = new Map<string, number>();

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const p = reqUrl.pathname;

    if (p.startsWith('/live/hls/') && p.endsWith('/index.m3u8')) {
      const delay = p.includes('slow') ? slowDelayMs : 15;
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg0.ts\n');
      }, delay);
      return;
    }

    if (p.startsWith('/live/hls/') && p.endsWith('/seg0.ts')) {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(tsPayload);
      return;
    }

    if (p.startsWith('/live/ts/')) {
      const count = (hitCounters.get(p) ?? 0) + 1;
      hitCounters.set(p, count);

      if (p.includes('unstable')) {
        if (count === 1) {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('Temporary upstream overload');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(tsPayload);
        return;
      }

      if (p.includes('slow')) {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'video/mp2t' });
          res.end(tsPayload);
        }, slowDelayMs);
        return;
      }

      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(tsPayload);
      return;
    }

    if (p === '/dead/html-200') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><html><body><h1>Stream Offline</h1></body></html>');
      return;
    }

    if (p === '/dead/empty-hls.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-VERSION:3\n');
      return;
    }

    if (p === '/dead/not-found') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Channel not found');
      return;
    }

    if (p === '/geo/restricted-asia') {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Geographic restriction');
      return;
    }

    if (p === '/geo/restricted-bd') {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Region blocked');
      return;
    }

    if (p === '/timeout/hang') {
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(504, { 'Content-Type': 'text/plain' });
          res.end('Gateway timeout');
        }
      }, hangDelayMs);
      req.on('close', () => clearTimeout(timer));
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const entries = [
    {
      ext: '#EXTINF:-1 tvg-id="NHKWorld.jp" tvg-name="NHK World Japan" tvg-logo="" tvg-country="JP" tvg-language="English" group-title="News" x-hikaru-source="public-fta" x-stream-tier="primary",NHK World Japan',
      directives: ['#EXTVLCOPT:http-user-agent=HikaruTestPlayer/1.0'],
      url: `${baseUrl}/live/hls/nhk/index.m3u8`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="BTV.bd" tvg-name="BTV National" tvg-logo="" tvg-country="BD" tvg-language="Bengali" group-title="General" x-hikaru-source="public-fta",BTV National',
      directives: [],
      url: `${baseUrl}/live/hls/btv/index.m3u8`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="DDNews.in" tvg-name="DD News" tvg-logo="" tvg-country="IN" tvg-language="Hindi" group-title="News" x-epg-shift="+05:30",DD News India',
      directives: [],
      url: `${baseUrl}/live/ts/ddnews`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="CNA.sg" tvg-name="CNA Asia" tvg-logo="" tvg-country="SG" tvg-language="English" group-title="News" x-quality="1080p",CNA Singapore',
      directives: [],
      url: `${baseUrl}/live/hls/cna/index.m3u8`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="France24.fr" tvg-name="France 24 English" tvg-logo="" tvg-country="FR" tvg-language="English" group-title="News",France 24 English',
      directives: ['#KODIPROP:inputstream.adaptive.manifest_type=hls'],
      url: `${baseUrl}/live/hls/france24/index.m3u8`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="DW.de" tvg-name="DW English" tvg-logo="" tvg-country="DE" tvg-language="English" group-title="Documentary",DW Documentary HD',
      directives: [],
      url: `${baseUrl}/live/ts/dw-hd`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="NASATV.us" tvg-name="NASA TV Public" tvg-logo="" tvg-country="US" tvg-language="English" group-title="Science" x-orbital="iss",NASA TV Public',
      directives: [],
      url: `${baseUrl}/live/hls/nasa/index.m3u8`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="SlowCinema.uk" tvg-name="Archive Cinema" tvg-logo="" tvg-country="GB" tvg-language="English" group-title="Movies",Archive Cinema Classic',
      directives: [],
      url: `${baseUrl}/live/ts/slow-cinema`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="RegionalMusic.in" tvg-name="Melody Asia" tvg-logo="" tvg-country="IN" tvg-language="Tamil" group-title="Music",Melody Asia HD',
      directives: [],
      url: `${baseUrl}/live/hls/slow-melody/index.m3u8`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="FlakySports.eu" tvg-name="Euro Sports Feed" tvg-logo="" tvg-country="ES" tvg-language="Spanish" group-title="Sports",Euro Sports Feed',
      directives: [],
      url: `${baseUrl}/live/ts/unstable-sports`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="TokenFeed.us" tvg-name="Auth Token Test" tvg-logo="" tvg-country="US" tvg-language="English" group-title="News",Auth Token Test',
      directives: [],
      url: `${baseUrl}/live/ts/token-test?token=super_secret_token_value&sig=abcdef123456`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="GeoAsia.sg" tvg-name="ASEAN Live TV" tvg-logo="" tvg-country="SG" tvg-language="English" group-title="Entertainment" x-geo-hint="apac",ASEAN Live TV',
      directives: [],
      url: `${baseUrl}/geo/restricted-asia`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="GeoBD.bd" tvg-name="Dhaka Sports One" tvg-logo="" tvg-country="BD" tvg-language="Bengali" group-title="Sports" x-geo-hint="bd-in",Dhaka Sports One',
      directives: [],
      url: `${baseUrl}/geo/restricted-bd`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="Fake200.us" tvg-name="Offline Landing Page" tvg-logo="" tvg-country="US" tvg-language="English" group-title="Entertainment",Offline Landing Page',
      directives: [],
      url: `${baseUrl}/dead/html-200`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="EmptyHls.jp" tvg-name="Empty Manifest Feed" tvg-logo="" tvg-country="JP" tvg-language="Japanese" group-title="Culture",Empty Manifest Feed',
      directives: [],
      url: `${baseUrl}/dead/empty-hls.m3u8`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="Dead404.de" tvg-name="Retired Test Card" tvg-logo="" tvg-country="DE" tvg-language="German" group-title="General",Retired Test Card',
      directives: [],
      url: `${baseUrl}/dead/not-found`,
    },
    {
      ext: '#EXTINF:-1 tvg-id="TimeoutFeed.eu" tvg-name="Unresponsive Relay" tvg-logo="" tvg-country="IT" tvg-language="Italian" group-title="Regional",Unresponsive Relay',
      directives: [],
      url: `${baseUrl}/timeout/hang`,
    },
  ];

  const lines = ['#EXTM3U url-tvg="https://epg.example.invalid/guide.xml" x-hikaru-fixture="local-verification"'];
  for (const e of entries) {
    lines.push(e.ext);
    for (const d of e.directives) lines.push(d);
    lines.push(e.url);
  }
  const m3uContent = lines.join('\n') + '\n';
  const playlist = parseM3U(m3uContent);

  const now = new Date().toISOString();
  const regionalOverrides = new Map<string, RegionalTestResult[]>();

  const geoAsia = playlist.channels.find((c) => c.tvgId === 'GeoAsia.sg');
  if (geoAsia) {
    regionalOverrides.set(geoAsia.id, [
      { region: 'bd', regionName: 'Bangladesh', status: 'AVAILABLE', httpStatus: 200, responseTimeMs: 142, mediaReceived: true, checkedAt: now, runnerId: 'fixture-bd', error: null },
      { region: 'in', regionName: 'India', status: 'AVAILABLE', httpStatus: 200, responseTimeMs: 118, mediaReceived: true, checkedAt: now, runnerId: 'fixture-in', error: null },
      { region: 'sg', regionName: 'Singapore', status: 'AVAILABLE', httpStatus: 200, responseTimeMs: 64, mediaReceived: true, checkedAt: now, runnerId: 'fixture-sg', error: null },
      { region: 'us', regionName: 'United States', status: 'UNAVAILABLE', httpStatus: 403, responseTimeMs: 210, mediaReceived: false, checkedAt: now, runnerId: 'fixture-us', error: 'HTTP 403 geo-restricted' },
      { region: 'eu', regionName: 'Europe', status: 'UNAVAILABLE', httpStatus: 403, responseTimeMs: 195, mediaReceived: false, checkedAt: now, runnerId: 'fixture-eu', error: 'HTTP 403 geo-restricted' },
    ]);
  }

  const geoBd = playlist.channels.find((c) => c.tvgId === 'GeoBD.bd');
  if (geoBd) {
    regionalOverrides.set(geoBd.id, [
      { region: 'bd', regionName: 'Bangladesh', status: 'AVAILABLE', httpStatus: 200, responseTimeMs: 52, mediaReceived: true, checkedAt: now, runnerId: 'fixture-bd', error: null },
      { region: 'in', regionName: 'India', status: 'SLOW', httpStatus: 200, responseTimeMs: 680, mediaReceived: true, checkedAt: now, runnerId: 'fixture-in', error: null },
      { region: 'sg', regionName: 'Singapore', status: 'UNAVAILABLE', httpStatus: 403, responseTimeMs: 160, mediaReceived: false, checkedAt: now, runnerId: 'fixture-sg', error: 'HTTP 403 geo-restricted' },
      { region: 'us', regionName: 'United States', status: 'UNAVAILABLE', httpStatus: 403, responseTimeMs: 290, mediaReceived: false, checkedAt: now, runnerId: 'fixture-us', error: 'HTTP 403 geo-restricted' },
      { region: 'eu', regionName: 'Europe', status: 'UNAVAILABLE', httpStatus: 403, responseTimeMs: 245, mediaReceived: false, checkedAt: now, runnerId: 'fixture-eu', error: 'HTTP 403 geo-restricted' },
    ]);
  }

  const timeoutFeed = playlist.channels.find((c) => c.tvgId === 'TimeoutFeed.eu');
  if (timeoutFeed) {
    regionalOverrides.set(timeoutFeed.id, [
      { region: 'bd', regionName: 'Bangladesh', status: 'INCONCLUSIVE', httpStatus: null, responseTimeMs: null, mediaReceived: false, checkedAt: now, runnerId: 'fixture-bd', error: 'Runner timeout' },
      { region: 'in', regionName: 'India', status: 'UNAVAILABLE', httpStatus: 504, responseTimeMs: 2500, mediaReceived: false, checkedAt: now, runnerId: 'fixture-in', error: 'Gateway timeout' },
      { region: 'sg', regionName: 'Singapore', status: 'INCONCLUSIVE', httpStatus: null, responseTimeMs: null, mediaReceived: false, checkedAt: now, runnerId: 'fixture-sg', error: 'Runner timeout' },
      { region: 'us', regionName: 'United States', status: 'INCONCLUSIVE', httpStatus: null, responseTimeMs: null, mediaReceived: false, checkedAt: now, runnerId: 'fixture-us', error: 'Runner timeout' },
      { region: 'eu', regionName: 'Europe', status: 'INCONCLUSIVE', httpStatus: null, responseTimeMs: null, mediaReceived: false, checkedAt: now, runnerId: 'fixture-eu', error: 'Runner timeout' },
    ]);
  }

  const dead404 = playlist.channels.find((c) => c.tvgId === 'Dead404.de');
  if (dead404) {
    regionalOverrides.set(dead404.id, [
      { region: 'bd', regionName: 'Bangladesh', status: 'UNAVAILABLE', httpStatus: 404, responseTimeMs: 180, mediaReceived: false, checkedAt: now, runnerId: 'fixture-bd', error: 'HTTP 404' },
      { region: 'in', regionName: 'India', status: 'UNAVAILABLE', httpStatus: 404, responseTimeMs: 145, mediaReceived: false, checkedAt: now, runnerId: 'fixture-in', error: 'HTTP 404' },
      { region: 'sg', regionName: 'Singapore', status: 'UNAVAILABLE', httpStatus: 404, responseTimeMs: 92, mediaReceived: false, checkedAt: now, runnerId: 'fixture-sg', error: 'HTTP 404' },
      { region: 'us', regionName: 'United States', status: 'UNAVAILABLE', httpStatus: 404, responseTimeMs: 120, mediaReceived: false, checkedAt: now, runnerId: 'fixture-us', error: 'HTTP 404' },
      { region: 'eu', regionName: 'Europe', status: 'UNAVAILABLE', httpStatus: 404, responseTimeMs: 74, mediaReceived: false, checkedAt: now, runnerId: 'fixture-eu', error: 'HTTP 404' },
    ]);
  }

  return {
    baseUrl,
    playlist,
    m3uContent,
    regionalOverrides,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
