import { spawnSync } from 'node:child_process';
import path from 'node:path';

/** Before the tests, with the server already up: the data of the tests of SinfonIA Mobile. */
export default function setup() {
  const done = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/e2e/mobile-seed.ts'], {
    cwd: path.resolve('..'),
    stdio: 'inherit',
  });
  if (done.status !== 0) throw new Error('Test data of SinfonIA Mobile not created');
}
