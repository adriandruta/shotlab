/** Runs one simulation in its own thread, so the interface stays responsive. */
import { parentPort, workerData } from 'node:worker_threads';
import type { RunRequest } from '../../shared/types.ts';
import { UserError, errorMessage } from '../errors.ts';
import type { JobInput, JobMessage } from '../jobs/manager.ts';
import { createEnvironment } from './environment.ts';
import { executeRun } from './execute.ts';
import type { RunPatch } from './manager.ts';
import { RunStore } from './store.ts';

type WorkerInput = JobInput<RunRequest>;
type WorkerMessage = JobMessage<RunPatch>;

const PROGRESS_INTERVAL_MS = 150;

async function main(input: WorkerInput, post: (message: WorkerMessage) => void): Promise<void> {
  let lastPost = 0;
  let lastStage = '';
  try {
    const result = await executeRun({
      ...input,
      environment: createEnvironment(input.dataDir),
      onProgress: (progress) => {
        const now = Date.now();
        if (progress.stage === lastStage && now - lastPost < PROGRESS_INTERVAL_MS) return;
        lastPost = now;
        lastStage = progress.stage;
        post({ type: 'progress', progress });
      },
    });
    await new RunStore(input.dataDir).saveResult(input.id, result);
    post({ type: 'done', patch: { summary: result.summary } });
  } catch (error) {
    post({ type: 'failed', error: errorMessage(error), expected: error instanceof UserError });
  }
}

const port = parentPort;
if (port) await main(workerData as WorkerInput, (message) => port.postMessage(message));
