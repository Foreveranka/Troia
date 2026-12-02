// Public runtime only. Transfer server secrets separately, never in this archive.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const output = resolve(root, '.deploy/backend-release');
rmSync(output, { recursive: true, force: true });
execFileSync('pnpm', ['--filter', '@troia/composition', 'deploy', '--legacy', '--prod', output], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, CI: 'true' },
});
cpSync(resolve(root, 'ops'), resolve(output, 'ops'), { recursive: true });
mkdirSync(resolve(output, 'scripts'), { recursive: true });
cpSync(
  resolve(root, 'scripts/recover-writer-lock.mjs'),
  resolve(output, 'scripts/recover-writer-lock.mjs'),
);
cpSync(resolve(root, 'deployment.testnet.json'), resolve(output, 'deployment.testnet.json'));
// Bundle the bounded HareLink worker with production-safe package paths (no credentials).
for (const name of ['test-harelink.mjs', 'harelink-testnet-lib.mjs']) {
  const content = readFileSync(resolve(root, 'scripts', name), 'utf8')
    .replaceAll('../packages/composition/package.json', '../package.json')
    .replaceAll('../packages/composition/dist/', '../dist/')
    .replaceAll('../packages/core/dist/', '../node_modules/@troia/core/dist/')
    .replaceAll('../packages/stellar-client/dist/', '../node_modules/@troia/stellar-client/dist/');
  writeFileSync(resolve(output, 'scripts', name), content);
}

for (const name of readdirSync(output))
  if (name.startsWith('.env')) throw Error('Environment file in release');
// Keep dependency src directories: urijs and other runtime packages import them.
execFileSync(
  'tar',
  ['--no-xattrs', '-czf', resolve(root, '.deploy/backend-release.tar.gz'), '-C', output, '.'],
  { stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } },
);
console.log('Staged .deploy/backend-release.tar.gz (no environment file).');
