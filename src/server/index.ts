import { spawn } from 'node:child_process';
import { createApp, type WorkerUrls } from './app.ts';
import { loadConfig } from './config.ts';
import { errorMessage } from './errors.ts';

/** In the bundled build the workers sit next to this file; during development they are sources. */
const fromSources = import.meta.url.endsWith('.ts');
const workers: WorkerUrls = {
  run: new URL(fromSources ? './runs/worker.ts' : './worker.js', import.meta.url),
  search: new URL(fromSources ? './optimize/worker.ts' : './search.js', import.meta.url),
  evaluator: new URL(fromSources ? './optimize/evaluator.ts' : './evaluator.js', import.meta.url),
};

function openBrowser(url: string): void {
  const [command, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
  child.on('error', () => undefined); // The address is printed as well.
  child.unref();
}

async function isShotLab(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) });
    return ((await response.json()) as { app?: string }).app === 'shotlab';
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const open = process.argv.includes('--open');
  const address = `http://${config.host}:${config.port}`;

  // Starting twice must not lead to two servers working on the same data folder.
  if (config.port !== 0 && (await isShotLab(address))) {
    console.log(`ShotLab is already running at ${address}`);
    if (open) openBrowser(address);
    return;
  }

  const app = await createApp(config, workers);
  const url = await app.listen({ host: config.host, port: config.port });
  console.log(`ShotLab is running at ${url}`);
  console.log(`Data folder: ${config.dataDir}`);
  console.log('Keep this window open while you use it. Press Ctrl+C to stop.');
  if (open) openBrowser(url);

  let closing = false;
  const stop = () => {
    if (closing) return;
    closing = true;
    void app.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);
}

main().catch((error: unknown) => {
  const inUse = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
  console.error(
    inUse
      ? 'The port is used by another program. Set SHOTLAB_PORT to a free port and start again.'
      : `ShotLab could not start: ${errorMessage(error)}`,
  );
  process.exit(1);
});
