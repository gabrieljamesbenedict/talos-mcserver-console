import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from './config.js';

export function resolveJailedPath(serverDir: string, relativePath: string): string | null {
  const root = fs.realpathSync(serverDir);
  const cleaned = relativePath.replace(/^[/\\]+/, '');
  const candidate = path.resolve(root, cleaned);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    return null;
  }
  if (fs.existsSync(candidate)) {
    const real = fs.realpathSync(candidate);
    if (real !== root && !real.startsWith(root + path.sep)) {
      return null;
    }
    return real;
  }
  return candidate;
}

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes: number;
  modifiedAt: string;
}

export function listJailedDirectory(serverDir: string, relativePath = '/'): { ok: true; path: string; entries: FileEntry[] } | { ok: false; status: number; code: string; message: string } {
  const resolved = resolveJailedPath(serverDir, relativePath);
  if (!resolved) {
    return { ok: false, status: 403, code: 'PATH_TRAVERSAL_DENIED', message: 'Path escapes server directory' };
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Directory not found' };
  }
  const root = fs.realpathSync(serverDir);
  const entries: FileEntry[] = fs.readdirSync(resolved).map((name) => {
    const full = path.join(resolved, name);
    const stat = fs.statSync(full);
    return {
      name,
      path: '/' + path.relative(root, full).replace(/\\/g, '/'),
      isDirectory: stat.isDirectory(),
      sizeBytes: stat.size,
      modifiedAt: stat.mtime.toISOString(),
    };
  });
  return {
    ok: true,
    path: '/' + path.relative(root, resolved).replace(/\\/g, '/'),
    entries,
  };
}

export function readJailedTextFile(serverDir: string, relativePath: string): { ok: true; path: string; content: string; encoding: 'utf-8' } | { ok: false; status: number; code: string; message: string } {
  const resolved = resolveJailedPath(serverDir, relativePath);
  if (!resolved) {
    return { ok: false, status: 403, code: 'PATH_TRAVERSAL_DENIED', message: 'Path escapes server directory' };
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'File not found' };
  }
  return { ok: true, path: relativePath, content: fs.readFileSync(resolved, 'utf8'), encoding: 'utf-8' };
}

export function writeJailedTextFile(serverDir: string, relativePath: string, content: string): { ok: true; path: string } | { ok: false; status: number; code: string; message: string } {
  const resolved = resolveJailedPath(serverDir, relativePath);
  if (!resolved) {
    return { ok: false, status: 403, code: 'PATH_TRAVERSAL_DENIED', message: 'Path escapes server directory' };
  }
  atomicWriteFileSync(resolved, content);
  return { ok: true, path: relativePath };
}

export function deleteJailedPath(serverDir: string, relativePath: string): { ok: true } | { ok: false; status: number; code: string; message: string } {
  const root = fs.realpathSync(serverDir);
  const resolved = resolveJailedPath(serverDir, relativePath);
  if (!resolved) {
    return { ok: false, status: 403, code: 'PATH_TRAVERSAL_DENIED', message: 'Path escapes server directory' };
  }
  if (resolved === root) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Cannot delete server root directory' };
  }
  if (!fs.existsSync(resolved)) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Path not found' };
  }
  fs.rmSync(resolved, { recursive: true, force: true });
  return { ok: true };
}
