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
- [ ] **Use structured inputs for enum/fixed-value `server.properties` fields** (dropdown or horizontal radio/segmented group instead of free-form text input). Research and confirm exact values per MC version, starting with:
  - `difficulty`: `peaceful` | `easy` | `normal` | `hard`
  - `gamemode`: `survival` | `creative` | `adventure` | `spectator`
  - `level-type`: `minecraft:normal` | `minecraft:flat` | `minecraft:large_biomes` | `minecraft:amplified` | `minecraft:single_biome_surface`
  - `op-permission-level`: `1` | `2` | `3` | `4`
  - `function-permission-level`: `1` | `2` | `3` | `4`
  - `region-file-compression`: `deflate` | `lz4` | `none`

## Files (`/servers/:id/files`) *(Low priority for list layout)*

- [ ] **Open file editor in a reusable modal instead of inline above the table:** Extract/extend a reusable modal shell (building on `DialogModal.tsx` / `.modal-backdrop`) that supports larger content modals (header, scrollable body, footer actions, `Esc` / unsaved-changes guard) so other components can reuse it later.
- [ ] **Large file handling:** Prevent opening files above a configurable size threshold (and binary files) in the text editor; instead show a **`Download`** button (with a download endpoint in `core` if not yet present).
- [ ] *(Minor / low prio)* Populate the `SIZE` column for files (currently showing `—` in the screenshot).

## Global UI / Theme Fixes

- [ ] **Checkboxes match the app color scheme:** Replace default blue browser checkboxes with themed charcoal-bronze controls (`accent-color: var(--accent)` and/or custom styled checkbox) across the whole app (`packages/ui/src/styles/base.css`).
- [ ] **Seamless dark scrollbars:** Style scrollbars globally in `packages/ui/src/styles/base.css` (`scrollbar-color` / `scrollbar-width` for Firefox + `::-webkit-scrollbar*` for Chromium/Electron) to blend with `--bg-base`, `--border-hairline`, and muted bronze hover states.

## Bugs to Investigate

### Players Page (`/servers/:id/players`)
- [ ] **Online player list not showing connected player:** `test-paper-1.21.1` (`srv_1d27cb2ad538`, Paper 1.21.1, `RUNNING`) shows `Online 0` / `No players currently online.` even after joining in-game. Check stdout join-line regex / player tracking in `core` and WS `'players'` subscription / initial `getPlayers()` fetch in `PlayersPanel.tsx`.

### Browser Console Errors (`127.0.0.1:25580`)
- [ ] **HTTP `500` on schedules endpoint:** `GET /api/...39ae279/schedules` returns `500 Internal Server Error`.
- [ ] **HTTP `409` on delete server (×2):** `DELETE /api/...?deleteFiles=true` returns `409 Conflict` (check why delete is firing/conflicting—e.g. deleting a running server or missing UI guard/error message).
- [ ] *(Related note)* Check DevTools warning: `WebSocket connection to 'ws://127.0.0.1:25580/ws' failed: WebSocket is closed before the connection is established.`


