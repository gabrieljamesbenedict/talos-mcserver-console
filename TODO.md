# Temp GUI Refinement TODO

Temporary backlog for bit-by-bit GUI refinements. Delete this file once items are completed or moved to issues.

## Add Server Page (`/servers/new`)

### Layout & Dead Space
- [ ] Replace left-aligned `maxWidth: 600` container in `apps/web/src/App.tsx` (`CreateServerPage`) to eliminate empty space on wide monitors.
- [ ] **Decision needed:** Two-column layout (`~600px` form + `~320px` right-hand Summary / Host Info rail) vs. centered wider single column.
  - If two-column, show in the right rail: selected loader notes (e.g., Forge/NeoForge `run.bat` + `user_jvm_args.txt`), detected Java runtimes on host, and inline port-conflict check against existing servers.

### Create New Tab
- [ ] Add cached `GET /api/v1/loaders/:loader/versions` endpoint in `core` (with optional `includeSnapshots`) reusing upstream APIs already in `core/src/loaders.ts`:
  - Vanilla: `piston-meta.mojang.com/mc/game/version_manifest_v2.json`
  - Paper: `fill.papermc.io/v3/projects/paper`
  - Fabric: `meta.fabricmc.net/v2/versions/game`
  - Forge: `files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json`
  - NeoForge: `maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge`
