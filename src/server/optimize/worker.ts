/** Runs one settings search in its own thread; the search starts calculation threads of its own. */
import { availableParallelism } from 'node:os';
import { parentPort, workerData } from 'node:worker_threads';
import type { OptimizeRequest } from '../../shared/optimize.ts';
import { UserError, errorMessage } from '../errors.ts';
import type { JobInput, JobMessage, StopMessage } from '../jobs/manager.ts';
import { createEnvironment } from '../runs/environment.ts';
import { copyPrepared } from './evaluate.ts';
import type { EvaluatorInput } from './evaluator.ts';
import { executeOptimization } from './execute.ts';
import type { OptimizePatch } from './manager.ts';
import { workerPool } from './pool.ts';
import { OptimizeStore } from './store.ts';

type WorkerInput = JobInput<OptimizeRequest> & { evaluatorUrl: string };

const PROGRESS_INTERVAL_MS = 150;
const MAX_THREADS = 12;
/** Decoded trades kept in memory by all calculation threads together. */
const TRADE_MEMORY = 48_000_000;

async function main(input: WorkerInput, post: (message: JobMessage<OptimizePatch>) => void) {
  let stop = false;
  parentPort?.on('message', (message: StopMessage) => {
    if (message.type === 'stop') stop = true;
  });
  let lastPost = 0;
  let lastStage = '';
  try {
    const result = await executeOptimization({
      ...input,
      environment: createEnvironment(input.dataDir),
      shouldStop: () => stop,
      onProgress: (progress) => {
        const now = Date.now();
        if (progress.stage === lastStage && now - lastPost < PROGRESS_INTERVAL_MS) return;
        lastPost = now;
        lastStage = progress.stage;
        post({ type: 'progress', progress });
      },
      createPool: async (setup) => {
        const size = Math.max(
          1,
          Math.min(availableParallelism() - 1, MAX_THREADS, input.request.maxVariants),
        );
        const data: EvaluatorInput = {
          dataDir: input.dataDir,
          request: input.request.base,
          from: input.from,
          to: input.to,
          splitAt: setup.splitAt,
          prepared: await copyPrepared(setup.prepared, setup.hours),
          tradeMemory: Math.floor(TRADE_MEMORY / size),
        };
        return workerPool(new URL(input.evaluatorUrl), size, data, setup.need);
      },
    });
    await new OptimizeStore(input.dataDir).saveResult(input.id, result);
    const [best] = result.variants;
    post({
      type: 'done',
      patch: { best: best?.eligible ? best : null, baseline: result.baseline },
    });
  } catch (error) {
    post({ type: 'failed', error: errorMessage(error), expected: error instanceof UserError });
  }
}

const port = parentPort;
if (port) await main(workerData as WorkerInput, (message) => port.postMessage(message));
