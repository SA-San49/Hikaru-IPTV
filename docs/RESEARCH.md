# Research Evaluation: Open-Source IPTV Checkers & Playlists

Before implementing **Hikaru-IPTV**, the following three existing open-source projects were evaluated against automation, metadata preservation, FFmpeg probing, licensing, and GitHub Actions requirements.

## Evaluation Matrix

| Criteria | `zhimin-dev/iptv-checker` | `kristofferR/IPTVChecker` | `iptv-org/iptv` |
| :--- | :--- | :--- | :--- |
| **License** | MIT | MIT | The Unlicense (scripts/index); individual stream URLs belong to respective broadcasters |
| **Maintenance Status** | Active across `iptv-checker`, `iptv-checker-rs`, and web modules | Active desktop + headless CLI releases | Very active global community repository |
| **Primary Stack** | Rust / CLI / Docker / Web panel | Tauri + Rust + React/TypeScript | TypeScript (`tsx`) playlist validation scripts |
| **CLI & Automation** | Yes (`-c` concurrency, `--ffmpeg_check`, filters) | Yes (headless CLI mode added for cron/systemd) | Yes (`npm run playlist:lint`, `npm run playlist:validate`) |
| **Concurrent Testing** | Yes, configurable `-c, --concurrency` | Yes, multi-threaded worker pool | Yes, GitHub Actions workflow checks |
| **FFmpeg Integration** | Yes (`--ffmpeg_check` for forced readability probe) | Yes (codec, FPS, resolution, thumbnails) | Limited to stream checks |
| **Timeouts & Retries** | Basic CLI timeout options | Per-stream check timeouts | Runner-level check configuration |
| **Lossless Metadata Preservation** | Rebuilds/normalizes channel names & quality tags (can drop custom EXT attributes) | Focused on diagnostics/M3U export; not strict byte-exact `#EXTINF` preservation | Stores source metadata cleanly in categorized `.m3u` files |
| **JSON / CSV Export** | M3U / TXT primarily | JSON scan logs, CSV, customized M3U | Internal JSON DB |
| **GitHub Actions Compatibility** | Docker/binary download required | Desktop binary / headless build overhead | Native Node/`tsx` scripts |

## Architecture Decision

1. **Playlist Source (`iptv-org/iptv`)**: Reused as the default configurable IPTV Global source (`https://iptv-org.github.io/iptv/index.m3u`), preserving licensing disclaimers and never redistributing or proxying stream media.
2. **Engine Strategy (Native TypeScript/Node + FFmpeg `ffprobe`)**: Rather than bundling a heavy Rust/Tauri desktop binary or rebuilding normalized channel records that risk stripping custom `#EXTINF` attributes, **Hikaru-IPTV** implements a lightweight, dependency-free Node/TypeScript health checking core inspired by `iptv-checker`'s FFmpeg verification pattern and `iptv-org/iptv`'s native `tsx` GitHub Actions workflow style.
3. **Key Advantages**:
   - Zero extra runtime dependencies for parsing, HTTP probing, retries, rate limiting, and serialization.
   - 100% lossless round-trip `#EXTINF` attribute preservation (including custom vendor tags, `#EXTVLCOPT`, and `#KODIPROP`).
   - Safe subprocess invocation of `ffprobe` via `execFile` (no shell interpolation) when available on the runner.
   - Native extensible multi-region runner architecture without IP header spoofing.
   - Seamless dual use from GitHub Actions CLI and the Express backend powering the live dashboard.
