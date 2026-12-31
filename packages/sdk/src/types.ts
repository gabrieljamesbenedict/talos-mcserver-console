export type Role = 'player' | 'moderator' | 'admin';

export type SupportedLoader = 'vanilla' | 'paper' | 'fabric' | 'forge' | 'neoforge';

export type ServerState =
  | 'stopped'
  | 'downloading'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'restarting'
  | 'crashed'
  | 'creating'
  | 'updating';

export type PowerAction = 'start' | 'stop' | 'restart' | 'kill' | 'wake';

export interface CoreInfo {
  name?: string;
  version?: string;
  coreVersion?: string;
  apiVersion: string;
  platform?: string;
  isLocal?: boolean;
  lanEnabled?: boolean;
  dataDir?: string;
  javaCount?: number;
  uptimeSeconds?: number;
  javaRuntimes?: Array<{ path: string; version: string; major: number; vendor: string }>;
}

export interface JavaRuntimeInfo {
  path: string;
  version: string;
  major: number;
  vendor: string;
}

export interface LoaderVersionsResult {
  loader: SupportedLoader;
  versions: string[];
  latest: string | null;
  cachedAt: string;
}

export interface DirectoryListing {
  currentPath: string;
  parentPath: string | null;
  directories: Array<{ name: string; path: string }>;
}

export interface ActivityEvent {
  id: string;
  ts: string;
  time: string;
  kind: 'join' | 'leave' | 'death' | 'advancement';
  message: string;
  player?: string;
}

export interface CoreConfig {
  lanEnabled: boolean;
  lanPort: number;
  serveWebUi: boolean;
  upnpEnabled: boolean;
  autoCheckUpdates?: boolean;
  updateRepo?: string;
  restartRequired?: boolean;
}

export type UpdateStatus = 'up-to-date' | 'update-available' | 'no-releases' | 'error';

export interface UpdateAsset {
  name: string;
  url: string;
  size: number;
  contentType?: string;
  kind?: 'core' | 'desktop' | 'checksums' | 'other';
}

export interface UpdateInfo {
  status: UpdateStatus;
  currentVersion: string;
  latestVersion?: string;
  releaseName?: string;
  releaseUrl?: string;
  notes?: string;
  publishedAt?: string;
  assets: UpdateAsset[];
  matchedCoreAsset?: UpdateAsset | null;
  matchedDesktopAsset?: UpdateAsset | null;
  checksumAsset?: UpdateAsset | null;
  isDevMode: boolean;
  checkedAt: string;
  error?: string;
}

export interface UpdateApplyResult {
  ok: boolean;
  status: 'restarting' | 'up-to-date' | 'no-releases' | 'refused';
  message: string;
  targetVersion?: string;
  stagedFile?: string;
  sha256Verified?: boolean;
  scriptPath?: string;
}

export interface ServerSummary {
  id: string;
  name: string;
  loader: string;
  mcVersion: string;
  port: number;
  state: ServerState;
  ramMinMb?: number;
  ramMaxMb?: number;
  playersOnline?: number;
  playersMax?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface ServerDetail extends ServerSummary {
  directory: string;
  eulaAccepted?: boolean;
}

export interface CreateServerInput {
  name: string;
  loader: SupportedLoader;
  mcVersion: string;
  port?: number;
  ramMinMb?: number;
  ramMaxMb?: number;
  acceptEula?: boolean;
}

export interface ImportServerInput {
  name: string;
  directory: string;
  loader?: string;
  mcVersion?: string;
  port?: number;
}

export interface DeviceRecord {
  id: string;
  name?: string;
  role: Role;
  created_at?: string;
  last_seen_at?: string;
  revoked_at?: string | null;
}

export interface PairingStartResult {
  pin: string;
  sessionId?: string;
  role: Role;
  expiresAt: string;
}

export interface PairingClaimResult {
  token: string;
  deviceId: string;
  role: Role;
}

export interface PlayerLists {
  online?: string[];
  whitelist?: Array<{ name: string; uuid?: string }>;
  ops?: Array<{ name: string; uuid?: string; level?: number }>;
  bannedPlayers?: Array<{ name: string; reason?: string }>;
  bannedIps?: Array<{ ip: string; reason?: string }>;
}

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes?: number;
  modifiedAt?: string;
}

