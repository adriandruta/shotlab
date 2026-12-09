/** Starts the API server (restarting on changes) and the Vite development server. */
import { spawn } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const commands = [
  [
    '--watch-path=src/server',
    '--watch-path=src/engine',
    '--watch-path=src/shared',
    'src/server/index.ts',
  ],
  ['node_modules/vite/bin/vite.js'],
];
const children = commands.map((args) =>
  spawn(process.execPath, args, { cwd: root, stdio: 'inherit' }),
);

const stop = () => children.forEach((child) => child.kill());
for (const child of children) child.on('exit', stop);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
