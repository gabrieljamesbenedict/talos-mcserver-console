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
