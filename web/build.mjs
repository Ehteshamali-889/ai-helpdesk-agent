// `next build` only works with NODE_ENV=production. Some hosts, such as the AI Studio preview,
// set NODE_ENV=development, so it is set here in a way that works on Windows and Linux.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
const { status } = spawnSync(process.execPath, [next, 'build'], {
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'production' }
});
process.exit(status ?? 1);
