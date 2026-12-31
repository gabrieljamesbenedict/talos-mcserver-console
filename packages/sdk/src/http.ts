import type {
  ActivityEvent,
  BackupRecord,
  CoreConfig,
  CoreInfo,
  CreateServerInput,
  DatapackEntry,
  DeviceRecord,
  DirectoryListing,
  FileEntry,
  GamerulesResponse,
  ImportServerInput,
  InstalledModEntry,
  JavaRuntimeInfo,
  LoaderVersionsResult,
  ModrinthSearchHit,
  ModrinthVersion,
  PairingClaimResult,
  PairingStartResult,
  PlayerLists,
  PowerAction,
  Role,
  ScheduleAction,
  ScheduleRecord,
  ServerDetail,
  ServerSummary,
  TelemetrySnapshotResponse,
  UpdateApplyResult,
  UpdateInfo,
  WorldDimensionId,
  WorldInfo,
} from './types.js';

export type TransportFn = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<{ status: number; data: unknown }>;

export interface TalosClientOptions {
  baseUrl?: string;
  token?: string | null;
  transport?: TransportFn;
  onUnauthorized?: (err: TalosApiError) => void;
}

export class TalosApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TalosApiError';
  }
}

export class TalosClient {
  private baseUrl: string;
  private token: string | null;
  private transport?: TransportFn;
  private onUnauthorized?: (err: TalosApiError) => void;

