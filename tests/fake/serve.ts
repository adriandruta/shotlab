/** Starts the built app with an empty data folder of its own; run `npm run build` first. */
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dataDir = path.join(tmpdir(), 'shotlab-e2e');
rmSync(dataDir, { recursive: true, force: true });
process.env['SHOTLAB_DATA'] = dataDir;
await import(new URL('../../dist/server/index.js', import.meta.url).href);