export interface BackupRecord {
  id: string;
  server_id: string;
  label: string | null;
  file_path: string;
  size_bytes: number;
  created_at: string;
}

export interface ModrinthSearchHit {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  downloads: number;
  icon_url?: string;
  categories?: string[];
  versions?: string[];
}

export interface ModrinthVersion {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  game_versions: string[];
  loaders: string[];
  files: Array<{ url: string; filename: string; primary: boolean; size: number }>;
}

export interface InstalledModEntry {
  filename: string;
  enabled: boolean;
  size: number;
  updatedAt: string;
}

export type ScheduleAction = 'start' | 'stop' | 'restart' | 'backup' | 'command' | 'sequence';

export interface SequenceStep {
  action: 'start' | 'stop' | 'restart' | 'backup' | 'command' | 'wait';
  payload?: string;
  label?: string;
  seconds?: number;
  continueOnError?: boolean;
}

export interface ScheduleRecord {
  id: string;
  server_id: string;
  cron: string;
  action: ScheduleAction;
  payload: string | null;
  enabled: number | boolean;
  last_run_at: string | null;
  created_at: string;
}

export interface StorageBreakdown {
  totalMb: number;
  worldMb: number;
  addonsMb: number;
  backupsMb: number;
  hostFreeMb: number | null;
}

export interface TelemetryHostInfo {
  cpuCores: number;
  totalRamMb: number;
}

export interface TelemetryPayload {
  cpuPercent: number | null;
  ramUsedMb: number | null;
  ramMaxMb: number | null;
  gpuPercent?: number | null;
  diskMb: number | null;
  uptimeSec: number | null;
  playersOnline: number;
  playersMax: number;
  tps: number | null;
  mspt?: number | null;
  pid?: number | null;
  storage?: StorageBreakdown | null;
  host?: TelemetryHostInfo;
}

export interface TelemetrySnapshotResponse {
  latest: TelemetryPayload | null;
  history: TelemetryPayload[];
  host: TelemetryHostInfo;
  pid: number | null;
  storage: StorageBreakdown | null;
}

export interface ConsoleLinePayload {
  seq?: number;
  level?: 'INFO' | 'WARN' | 'ERROR' | 'FATAL' | 'RAW' | string;
  text: string;
  ts?: string;
}

export interface ConsoleHistoryPayload {
  lines: ConsoleLinePayload[];
}

export interface ServerStatePayload {
  previousState?: ServerState;
  state: ServerState;
  reason?: string | null;
  exitCode?: number | null;
}

export interface ServerInstallPayload {
  serverId?: string;
  loader?: string;
  phase?: string;
  message?: string;
}

export interface PlayerEventPayload {
  action: 'join' | 'leave';
  player: string;
  uuid?: string | null;
  playersOnline: number;
}

export interface CrashDetectedPayload {
  exitCode: number;
  autoRestarting: boolean;
  attempt: number;
  diagnosis?: {
    code?: string;
    title?: string;
    message?: string;
    suggestion?: string;
  };
}

export type WsChannel = 'console' | 'telemetry' | 'state' | 'players' | 'alerts';

export interface WsMessage {
  type: string;
  serverId?: string | null;
  ts?: string;
  payload?: unknown;
  [key: string]: unknown;
}

export type WorldDimensionId = 'overworld' | 'nether' | 'end';

export interface WorldDimension {
  id: WorldDimensionId;
  label: string;
  path: string;
  exists: boolean;
  sizeBytes: number;
  updatedAt: string | null;
}

export interface DatapackEntry {
  name: string;
  type: 'zip' | 'dir';
  sizeBytes: number;
  updatedAt: string;
}

export interface WorldInfo {
  levelName: string;
  seed: string;
  worldType: string;
  totalSizeBytes: number;
  dimensions: WorldDimension[];
  datapacks: DatapackEntry[];
}

export type GameruleCategory = 'World' | 'Gameplay' | 'Mobs' | 'Drops' | 'Players';

export interface GameruleDef {
  name: string;
  category: GameruleCategory;
  type: 'boolean' | 'integer';
  defaultValue: boolean | number;
  description: string;
}

export interface GamerulesResponse {
  running: boolean;
  gamerules: GameruleDef[];
}
