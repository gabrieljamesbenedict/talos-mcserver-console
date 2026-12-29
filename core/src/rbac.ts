import type { Role } from './wsHub.js';

export const ROLE_RANK: Record<Role, number> = {
  player: 1,
  moderator: 2,
  admin: 3,
};

export interface AuthContext {
  isLocal: boolean;
  deviceId: string;
  role: Role;
}

export function isPublicRoute(method: string, path: string): boolean {
  if (method === 'GET' && path === '/api/v1/info') return true;
  if (method === 'POST' && path === '/api/v1/pair/claim') return true;
  return false;
}

export function getRequiredRole(method: string, path: string): Role {
  // Player-accessible reads
  if (method === 'GET' && (path === '/api/v1/servers' || /^\/api\/v1\/servers\/[^/]+$/.test(path))) {
    return 'player';
  }
  // Player-accessible power route (fine-grained action/state check happens in handler)
  if (method === 'POST' && /^\/api\/v1\/servers\/[^/]+\/power$/.test(path)) {
    return 'player';
  }
  // Moderator routes
  if (method === 'POST' && /^\/api\/v1\/servers\/[^/]+\/command$/.test(path)) {
    return 'moderator';
  }
  if (method === 'GET' && /^\/api\/v1\/servers\/[^/]+\/logs$/.test(path)) {
    return 'moderator';
  }
  if (/^\/api\/v1\/servers\/[^/]+\/players/.test(path)) {
    // Moderator cannot modify ops
    if (method !== 'GET' && /\/players\/ops(\/|$)/.test(path)) {
      return 'admin';
    }
    return 'moderator';
  }
  // Everything else is admin-only
  return 'admin';
}

export function hasRole(actual: Role, required: Role): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}
