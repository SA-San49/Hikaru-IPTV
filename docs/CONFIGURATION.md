# Hikaru-IPTV Configuration Guide

Every option can be supplied via repository secrets/variables, environment variables, or CLI flags.

## Environment Variables & GitHub Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `IPTV_SOURCE_URL` | `https://iptv-org.github.io/iptv/index.m3u` | Public HTTP/HTTPS M3U playlist URL to monitor. Store private URLs in GitHub Secrets so they are masked in logs. |
| `HIKARU_PRIMARY_REGION` | `us` | Region code of the primary scanner runner (`bd`, `in`, `sg`, `us`, `eu`). |
| `HIKARU_CONCURRENCY` | `8` | Maximum concurrent channel probes. |
| `HIKARU_CONNECT_TIMEOUT_MS` | `8000` | HTTP connection timeout per attempt in milliseconds. |
| `HIKARU_STREAM_TIMEOUT_MS` | `12000` | Media validation / `ffprobe` timeout in milliseconds. |
| `HIKARU_RETRIES` | `2` | Retry attempts after an initial transient failure. |
| `HIKARU_BACKOFF_BASE_MS` | `400` | Base delay for exponential backoff with jitter. |
| `HIKARU_RATE_LIMIT_MS` | `150` | Minimum delay between launching outbound probe requests. |
| `HIKARU_SLOW_THRESHOLD_MS` | `2500` | Latency threshold above which working streams are classified as `SLOW`. |
| `HIKARU_MAX_BYTES_PER_PROBE` | `131072` | Maximum media bytes read per channel probe (128 KB). |
| `HIKARU_USE_FFPROBE` | `true` | Enable deep stream inspection with `ffprobe` when installed. |
| `HIKARU_MAX_CHANNELS` | `0` | Optional cap on channels checked per scan (`0` = unlimited). |
| `HIKARU_INCLUDE_SLOW` | `false` | When `true`, `SLOW` channels are also included in `playlist.m3u`. |
| `HIKARU_INCLUDE_REGION_RESTRICTED` | `false` | When `true`, `REGION_RESTRICTED` channels are included in `playlist.m3u`. |
| `HIKARU_REGIONAL_ENDPOINTS_JSON` | *(empty)* | Secret JSON map of authorized regional runner endpoints, e.g. `{"bd":"https://...","sg":"https://..."}`. |
| `HIKARU_REGIONAL_AUTH_TOKEN` | *(empty)* | Secret bearer token sent to authorized regional runner endpoints. |
| `GITHUB_TOKEN` | *(empty)* | Server-only GitHub PAT (`repo` scope) used optionally to publish the standalone repository. Never expose to clients. |
| `GITHUB_REPO_OWNER` | *(empty)* | GitHub username or organization for automated repository publishing. |
| `GITHUB_REPO_NAME` | `Hikaru-IPTV` | Target standalone repository name. |

## CLI Flags (`scripts/cli.ts`)

```bash
npx tsx scripts/cli.ts \
  --source https://iptv-org.github.io/iptv/index.m3u \
  --out-dir generated \
  --mirror-public \
  --history data/history.json \
  --concurrency 8 \
  --timeout-ms 8000 \
  --stream-timeout-ms 12000 \
  --retries 2 \
  --use-ffprobe true \
  --update-readme \
  --skip-if-unchanged
```

- `--fixture <path>` — Run against a local M3U fixture file instead of fetching a remote URL.
- `--allow-local` — Only honored alongside `--fixture` for local unit testing against mocked HTTP streams.
- `--max-channels <n>` — Cap the number of channels checked in a run.
- `--repo-slug <owner/repo>` — Generate stable GitHub raw and GitHub Pages URLs inside `README.md`.

## Automated Code Review

- **CodeRabbit**: Configured in `.coderabbit.yaml` (schema v2) with automated PR review targeting `main` and path-specific security rules for `src/core/**` and `.github/workflows/**`.
- **Sourcery AI**: Configured in `.sourcery.yaml` (schema v1) with complexity checks and clone detection, ignoring generated artifacts.
