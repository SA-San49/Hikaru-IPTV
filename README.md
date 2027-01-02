# Hikaru-IPTV

[![Scheduled IPTV Health Scan](https://github.com/SA-San49/Hikaru-IPTV/actions/workflows/scan.yml/badge.svg)](https://github.com/SA-San49/Hikaru-IPTV/actions/workflows/scan.yml)
[![Deploy GitHub Pages Dashboard](https://github.com/SA-San49/Hikaru-IPTV/actions/workflows/pages.yml/badge.svg)](https://github.com/SA-San49/Hikaru-IPTV/actions/workflows/pages.yml)
[![CI Test & Build](https://github.com/SA-San49/Hikaru-IPTV/actions/workflows/ci.yml/badge.svg)](https://github.com/SA-San49/Hikaru-IPTV/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Schedule](https://img.shields.io/badge/Schedule-Every%206h%20UTC-0ea5e9.svg)](.github/workflows/scan.yml)

**Hikaru-IPTV** is a standalone, automated global IPTV playlist health monitoring system. Every 6 hours it fetches the configured IPTV M3U source, validates all **11,000+ channels** across **6 parallel zero-gap shards**, verifies real playable media payloads (HLS/AES-128, MPEG-DASH, MPEG-TS, FLV/MP4/WebM/Ogg, and `ffprobe` fallback), preserves **100% of channel metadata losslessly**, publishes 4 cleanly named M3U playlists plus JSON/CSV reports, updates this `README.md` automatically, and deploys a live web dashboard to GitHub Pages.

> **Live Dashboard:** [https://sa-san49.github.io/Hikaru-IPTV/](https://sa-san49.github.io/Hikaru-IPTV/)

<!-- HIKARU-STATUS:START -->

## Playlists

Click the copy icon on the right side of any box to copy the playlist link instantly. Each playlist embeds its display name (`#EXTM3U name="..."` and `#PLAYLIST:...`) so it appears cleanly in TiviMate, Televizo, OTT Navigator, VLC, Kodi, and Android IPTV players.

### Hikaru-IPTV(Working) — `6,839` channels
Verified playable streams (**WORKING + SLOW**). Tokenized URLs are omitted for safety.
```text
https://raw.githubusercontent.com/SA-San49/Hikaru-IPTV/main/generated/Hikaru-IPTV(Working).m3u
```

### Hikaru-IPTV(All) — `11,098` channels
Complete source playlist in original order with all metadata preserved. Sensitive query tokens are redacted.
```text
https://raw.githubusercontent.com/SA-San49/Hikaru-IPTV/main/generated/Hikaru-IPTV(All).m3u
```

### Hikaru-IPTV(Inconsistent) — `2,109` channels
Streams needing retry or regional verification (**INCONCLUSIVE + UNSTABLE** — e.g. timeouts, HTTP 403/geo-blocks, or flaky responses).
```text
https://raw.githubusercontent.com/SA-San49/Hikaru-IPTV/main/generated/Hikaru-IPTV(Inconsistent).m3u
```

### Hikaru-IPTV(Unavailable) — `2,083` channels
Streams that failed media validation (**UNAVAILABLE** — HTTP 404/410, dead segments, or HTML error pages).
```text
https://raw.githubusercontent.com/SA-San49/Hikaru-IPTV/main/generated/Hikaru-IPTV(Unavailable).m3u
```

> **Legacy aliases:** `playlist.m3u` (Working) and `full-playlist.m3u` (All) remain updated alongside the 4 named playlists above.

## Latest Health Scan Status

| Metric | Value |
| :--- | :--- |
| **Last Updated** | `2027-01-02T04:15:57.141Z` |
| **Source** | iptv-org.github.io (`remote`) |
| **Content Hash** | `d46ab14311c6b864` |
| **Scan Duration** | 1317.42s |
| **Deep Probe (ffprobe)** | Enabled (fallback + codec verify) |
| **Regional Verification** | Primary runner (403/timeouts classified as Inconclusive) |

| Classification | Channels | Share | Included In |
| :--- | ---: | ---: | :--- |
| **Total Channels** | 11,098 | 100.0% | `Hikaru-IPTV(All)` |
| WORKING | 4,646 | 41.9% | `Hikaru-IPTV(Working)` |
| SLOW | 2,230 | 20.1% | `Hikaru-IPTV(Working)` |
| UNSTABLE | 632 | 5.7% | `Hikaru-IPTV(Inconsistent)` |
| INCONCLUSIVE | 1,499 | 13.5% | `Hikaru-IPTV(Inconsistent)` |
| REGION_RESTRICTED | 0 | 0.0% | `Hikaru-IPTV(All)` |
| UNAVAILABLE | 2,091 | 18.8% | `Hikaru-IPTV(Unavailable)` |
| Verified Quality / Resolution | 6,907 | 62.2% | `tvg-resolution`, `tvg-quality` |
| Country Metadata | 11,098 | 100.0% | `tvg-country` (preserved) |
| Redacted Token URLs | 67 | 0.6% | Redacted / omitted from public lists |
| Avg / Median Latency | 2968 ms / 2463 ms | — | — |

### Reports & Dashboard

- [Web Monitoring Dashboard](https://sa-san49.github.io/Hikaru-IPTV/) — Interactive channel browser, filters & copyable URLs
- [health.json](https://raw.githubusercontent.com/SA-San49/Hikaru-IPTV/main/generated/health.json) — Structured JSON report with probe details & codecs
- [report.csv](https://raw.githubusercontent.com/SA-San49/Hikaru-IPTV/main/generated/report.csv) — RFC-4180 CSV spreadsheet export

<!-- HIKARU-STATUS:END -->

## Why Hikaru-IPTV?

| Capability | Description |
| :--- | :--- |
| **Player-Ready Playlist Names** | Every M3U file sets `#EXTM3U name="..."`, `#PLAYLIST:...`, and a descriptive filename so apps display **`Hikaru-IPTV(Working)`**, **`Hikaru-IPTV(All)`**, **`Hikaru-IPTV(Inconsistent)`**, and **`Hikaru-IPTV(Unavailable)`** instead of raw URLs. |
| **Accurate Multi-Layer Probing** | Never trusts HTTP `200 OK` alone. Reads `#EXTVLCOPT` `User-Agent`/`Referer`/`Origin` headers, follows nested HLS playlists up to 3 levels to verify the **live-edge** segment, validates **AES-128** encrypted streams & keys, supports **MPEG-DASH (`.mpd`)**, skips malformed bare `EXT-X-` directives, requires multi-packet MPEG-TS `0x47` sync bytes, rejects HTML/JSON/text error pages, and falls back to `ffprobe` for uncommon codecs. |
| **Zero-Gap 6-Shard Parallelism** | Partitions the entire playlist deterministically across 6 parallel GitHub Actions runners (`60 min` max runtime, `32` workers/shard, `3` max per host) every 6 hours starting at `00:00 UTC`. Every shard merges chronologically into the latest published reports without dropping unaffected channels. |
| **Lossless Metadata Preservation** | Preserves `tvg-id`, `tvg-name`, `tvg-logo`, `tvg-country`, `tvg-language`, `group-title`, EPG URLs, custom `#EXTINF` attributes in exact source order, and `#EXTVLCOPT` / `#KODIPROP` / `#EXTGRP` directives. |
| **Security & Privacy First** | Blocks private/loopback/link-local SSRF targets across redirects, redacts auth tokens and credentials from public logs and outputs, omits tokenized URLs from public playlists, and invokes `ffprobe` via safe `execFile` argument arrays. |
| **Authorized Multi-Region Design** | Extensible verification across `BD`, `IN`, `SG`, `US`, and `EU` using legitimate regional runners — never spoofs IP headers. Marks unverified 403/timeout channels honestly as `INCONCLUSIVE`. |

## Classification Guide

| Status | Meaning | Playlist |
| :--- | :--- | :--- |
| `WORKING` | Verified playable media payload within latency threshold | `Hikaru-IPTV(Working)` |
| `SLOW` | Verified playable media payload above latency threshold (`> 3,500 ms`) | `Hikaru-IPTV(Working)` |
| `UNSTABLE` | Flaky on retry or frequent failures in rolling history | `Hikaru-IPTV(Inconsistent)` |
| `INCONCLUSIVE` | Timeout, HTTP `403`/`451`, or blocked pending regional verification | `Hikaru-IPTV(Inconsistent)` |
| `REGION_RESTRICTED` | Failed primary check but confirmed reachable from another region | `Hikaru-IPTV(All)` |
| `UNAVAILABLE` | Confirmed dead (HTTP `404`/`410`, empty/0-byte segment, HTML error page, invalid URL) | `Hikaru-IPTV(Unavailable)` |

## How Automated Scanning Works

```text
00:00 / 06:00 / 12:00 / 18:00 UTC (GitHub Actions Cron)
  └── plan: schedules shards [0, 1, 2, 3, 4, 5]
       ├── scan_shard 0..5 (parallel, 60m timeout, 32 workers/shard, max 3/host, ffprobe fallback)
       └── merge_and_publish
            ├── merges freshest result per channel (never loses unaffected shards)
            ├── writes Hikaru-IPTV(Working|All|Inconsistent|Unavailable).m3u + legacy aliases
            ├── updates generated/health.json, generated/report.csv, data/history.json & README.md
            └── commits atomically & triggers GitHub Pages deploy
```

## Quick Start (Local Development)

```bash
# Install dependencies
npm install --legacy-peer-deps

# Run the automated unit & integration test suite
npm test

# Typecheck & build the dashboard
npm run lint
npm run build

# Run a single-host scan or shard manually
npm run scan -- --out-dir generated --mirror-public --update-readme
npx tsx scripts/cli.ts --shard-index 0 --shard-total 6 --shard-out shards/shard-0.json
```

## Configuration & Setup

1. Create a standalone repository named `Hikaru-IPTV` and push this codebase to `main`.
2. In **Settings → Actions → General**, set **Workflow permissions** to **Read and write permissions**.
3. In **Settings → Pages**, set **Source** to **GitHub Actions**.
4. Optional repository variables/secrets under **Settings → Secrets and variables → Actions** (full guide in [docs/CONFIGURATION.md](docs/CONFIGURATION.md)):
   - `IPTV_SOURCE_URL` — Source playlist URL (defaults to `https://iptv-org.github.io/iptv/index.m3u`).
   - `HIKARU_CONCURRENCY`, `HIKARU_MAX_PER_HOST`, `HIKARU_CONNECT_TIMEOUT_MS`, `HIKARU_STREAM_TIMEOUT_MS`, `HIKARU_SLOW_THRESHOLD_MS`, `HIKARU_FFPROBE_MODE`.
   - `HIKARU_REGIONAL_ENDPOINTS_JSON` / `HIKARU_REGIONAL_AUTH_TOKEN` — Optional authorized regional probe runners.
5. Automated PR code review is pre-configured for **CodeRabbit** (`.coderabbit.yaml`) and **Sourcery AI** (`.sourcery.yaml`).

## Repository Layout

```text
Hikaru-IPTV/
├── .github/workflows/
│   ├── scan.yml               # 6-shard parallel scheduled scan, merge & auto-commit
│   ├── pages.yml              # GitHub Pages dashboard build & deploy
│   ├── regional-verify.yml    # Extensible multi-region matrix workflow
│   └── ci.yml                 # PR/push typecheck, tests & build
├── .coderabbit.yaml           # CodeRabbit AI PR reviewer config
├── .sourcery.yaml             # Sourcery AI reviewer config
├── docs/
│   ├── RESEARCH.md            # Evaluation of iptv-checker, IPTVChecker & iptv-org/iptv
│   └── CONFIGURATION.md       # Complete env var, secret, and CLI reference
├── scripts/
│   ├── cli.ts                 # Primary / sharded scan CLI
│   ├── merge-shards.ts        # Atomic shard merger & playlist generator
│   └── check-region.ts        # Regional runner CLI
├── src/
│   ├── core/                  # Lossless M3U parser, fetcher, checker, regions, classifier, sharding, outputs
│   ├── components/            # Responsive dashboard UI components
│   └── App.tsx                # Monitoring dashboard entry
├── generated/                 # Committed M3U playlists, health.json & report.csv
├── public/generated/          # Mirror served directly by GitHub Pages
├── data/history.json          # Rolling scan history & uptime tracking
├── tests/hikaru.test.ts       # Automated test suite (node:test)
└── server.ts                  # Optional Express API server for local live scanning
```

## Disclaimer & License

Hikaru-IPTV does **not** host, proxy, cache, transcode, or redistribute any audio or video streams. It only checks metadata and reachability of publicly configured playlists. All stream rights belong to their respective broadcasters and upstream providers.

The monitoring engine and dashboard are licensed under the **MIT License**. See [docs/RESEARCH.md](docs/RESEARCH.md) for the open-source engine comparison.