  constructor(opts: TalosClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? '').replace(/\/$/, '');
    this.token = opts.token ?? null;
    this.transport = opts.transport;
    this.onUnauthorized = opts.onUnauthorized;
  }

  setToken(token: string | null): void {
    this.token = token;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (this.transport) {
      const res = await this.transport(method, path, body);
      if (res.status >= 400) {
        const errObj = (res.data ?? {}) as { error?: { code?: string; message?: string } };
        throw new TalosApiError(
          res.status,
          errObj.error?.code ?? 'REQUEST_FAILED',
          errObj.error?.message ?? `HTTP ${res.status}`,
        );
      }
      return res.data as T;
    }

    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }

    if (!res.ok) {
      const errObj = (parsed ?? {}) as { error?: { code?: string; message?: string } };
      const apiErr = new TalosApiError(
        res.status,
        errObj.error?.code ?? 'REQUEST_FAILED',
        errObj.error?.message ?? `HTTP ${res.status}`,
      );
      if (res.status === 401 && this.token) {
        this.onUnauthorized?.(apiErr);
      }
      throw apiErr;
    }
    return parsed as T;
  }

  // System & Auth
  getInfo(): Promise<CoreInfo> {
    return this.request('GET', '/api/v1/info');
  }
  getConfig(): Promise<CoreConfig> {
    return this.request('GET', '/api/v1/system/config');
  }
  updateConfig(patch: Partial<CoreConfig>): Promise<CoreConfig> {
    return this.request('PATCH', '/api/v1/system/config', patch);
  }
  getUpdateStatus(force = false): Promise<UpdateInfo> {
    return this.request('GET', `/api/v1/system/update${force ? '?force=1' : ''}`);
  }
  checkForUpdates(): Promise<UpdateInfo> {
    return this.request('POST', '/api/v1/system/update/check');
  }
  applyUpdate(): Promise<UpdateApplyResult> {
    return this.request('POST', '/api/v1/system/update/apply');
  }
  listJavaRuntimes(): Promise<{ runtimes: JavaRuntimeInfo[] }> {
    return this.request('GET', '/api/v1/system/java');
  }
  getLoaderVersions(loader: string, includeSnapshots = false): Promise<LoaderVersionsResult> {
    const qs = includeSnapshots ? '?includeSnapshots=true' : '';
    return this.request('GET', `/api/v1/loaders/${encodeURIComponent(loader)}/versions${qs}`);
  }
  listDirectories(dirPath = ''): Promise<DirectoryListing> {
    const qs = dirPath ? `?path=${encodeURIComponent(dirPath)}` : '';
    return this.request('GET', `/api/v1/system/directories${qs}`);
  }
  openFolder(dirPath: string): Promise<{ ok: boolean; path: string }> {
    return this.request('POST', '/api/v1/system/open-folder', { path: dirPath });
  }
  startPairing(role: Role = 'player', ttlSeconds?: number): Promise<PairingStartResult> {
    return this.request('POST', '/api/v1/pair/start', { role, ttlSeconds });
  }
  claimPairing(pin: string, deviceName?: string): Promise<PairingClaimResult> {
    return this.request('POST', '/api/v1/pair/claim', { pin, deviceName });
  }
  listDevices(): Promise<{ devices: DeviceRecord[] }> {
    return this.request('GET', '/api/v1/devices');
  }
  updateDeviceRole(deviceId: string, role: Role): Promise<DeviceRecord> {
    return this.request('PATCH', `/api/v1/devices/${encodeURIComponent(deviceId)}`, { role });
  }
  revokeDevice(deviceId: string): Promise<void> {
    return this.request('DELETE', `/api/v1/devices/${encodeURIComponent(deviceId)}`);
  }

  // Servers
  listServers(): Promise<{ servers: ServerSummary[] }> {
    return this.request('GET', '/api/v1/servers');
  }
  getServer(id: string): Promise<ServerDetail> {
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}`);
  }
  createServer(input: CreateServerInput): Promise<ServerDetail> {
    return this.request('POST', '/api/v1/servers', input);
  }
  importServer(input: ImportServerInput): Promise<ServerDetail> {
    return this.request('POST', '/api/v1/servers/import', input);
  }
  deleteServer(id: string, deleteFiles = false): Promise<void> {
    return this.request('DELETE', `/api/v1/servers/${encodeURIComponent(id)}${deleteFiles ? '?deleteFiles=true' : ''}`);
  }
  power(id: string, action: PowerAction): Promise<{ ok: boolean; state?: string }> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/power`, { action });
  }
  reinstallLoader(id: string): Promise<{ serverId: string; status: string }> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/install`);
  }
  sendCommand(id: string, command: string): Promise<{ ok: boolean }> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/command`, { command });
  }
  getLogs(id: string, lines = 150): Promise<{ lines: string[] }> {
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}/logs?lines=${lines}`);
  }

  // Properties
  getProperties(id: string): Promise<{ properties: Record<string, string | number | boolean> }> {
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}/properties`);
  }
  updateProperties(id: string, properties: Record<string, string | number | boolean>): Promise<{ ok: boolean }> {
    return this.request('PUT', `/api/v1/servers/${encodeURIComponent(id)}/properties`, { properties });
  }

  // Players
  getPlayers(id: string): Promise<PlayerLists> {
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}/players`);
  }
  addPlayer(id: string, list: 'whitelist' | 'ops' | 'banned-players' | 'banned-ips', body: Record<string, unknown>): Promise<unknown> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/players/${list}`, body);
  }
  removePlayer(id: string, list: 'whitelist' | 'ops' | 'banned-players' | 'banned-ips', name: string): Promise<void> {
    return this.request('DELETE', `/api/v1/servers/${encodeURIComponent(id)}/players/${list}/${encodeURIComponent(name)}`);
  }
  kickPlayer(id: string, name: string, reason?: string): Promise<unknown> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/players/kick`, { name, reason });
  }

  // Files
  listFiles(id: string, dir = ''): Promise<{ entries: FileEntry[] }> {
    const qs = dir ? `?path=${encodeURIComponent(dir)}` : '';
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}/files${qs}`);
  }
  readFile(id: string, filePath: string): Promise<{ path: string; content: string }> {
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}/file?path=${encodeURIComponent(filePath)}`);
  }
  writeFile(id: string, filePath: string, content: string): Promise<{ ok: boolean }> {
    return this.request('PUT', `/api/v1/servers/${encodeURIComponent(id)}/file?path=${encodeURIComponent(filePath)}`, { path: filePath, content });
  }
  deleteFile(id: string, filePath: string): Promise<void> {
    return this.request('DELETE', `/api/v1/servers/${encodeURIComponent(id)}/file?path=${encodeURIComponent(filePath)}`);
  }
  getFileDownloadUrl(id: string, filePath: string): string {
    return `${this.baseUrl}/api/v1/servers/${encodeURIComponent(id)}/file/download?path=${encodeURIComponent(filePath)}`;
  }
  getActivity(id: string): Promise<{ events: ActivityEvent[] }> {
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}/activity`);
  }
  getTelemetry(id: string): Promise<TelemetrySnapshotResponse> {
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}/telemetry`);
  }

  // World Management
  getWorld(id: string): Promise<WorldInfo> {
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}/world`);
  }
  resetDimension(
    id: string,
    dim: WorldDimensionId,
    opts?: { backup?: boolean },
  ): Promise<{ ok: boolean; dim: WorldDimensionId; deletedPath: string | null; backupId: string | null }> {
    return this.request(
      'POST',
      `/api/v1/servers/${encodeURIComponent(id)}/world/dimensions/${encodeURIComponent(dim)}/reset`,
      { backup: opts?.backup ?? true },
    );
  }
  getDimensionDownloadUrl(id: string, dim: WorldDimensionId): string {
    return `${this.baseUrl}/api/v1/servers/${encodeURIComponent(id)}/world/dimensions/${encodeURIComponent(dim)}/download`;
  }
  createNewWorld(
    id: string,
    input: { levelName: string; seed?: string; worldType?: string; wipeExisting?: boolean; backup?: boolean },
  ): Promise<{ ok: boolean; levelName: string; wipedPaths: string[]; backupId: string | null }> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/world/new`, input);
  }
  uploadWorldZip(
    id: string,
    input: { filename: string; contentBase64: string; replaceExisting?: boolean },
  ): Promise<{ ok: boolean; levelName: string; extractedFiles: number }> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/world/upload`, input);
  }
  getGamerules(id: string): Promise<GamerulesResponse> {
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}/world/gamerules`);
  }
  setGamerule(id: string, name: string, value: boolean | number | string): Promise<{ ok: boolean; name: string; value: string }> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/world/gamerules`, { name, value });
  }
  uploadDatapack(id: string, input: { filename: string; contentBase64: string }): Promise<DatapackEntry> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/world/datapacks`, input);
  }
  deleteDatapack(id: string, name: string): Promise<void> {
    return this.request('DELETE', `/api/v1/servers/${encodeURIComponent(id)}/world/datapacks/${encodeURIComponent(name)}`);
  }
  reloadDatapacks(id: string): Promise<{ ok: boolean }> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/world/datapacks/reload`);
  }

  // Backups
  listBackups(id: string): Promise<{ backups: BackupRecord[] }> {
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}/backups`);
  }
  createBackup(id: string, label?: string): Promise<BackupRecord> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/backups`, { label });
  }
  restoreBackup(id: string, backupId: string): Promise<{ restoredFiles: number }> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(backupId)}/restore`);
  }
  deleteBackup(id: string, backupId: string): Promise<void> {
    return this.request('DELETE', `/api/v1/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(backupId)}`);
  }
  getBackupDownloadUrl(id: string, backupId: string): string {
    return `${this.baseUrl}/api/v1/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(backupId)}/download`;
  }

  // Modrinth & Mods
  searchModrinth(query: string, opts?: { loader?: string; mcVersion?: string; limit?: number }): Promise<{ hits: ModrinthSearchHit[]; total_hits: number }> {
    const params = new URLSearchParams({ q: query });
    if (opts?.loader) params.set('loader', opts.loader);
    if (opts?.mcVersion) params.set('mcVersion', opts.mcVersion);
    if (opts?.limit) params.set('limit', String(opts.limit));
    return this.request('GET', `/api/v1/modrinth/search?${params.toString()}`);
  }
  getModrinthVersions(projectId: string, opts?: { loader?: string; mcVersion?: string }): Promise<{ versions: ModrinthVersion[] }> {
    const params = new URLSearchParams();
    if (opts?.loader) params.set('loader', opts.loader);
    if (opts?.mcVersion) params.set('mcVersion', opts.mcVersion);
    const qs = params.toString();
    return this.request('GET', `/api/v1/modrinth/projects/${encodeURIComponent(projectId)}/versions${qs ? `?${qs}` : ''}`);
  }
  listInstalledMods(id: string): Promise<{ mods: InstalledModEntry[] }> {
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}/mods`);
  }
  installMod(id: string, versionId: string): Promise<{ filename: string; size: number; versionId: string }> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/mods/install`, { versionId });
  }
  toggleMod(id: string, filename: string): Promise<{ filename: string; enabled: boolean }> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/mods/${encodeURIComponent(filename)}/toggle`);
  }
  deleteMod(id: string, filename: string): Promise<void> {
    return this.request('DELETE', `/api/v1/servers/${encodeURIComponent(id)}/mods/${encodeURIComponent(filename)}`);
  }

  // Schedules & Wake-on-Join
  listSchedules(id: string): Promise<{ schedules: ScheduleRecord[] }> {
    return this.request('GET', `/api/v1/servers/${encodeURIComponent(id)}/schedules`);
  }
  createSchedule(id: string, input: { cron: string; action: ScheduleAction; payload?: string | null; enabled?: boolean }): Promise<ScheduleRecord> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/schedules`, input);
  }
  updateSchedule(id: string, scheduleId: string, patch: { cron?: string; action?: ScheduleAction; payload?: string | null; enabled?: boolean }): Promise<ScheduleRecord> {
    return this.request('PATCH', `/api/v1/servers/${encodeURIComponent(id)}/schedules/${encodeURIComponent(scheduleId)}`, patch);
  }
  deleteSchedule(id: string, scheduleId: string): Promise<void> {
    return this.request('DELETE', `/api/v1/servers/${encodeURIComponent(id)}/schedules/${encodeURIComponent(scheduleId)}`);
  }
  setWakeProxy(id: string, enabled: boolean): Promise<{ serverId: string; enabled: boolean; port: number }> {
    return this.request('POST', `/api/v1/servers/${encodeURIComponent(id)}/wake-proxy`, { enabled });
  }
}
