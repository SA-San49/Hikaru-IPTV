# Hikaru-IPTV

**Hikaru-IPTV** is a standalone, automated global IPTV playlist health monitoring system. It fetches a configurable IPTV M3U source, validates stream availability with real media payload inspection (plus optional `ffprobe`), preserves **100% of channel metadata losslessly**, supports authorized multi-region verification, generates clean M3U/JSON/CSV outputs, updates this `README.md` automatically after every successful scan, and publishes a lightweight responsive dashboard to GitHub Pages.

> **Disclaimer:** Hikaru-IPTV does **not** host, proxy, cache, or redistribute any video/audio stream content. It only checks metadata and reachability of configured playlists. Individual stream rights belong to their respective broadcasters and source licenses.

<!-- HIKARU-STATUS:START -->

## Latest Health Scan Status

- **Last Updated:** `2026-12-29T08:14:06.346Z`
- **Source:** iptv-org.github.io (`remote`)
- **Content Hash:** `25b4c7311fbc584f`
- **Scan Duration:** 2371.00s
- **Deep Probe (ffprobe):** Enabled
- **Regional Verification:** Not configured (inconclusive fallback active)

| Status | Channels | Share |
| :--- | ---: | ---: |
| Total Channels | 11148 | 100.0% |
| WORKING | 3622 | 32.5% |
| SLOW | 3405 | 30.5% |
| UNSTABLE | 252 | 2.3% |
| REGION_RESTRICTED | 0 | 0.0% |
| UNAVAILABLE | 1645 | 14.8% |
| INCONCLUSIVE | 2224 | 19.9% |
| Avg Response Time | 2669 ms | — |

### Generated Files

