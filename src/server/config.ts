import path from 'node:path';

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  webDir: string;
}

/** The app folder is the parent of both `src/server` and `dist/server`. */
const APP_ROOT = path.resolve(import.meta.dirname, '..', '..');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = Number(env['SHOTLAB_PORT'] ?? 4780);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error('SHOTLAB_PORT must be a port number between 0 and 65535');
  }
  return {
    host: '127.0.0.1',
    port,
    dataDir: path.resolve(env['SHOTLAB_DATA'] ?? path.join(APP_ROOT, 'data')),
    webDir: path.join(APP_ROOT, 'dist', 'web'),
  };
}