- [ ] Replace manual `Minecraft Version` text input + 3 hardcoded presets (`1.21.4`, `1.21.1`, `1.20.4`) with a live dropdown/searchable selector driven by the selected loader (loading state + manual fallback only if offline).
- [ ] Keep `Port` and `Max RAM (MB)` as-is; optionally show an inline warning if the port is already used by another server.
- [ ] **Decision needed:** Add a collapsed `Advanced Options` section exposing fields `core` already supports:
  - Min RAM (`ramMinMb` / `-Xms`)
  - Java Runtime selector (from `discoverJavaRuntimes()` in `core/src/java.ts`)
  - Auto-start / Auto-restart toggles
  - JVM preset (e.g., Default vs. Aikar's flags)
- [ ] *(Optional / later)* Quick `server.properties` defaults (MOTD, max players, difficulty, gamemode, online-mode) and specific loader build/version picker.

### Import Existing Tab
- [ ] **Desktop (Electron):** Replace instant-import `Choose Folder & Import` button with a `Browse…` button next to the path input using existing `window.talosDesktop.pickDirectory()`. Auto-fill Display Name from selected folder name before submitting.
- [ ] **Web Browser:** Add a folder browser since browsers cannot expose absolute host paths via `<input webkitdirectory>`.
  - [ ] **Decision needed:** In-app **Host Folder Browser modal** via `GET /api/v1/system/directories?path=...` (works both locally and over LAN — recommended) vs. native OS File Explorer dialog triggered by `core` (localhost-only).

## Server Dashboard (`/servers/:id/dashboard`)

### Top Metric Strip
- [ ] Remove the `PLAYERS` KPI cell from `.metric-strip` so the strip focuses strictly on process/resource metrics: `CPU`, `MEMORY`, `UPTIME`, `DISK` (and `TPS` slot later if parsed).
- [ ] Add compact inline SVG sparklines (`24–32px` tall, thin stroke, no gridlines) inside `CPU` and `MEMORY` cells using the last 60s of `telemetry.tick` samples.
- [ ] Wire `playersMax` in `core/src/telemetry.ts` to read `max-players` from `server.properties` instead of hardcoded `20`.

### Left Column (`Recent Output`)
- [ ] Make `Recent Output` taller so it uses the vertical space cleanly without competing stacked log boxes.
- [ ] Attach a compact single-line quick command input (`> Run a command…`) directly beneath `Recent Output` (disabled when server is stopped).

### Right Column (`Instance Details` + Tabbed `Players / Activity` Card)
- [ ] Keep `Instance Details` anchored at the top-right (level with the metric strip).
- [ ] Skip adding a `Maintenance` card (Backups & Schedules already have their own sidebar tabs).
- [ ] Add a second flat hairline card directly below `Instance Details` with tabs styled using the existing Console filter button pattern (`btn btn-sm` + `btn-primary` active over a hairline divider):
  - **`PLAYERS 0/20`** tab: live online player list in monospace with subtle hover actions (e.g., `Kick`, `OP`); keeping the `0/20` count on the tab keeps it visible even when viewing Activity. Empty state: muted single line (`No players online.`).
  - **`ACTIVITY`** tab: World Activity feed parsed from server logs (joins, leaves, deaths, kills, advancements) with a fixed-width `time` + monochrome/semantic glyph (`+`, `-`, `!`, `*`) and hanging indent so long messages wrap cleanly in the narrow right rail.
  - Cap card height with clean internal scrolling so both columns stay balanced.

## Schedules (`/servers/:id/schedules`)

### Frequency Builder (Replace Bare Cron Input)
- [ ] Keep the 5-field cron backend in `core/src/scheduler.ts` and add a mode switcher reusing the Console pill-tab pattern (`btn btn-sm` + `btn-primary` active):
  - **`DAILY`**: time picker (`04:00` → `0 4 * * *`)
  - **`WEEKLY`**: day-of-week toggles (`M T W T F S S`) + time picker
  - **`HOURLY`**: minute offset (`:00`, `:15`, `:30`, `:45` → `0 * * * *`)
  - **`INTERVAL`**: `Every [ N ] [ hours / minutes ]`
  - **`CUSTOM CRON`**: raw 5-field input with live validation for power users
- [ ] Show a live one-line preview beneath the builder: human-readable summary, muted monospace cron string, and computed next run time (explicitly noting host local time).

### Actions, Presets & Table
- [ ] Use readable action labels (`Backup World`, `Restart Server`, `Start Server`, `Stop Server`, `Run Command`, `Sequence`).
- [ ] Expose optional `Backup Label` input when `Backup World` is selected (reuses existing `payload` support in `core/src/scheduler.ts`).
- [ ] Add 1-click starter presets in the empty state (`Daily backup at 04:00`, `Daily restart at 05:00`, `Backup every 6 hours`).
- [ ] Update table columns to show: human-readable schedule (with muted monospace cron underneath), action/summary, `Last Run`, computed `Next Run`, and actions (`Pause` / `Resume` + `Delete` via `ConfirmDialog`).
- [ ] Add a `Pause` / `Resume` toggle wired to the existing `enabled` column (`PATCH` route in `core`).

### New Task Type: `sequence`
- [ ] Add `sequence` as a `ScheduleAction` in `core/src/scheduler.ts`, `packages/sdk`, and `apps/web`:
  - Ordered list of steps stored in `payload` as JSON (e.g., `[{ action: 'command', payload: 'say Restarting in 1m' }, { action: 'wait', seconds: 60 }, { action: 'backup', label: 'pre-restart' }, { action: 'restart' }]`).
  - Support sequential execution with an optional `wait` / delay step, awaiting each step before starting the next, and aborting/logging clearly to `audit_log` if a step fails (e.g., don't restart if backup fails unless configured to continue).
  - Build a clean step-list editor in the UI (`+ Add Step`, move up/down or reorder, remove step, inline duration/command/label fields).

## Settings (`/servers/:id/settings`)

- [ ] **Add `Open Folder` button** next to `Server Directory` to open the host's default file explorer on the server's directory (note: works directly in Electron Desktop / localhost `core`; hide or disable for remote LAN clients).
- [ ] **Use structured inputs for enum/fixed-value `server.properties` fields** (dropdown or horizontal radio/segmented group instead of free-form text input). Verified against real Paper 1.21.1 `server.properties` — these are the exact 6 enum keys:
  - `difficulty` *(segmented radio)*: `peaceful` | `easy` | `normal` | `hard`
  - `gamemode` *(segmented radio)*: `survival` | `creative` | `adventure` | `spectator`
  - `op-permission-level` *(segmented radio, numeric)*: `1` | `2` | `3` | `4`
  - `function-permission-level` *(segmented radio, numeric)*: `1` | `2` | `3` | `4`
  - `region-file-compression` *(segmented radio)*: `deflate` | `lz4` | `none`
  - `level-type` *(dropdown + preserve unknown/modded values)*: `minecraft:normal` | `minecraft:flat` | `minecraft:large_biomes` | `minecraft:amplified` | `minecraft:single_biome_surface`
  - **Gotcha found:** Java `.properties` escapes `:` as `\:` (`level-type=minecraft\:normal`), and `core/src/properties.ts` does not unescape `\:` yet — normalize/unescape `\:` on read (or match normalized value) so the dropdown selects the current value properly.

## Files (`/servers/:id/files`) *(Low priority for list layout)*

- [ ] **Open file editor in a reusable modal instead of inline above the table:** Extract/extend a reusable modal shell (building on `DialogModal.tsx` / `.modal-backdrop`) that supports larger content modals (header, scrollable body, footer actions, `Esc` / unsaved-changes guard) so other components can reuse it later.
- [ ] **Large file handling:** Prevent opening files above a configurable size threshold (and binary files) in the text editor; instead show a **`Download`** button.
  - **Verified:** `core/src/index.ts` only has `GET /api/v1/servers/:id/file` (UTF-8 text JSON) and no single-file binary download endpoint yet — add `GET /api/v1/servers/:id/file/download?path=...` using `resolveJailedPath` + `fs.createReadStream` (`Content-Disposition: attachment`).
- [ ] *(Minor / low prio)* Fix `SIZE` column showing `—`:
  - **Root cause found:** `core/src/fileJail.ts` returns `sizeBytes` (and `modifiedAt`), while `packages/sdk/src/types.ts` (`FileEntry`) and `apps/web/src/components/FilesPanel.tsx` read `f.size` (and `updatedAt`). Align `FileEntry` and `FilesPanel.tsx` to `sizeBytes`.

## Talos Settings (`/settings`)

- [ ] **Fix `restartRequired` flag on `lanEnabled` toggle:** `PATCH /api/v1/system/config` in `core/src/index.ts` only sets `restartRequired: true` when `lanPort` changes — not when `lanEnabled` changes — even though the listener doesn't restart automatically. Set `restartRequired` when either `lanEnabled` or `lanPort` changes.
- [ ] **Expose remaining network config fields:** Allow editing `lanPort`, `serveWebUi`, and `upnpEnabled` (already supported by `PATCH /api/v1/system/config`).
- [ ] **Inline device role editing:** Wire `PATCH /api/v1/devices/:deviceId` so paired device roles (`admin` / `moderator` / `player`) can be changed inline in the Paired Devices table.
- [ ] **Expandable Java Runtimes list:** Let the `Detected Java Runtimes` row expand to show each detected runtime's version, vendor, and path (reusing `GET /api/v1/system/java`).
- [ ] **Add `Open Folder` button** next to `Data Directory` (matching server Settings; Desktop / localhost `core` only).
- [ ] **Group `Disconnect / Unpair` under a `Session` section** instead of leaving it unlabelled at the bottom (Web only).

## Global UI / Theme Fixes

- [ ] **Checkboxes match the app color scheme:** Replace default blue browser checkboxes with themed charcoal-bronze controls (`accent-color: var(--accent)` and/or custom styled checkbox) across the whole app (`packages/ui/src/styles/base.css`).
- [ ] **Seamless dark scrollbars:** Style scrollbars globally in `packages/ui/src/styles/base.css` (`scrollbar-color` / `scrollbar-width` for Firefox + `::-webkit-scrollbar*` for Chromium/Electron) to blend with `--bg-base`, `--border-hairline`, and muted bronze hover states.

## Bugs Investigated (Root Causes & Likely Fixes)

### Players Page (`/servers/:id/players`)
- [ ] **Online player list not showing connected player (`test-paper-1.21.1` / `srv_1d27cb2ad538`):**
  - **Root cause:** Paper's `TerminalConsoleAppender` emits 24-bit ANSI color escape codes on stdout, e.g. `"[16:38:50 INFO]: \u001b[38;2;255;255;85mPorado joined the game\u001b[0m"` (and same for `left the game` / advancements). `core/src/processManager.ts` matches `text.match(/\]: ([A-Za-z0-9_]{1,16}) joined the game/)`, which fails because the ANSI escape sequence sits between `]: ` and the username.
  - **Likely fix:** Strip ANSI escape sequences (`text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')`) before running all log matchers (`Done`, `joined`, `left`, `Saved`, and future World Activity matchers) in `ProcessManager.appendLine()` (and optionally strip ANSI codes from stored/emitted console text or render them in Console).

### Browser Console Errors (`127.0.0.1:25580`)
- [ ] **HTTP `500` on `/api/...39ae279/schedules`:**
  - **Root cause:** Schema mismatch in `core/src/db.ts` vs `core/src/index.ts` & `core/src/scheduler.ts`:
    - `db.ts` (Migration 1) created `schedules` with `(id, server_id, name NOT NULL, cron, only_if_empty, enabled, steps_json NOT NULL, created_at)` — missing `action`, `payload`, and `last_run_at`.
    - `POST /api/v1/servers/:id/schedules` inserts `(id, server_id, cron, action, payload, enabled, created_at)` → throws SQLite `no column named action` (`500`).
    - `CronScheduler.runSchedule()` also runs `UPDATE schedules SET last_run_at = ?` (missing column) and `INSERT INTO audit_log (id, actor, action, target_id, ...)` when `audit_log` actually has `(id INTEGER PRIMARY KEY AUTOINCREMENT, device_id, action, target, details_json, created_at)`.
  - **Likely fix:** Add Migration 3 in `core/src/db.ts` to recreate `schedules` with `(id, server_id, cron, action, payload, enabled, last_run_at, created_at)`, and fix the `audit_log` insert in `core/src/scheduler.ts` to use `(device_id, action, target, details_json, created_at)`.
- [ ] **HTTP `409` on `DELETE /api/...?deleteFiles=true` (×2):**
  - **Root cause:** `DELETE /api/v1/servers/:id` in `core/src/index.ts` intentionally rejects deleting a server in `running` / `starting` / `stopping` state with `409 SERVER_RUNNING ("Stop the server before deleting it")`, but the `Delete Server` button in `apps/web/src/App.tsx` (Settings → Danger Zone) is never disabled while the server is running and shows no hint.
  - **Likely fix:** Disable the `Delete Server` button in Settings when `server.state` is `running`, `starting`, `stopping`, or `downloading`, and display a subtle helper note (`Stop the server before deleting it.`).
- [ ] **DevTools warning: `WebSocket connection to 'ws://127.0.0.1:25580/ws' failed: WebSocket is closed before the connection is established.` (`ws.js:144`):**
  - **Root cause:** `apps/web/src/main.tsx` uses `<React.StrictMode>`, which runs mount → cleanup → remount in dev mode. On the first mount, `wsClient.connect()` opens a `WebSocket` (`CONNECTING`); StrictMode's immediate cleanup in `TalosContext.tsx` calls `wsClient.disconnect()` → `this.ws.close()` (`packages/sdk/src/ws.ts` line 144) before the handshake completes.
  - **Likely fix:** In `TalosWsClient.disconnect()`, if `ws.readyState === WebSocket.CONNECTING`, detach active handlers and close the socket inside a one-shot `open` listener instead of calling `ws.close()` mid-handshake.