- [playlist.m3u](https://raw.githubusercontent.com/SA-San49/Hikaru-IPTV/main/generated/playlist.m3u) — Healthy channels (3600 entries, metadata preserved)
- [full-playlist.m3u](https://raw.githubusercontent.com/SA-San49/Hikaru-IPTV/main/generated/full-playlist.m3u) — All source channels (11148 entries, metadata preserved)
- [health.json](https://raw.githubusercontent.com/SA-San49/Hikaru-IPTV/main/generated/health.json) — Structured channel & regional health report
- [report.csv](https://raw.githubusercontent.com/SA-San49/Hikaru-IPTV/main/generated/report.csv) — Downloadable spreadsheet report
- [Web Dashboard](https://sa-san49.github.io/Hikaru-IPTV/) — Interactive monitoring console

<!-- HIKARU-STATUS:END -->

## Key Features

- **Lossless M3U Parsing & Serialization:** Preserves `#EXTM3U` header attributes, `tvg-id`, `tvg-name`, `tvg-logo`, `tvg-country`, `tvg-language`, `group-title`, EPG URLs, custom `#EXTINF` attributes (in exact source order), `#EXTVLCOPT` / `#KODIPROP` / `#EXTGRP` directives, original channel names, and stream URLs.
- **Real Media Stream Validation:** HTTP `200 OK` alone is never treated as proof a channel works. Verifies MPEG-TS packet sync bytes (`0x47`), HLS `#EXTM3U` manifests **plus** reachable media segments, container magic bytes (FLV/MP4/WebM/Ogg), and optional `ffprobe` codec/resolution probing.
- **Resilient Probing Engine:** Configurable concurrency semaphore, connection timeout, stream validation timeout, retry attempts with exponential backoff + jitter, rate limiting, byte limits, and graceful cancellation.
- **Authorized Multi-Region Verification:** Extensible architecture covering Bangladesh (`bd`), India (`in`), Singapore (`sg`), United States (`us`), and Europe (`eu`) using legitimate authorized runners — never spoofs IP headers. Falls back honestly to `INCONCLUSIVE` when regional runners are unavailable.
- **Six-State Classification with History:** Classifies channels as `WORKING`, `SLOW`, `UNSTABLE`, `REGION_RESTRICTED`, `UNAVAILABLE`, or `INCONCLUSIVE` using multi-attempt results and rolling historical reliability (`data/history.json`).
- **Continuous Atomic Publishing:** Generates `playlist.m3u`, `full-playlist.m3u`, `health.json`, and `report.csv` via atomic temp-file writes, skips noisy commits when the content hash is unchanged, and keeps the last successful report intact if a scan fails.
- **Automated PR Code Review:** Pre-configured for **CodeRabbit** (`.coderabbit.yaml`) and **Sourcery AI** (`.sourcery.yaml`).
- **Security & Privacy Safeguards:** Blocks private/loopback SSRF targets during remote fetches, redacts credentials and signed token query parameters from public logs and published outputs, and uses `execFile` (never shell strings) for `ffprobe`.

## Repository Structure

```text
Hikaru-IPTV/
├── .github/workflows/
│   ├── scan.yml               # Scheduled 6-hour scan, README auto-update & commit
│   ├── pages.yml              # GitHub Pages dashboard build & deploy
│   ├── regional-verify.yml    # Extensible multi-region matrix workflow
│   └── ci.yml                 # PR/push typecheck, tests & build
├── .coderabbit.yaml           # CodeRabbit AI code review config
├── .sourcery.yaml             # Sourcery AI code review config
├── docs/
│   ├── RESEARCH.md            # Evaluation of iptv-checker, IPTVChecker & iptv-org/iptv
│   └── CONFIGURATION.md       # Full env var, secret, and CLI reference
├── scripts/
│   ├── cli.ts                 # Primary scan CLI
│   └── check-region.ts        # Regional runner probe CLI
├── src/
│   ├── core/                  # Lossless M3U parser, fetcher, checker, regions, classifier, outputs
│   ├── components/            # Responsive dashboard UI components
│   └── App.tsx                # Monitoring dashboard entry
├── generated/                 # Latest committed playlist.m3u, full-playlist.m3u, health.json, report.csv
├── public/generated/          # Mirror served directly by GitHub Pages
├── data/history.json          # Rolling scan history
├── tests/                     # Automated unit & integration tests (node:test + mocked HTTP/HLS)
└── server.ts                  # Optional Express API server for local/hosted live scanning
```

## Research Evaluation

See [docs/RESEARCH.md](docs/RESEARCH.md) for the full comparison of `zhimin-dev/iptv-checker`, `kristofferR/IPTVChecker`, and `iptv-org/iptv`.

## Quick Start

```bash
# Install dependencies
npm install

# Run automated test suite (uses local mocked streams)
npm test

# Typecheck & build dashboard
npm run lint
npm run build

# Run a live scan against the configured playlist source
npm run scan -- --out-dir generated --mirror-public --update-readme
```

## GitHub Actions & Pages Setup

1. Create a standalone GitHub repository named `Hikaru-IPTV` and push this codebase to `main`.
2. In **Settings → Actions → General**, set **Workflow permissions** to **Read and write permissions**.
3. In **Settings → Pages**, set **Source** to **GitHub Actions**.
4. Configure optional variables/secrets under **Settings → Secrets and variables → Actions** (see [docs/CONFIGURATION.md](docs/CONFIGURATION.md)):
   - `IPTV_SOURCE_URL` (Secret if private, Variable if public; defaults to `https://iptv-org.github.io/iptv/index.m3u`).
   - `HIKARU_REGIONAL_ENDPOINTS_JSON` / `HIKARU_REGIONAL_AUTH_TOKEN` (optional authorized regional runners).
5. Install the **CodeRabbit** and **Sourcery AI** GitHub Apps on the `Hikaru-IPTV` repository so PRs automatically use `.coderabbit.yaml` and `.sourcery.yaml`.
6. Trigger **Actions → Scheduled IPTV Health Scan → Run workflow** to publish a full 6-shard scan immediately (or select a single shard `0`–`5`). Subsequent runs execute automatically every 6 hours starting at **00:00 UTC** (`00:00`, `06:00`, `12:00`, `18:00` UTC), splitting the playlist across **6 parallel 60-minute jobs** (`32` workers/job, `3` max per host) and merging every completed shard cleanly into `generated/playlist.m3u`, `generated/full-playlist.m3u`, `generated/health.json`, `generated/report.csv`, and `README.md`.

## License

MIT License for the monitoring engine and dashboard. Source playlist entries remain governed by their respective upstream licenses and broadcasters.
