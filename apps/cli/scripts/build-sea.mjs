import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';

const cliDir = path.resolve(import.meta.dirname, '..');
const distDir = path.join(cliDir, 'dist');
const bundlePath = path.join(distDir, 'cli-sea.cjs');
const blobPath = path.join(distDir, 'sea-prep.blob');
const exeName = process.platform === 'win32' ? 'talos.exe' : 'talos';
const outExe = path.join(distDir, exeName);

fs.mkdirSync(distDir, { recursive: true });

console.log('1/4 Bundling cli into single CommonJS file with esbuild...');
await esbuild.build({
  entryPoints: [path.join(cliDir, 'src', 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: bundlePath,
  define: {
    'import.meta.dirname': '__dirname',
  },
});

console.log('2/4 Generating Node SEA preparation blob...');
execFileSync(process.execPath, ['--experimental-sea-config', path.join(cliDir, 'sea-config.json')], {
  cwd: cliDir,
  stdio: 'inherit',
});

console.log(`3/4 Copying Node binary to ${outExe}...`);
fs.copyFileSync(process.execPath, outExe);

console.log('4/4 Injecting SEA blob with postject...');
const rootPostject = path.resolve(cliDir, '..', '..', 'node_modules', '.bin', process.platform === 'win32' ? 'postject.cmd' : 'postject');
const localPostject = path.resolve(cliDir, 'node_modules', '.bin', process.platform === 'win32' ? 'postject.cmd' : 'postject');
const bin = fs.existsSync(rootPostject) ? rootPostject : localPostject;

const postjectArgs = [
  outExe,
  'NODE_SEA_BLOB',
  blobPath,
  '--sentinel-fuse',
  'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
];
if (process.platform === 'darwin') {
  postjectArgs.push('--macho-segment-name', 'NODE_SEA');
}

execFileSync(bin, postjectArgs, {
  cwd: cliDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

console.log(`Done! Built standalone executable: ${outExe}`);
