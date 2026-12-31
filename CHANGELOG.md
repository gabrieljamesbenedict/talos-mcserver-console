# Changelog

All notable changes to `talos-mcserver-console` are documented in this file.

## [0.1.0] - 2026-12-31

First public early-access release of Talos Console — a locally hosted Minecraft server console and management suite (`core`, `cli`, `web`, and `desktop`).

### Highlights
- **Server Management:** Create or import servers across **Vanilla**, **Paper** (Fill v3), **Fabric**, **Forge**, and **NeoForge** with live cached loader version search, automated installers, and Forge/NeoForge `win_args.txt` / `unix_args.txt` launching.
- **Add Server UX:** Two-column layout with loader notes, detected host Java runtimes, port-conflict checks, collapsed `Advanced Options`, desktop `Browse…`, and an in-app **Host Folder Browser** modal for Web/LAN clients.
- **Dashboard & Resources:** Full-viewport no-scroll Dashboard with compact KPI strip (aligned SVG sparklines, inline memory limit), taller `Recent Output` with quick command bar, `Instance Details`, and tabbed **`PLAYERS` / `ACTIVITY`** card. Dedicated **`Resources`** page with 120-sample live CPU and Memory area charts, process allocation, and storage summary.
- **Players & World Activity:** ANSI-stripped real-time join/leave/death/advancement log parsing, player head avatars with pixel-art Steve SVG fallback, live session duration telemetry, and whitelist/ops/ban management.
- **Console, Files & Settings:** Live streaming console with filters and history, full-row clickable file manager with reusable **modal text editor**, large/binary file download endpoint, structured `server.properties` inputs with `\:` escaping support and hover `?` tooltips, and `Open Folder` support on desktop/localhost.
- **Automation & Safety:** Zip backups (pure-JS `fflate`, zip-slip protection) with create/restore/download, Modrinth mod/plugin search & toggle, intuitive cron **Frequency Builder** (`DAILY`, `WEEKLY`, `HOURLY`, `INTERVAL`, `CUSTOM CRON`), multi-step **`sequence`** schedules, and Pause/Resume toggles.
- **Networking & Pairing:** Dual IPC + HTTP/WS listener (port `25580`), UDP LAN discovery (`45890`), PIN pairing with RBAC (`admin`, `moderator`, `player`), inline device role editing, and Electron desktop shell.
- **Theme:** Warm charcoal-bronze flat hairline UI with themed checkboxes and seamless dark scrollbars.

### Fixes Included in 0.1.0
- Fixed Windows JVM RAM telemetry reading `WorkingSet64` (which dropped to `~10 MB` when idle) by switching to `PrivateMemorySize64` with fallback.
- Stripped 24-bit ANSI escape sequences before `ProcessManager` log matchers so Paper player joins/leaves/advancements register reliably.
- Aligned SQLite `schedules` schema (Migration 3) and `audit_log` columns to eliminate schedule `500` errors.
- Guarded `Delete Server` in Settings while a server is running/starting/stopping/downloading.
- Deferred `WebSocket.close()` during `CONNECTING` to eliminate React StrictMode dev warnings.
- Fixed `FileEntry` `SIZE` column (`sizeBytes`) and `lanEnabled` `restartRequired` flag.

### Known Limitations
- LAN mode uses plain HTTP/WebSocket (`http://` / `ws://`) — intended for trusted home/LAN networks.
- `TPS` currently displays `—` (not polled automatically via console commands).
- Automated test suite covers core utilities (`node:test`); full E2E CI testing is planned post-`0.1.0`.
