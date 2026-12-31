# Changelog

All notable changes to `talos-mcserver-console` are documented in this file.

## [0.1.0] - 2027-01-01

First public early-access release of **Talos Console** — a locally hosted Minecraft server console and management suite (`core`, `cli`, and `web`, with early desktop shell scaffolding).

### Highlights
- **Server Management:** Create or import servers across **Vanilla**, **Paper** (Fill v3), **Fabric**, **Forge**, and **NeoForge** with live cached loader version search, automated installers, and Forge/NeoForge `win_args.txt` / `unix_args.txt` launching.
- **Add Server UX:** Two-column layout with loader notes, detected host Java runtimes, port-conflict checks, collapsed `Advanced Options`, desktop `Browse…`, and an in-app **Host Folder Browser** modal for Web/LAN clients.
- **World Management:** Dedicated tabbed **World** page matching the `Players` tab style:
  - **Dimensions:** Auto-detects Paper/Spigot/Bukkit (`<level>_nether`, `<level>_the_end`) vs Vanilla/Fabric/Forge/NeoForge (`DIM-1`, `DIM1`, and `dimensions/minecraft/*`) layouts; reset individual dimensions with optional auto-backup, `.zip` download (`fflate`), new world generation, zip-slip-safe `.zip` import (`level.dat` verified), and `Open Folder`.
  - **Datapacks:** Upload `.zip` datapacks, delete with traversal guards, and trigger `/reload` when running.
  - **Gamerules:** Searchable, categorized gamerule editor with strict input validation against command injection; applies live via `/gamerule` while running (never corrupts binary `level.dat`).
- **Self-Updater:** Built-in GitHub Releases updater (`core/src/updater.ts` + `Updates` panel in **Talos Settings**) with SemVer 2.0.0 comparison, 15-minute cache, graceful `no-releases` handling, platform/arch asset matching, streaming SHA-256 verification, dev-mode safety guard, and detached atomic swap/relaunch scripts (`apply-update.ps1` / `apply-update.sh`). Includes zero-dep Electron desktop client updater IPC hooks gated behind `window.talosDesktop`.
- **Dashboard & Resources:** Full-viewport no-scroll Dashboard with compact KPI strip (aligned SVG sparklines, inline memory limit), `Recent Output` with quick command bar, `Instance Details`, and tabbed **`PLAYERS` / `ACTIVITY`** card. Dedicated **`Resources`** page (directly under `Dashboard`) with:
  - Core-side 120-sample telemetry ring buffer (`GET /api/v1/servers/:id/telemetry`) so charts persist across tab switches.
  - Host-normalized **CPU Usage** (`0–100%` of total host capacity), **Memory Usage** (MB), and cached Windows process-tree **GPU Usage** area charts with standardized SVG scaling and stacked subheaders.
  - **Process & Allocation** (state, uptime, TPS/MSPT passive log parsing, PID, host CPU cores & RAM) and cached **Storage** breakdown (`Total Disk`, `Worlds`, `Plugins`/`Mods`, `Backups`, `Host Free`).
- **Players & World Activity:** ANSI-stripped real-time join/leave/death/advancement log parsing, player head avatars with pixel-art Steve SVG fallback, live session duration telemetry, and whitelist/ops/ban management.
- **Console, Files & Settings:** Live streaming console with filters and history, full-row clickable file manager with reusable **modal text editor**, large/binary file download endpoint, structured `server.properties` inputs with `\:` escaping support and hover `?` tooltips, and `Open Folder` support on desktop/localhost.
- **Automation & Safety:** Zip backups (pure-JS `fflate`, zip-slip protection) with create/restore/download, Modrinth mod/plugin search & toggle (UI gated to dev builds in `0.1.0`), intuitive cron **Frequency Builder** (`DAILY`, `WEEKLY`, `HOURLY`, `INTERVAL`, `CUSTOM CRON`), multi-step **`sequence`** schedules, and Pause/Resume toggles.
- **Networking & Pairing:** Dual IPC + HTTP/WS listener (port `25580`), UDP LAN discovery (`45890`), PIN pairing with RBAC (`admin`, `moderator`, `player`), and inline device role editing.
- **Branding & Theme:** **Talos Console** branding with the **Bronze Nut T** logo mark and favicon on a warm charcoal-bronze flat hairline UI with themed checkboxes and seamless dark scrollbars.

### Fixes Included in 0.1.0
- Normalized process CPU percentage to total host capacity (`0–100%`) instead of summing across cores (`>100%`).
- Fixed Windows JVM RAM telemetry reading `WorkingSet64` (which dropped to `~10 MB` when idle) by switching to `PrivateMemorySize64` with fallback.
- Fixed SVG letterboxing in `Resources` `AreaChart` (`viewBox="0 0 360 140"`, `height: auto`, `non-scaling-stroke`).
- Fixed sidebar brand text descender height and vertical alignment beside the logo mark.
- Stripped 24-bit ANSI escape sequences before `ProcessManager` log matchers so Paper player joins/leaves/advancements register reliably.
- Aligned SQLite `schedules` schema (Migration 3) and `audit_log` columns to eliminate schedule `500` errors.
- Guarded `Delete Server` in Settings while a server is running/starting/stopping/downloading.
- Deferred `WebSocket.close()` during `CONNECTING` to eliminate React StrictMode dev warnings.
- Fixed `FileEntry` `SIZE` column (`sizeBytes`) and `lanEnabled` `restartRequired` flag.

### Known Limitations
- Desktop and mobile client releases are deferred past `0.1.0` (this release ships the `core` package bundling `talos-core.exe`, `talos.exe`, and the compiled Web UI).
- Plugins/Mods UI tab is hidden in production builds for `0.1.0` (available in dev builds).
- Mini-world map is deferred to a future release.
- LAN mode uses plain HTTP/WebSocket (`http://` / `ws://`) — intended for trusted home/LAN networks.
- `TPS` / `MSPT` are captured passively from server logs when printed (not polled automatically via console commands).
- Automated tests cover core utilities, world layout/validation, and self-updater logic (`node:test`, 21/21 passing); full E2E CI testing is planned post-`0.1.0`.
