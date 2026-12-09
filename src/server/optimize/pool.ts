/** Evaluates variants on several worker threads at once. */
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import type { Parts } from '../../engine/search.ts';
import type { Strategy } from '../../shared/strategy.ts';
import { errorMessage } from '../errors.ts';
import { evaluateStrategy, type VariantContext } from './evaluate.ts';

export interface EvaluatorPool {
  readonly size: number;
  evaluate(strategy: Strategy): Promise<Parts>;
  close(): Promise<void>;
}

/** A thread asks for trades that are not on disk yet; the answer says whether there are none. */
export interface TradeNeed {
  symbol: string;
  from: number;
  to: number;
  fetchTo: number;
}

export type ToEvaluator =
  | { type: 'evaluate'; id: number; strategy: Strategy }
  | { type: 'ready'; id: number; missing: boolean; error?: string };

export type FromEvaluator =
  | { type: 'result'; id: number; parts: Parts }
  | { type: 'error'; id: number; error: string }
  | ({ type: 'need'; id: number } & TradeNeed);

const EVALUATOR_MEMORY_MB = 3072;

interface Task {
  strategy: Strategy;
  resolve: (parts: Parts) => void;
  reject: (error: Error) => void;
}

export async function workerPool(
  url: URL,
  size: number,
  workerData: unknown,
  onNeed: (need: TradeNeed) => Promise<boolean>,
): Promise<EvaluatorPool> {
  const queue: Task[] = [];
  const running = new Map<number, Task>();
  const idle: Worker[] = [];
  let nextId = 0;
  let broken: Error | null = null;
  let closing = false;

  const fail = (error: Error) => {
    if (closing || broken) return;
    broken = error;
    for (const task of [...running.values(), ...queue]) task.reject(error);
    running.clear();
    queue.length = 0;
  };

  const dispatch = () => {
    while (idle.length > 0 && queue.length > 0) {
      const worker = idle.pop()!;
      const task = queue.shift()!;
      const id = nextId++;
      running.set(id, task);
      owner.set(id, worker);
      worker.postMessage({ type: 'evaluate', id, strategy: task.strategy } satisfies ToEvaluator);
    }
  };

  const owner = new Map<number, Worker>();
  const startWorker = () => {
    const worker = new Worker(url, {
      workerData,
      resourceLimits: { maxOldGenerationSizeMb: EVALUATOR_MEMORY_MB },
    });
    worker.on('message', (message: FromEvaluator) => {
      if (message.type === 'need') {
        const { id, symbol, from, to, fetchTo } = message;
        onNeed({ symbol, from, to, fetchTo }).then(
          (missing) => worker.postMessage({ type: 'ready', id, missing } satisfies ToEvaluator),
          (error: unknown) =>
            worker.postMessage({
              type: 'ready',
              id,
              missing: false,
              error: errorMessage(error),
            } satisfies ToEvaluator),
        );
        return;
      }
      const task = running.get(message.id);
      if (!task) return;
      running.delete(message.id);
      owner.delete(message.id);
      if (message.type === 'result') task.resolve(message.parts);
      else task.reject(new Error(message.error));
      idle.push(worker);
      dispatch();
    });
    worker.on('error', (error) => {
      const outOfMemory = (error as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY';
      fail(
        outOfMemory
          ? new Error('The search needs too much memory: choose fewer markets or a shorter period')
          : new Error(errorMessage(error)),
      );
    });
    worker.on('exit', () => fail(new Error('A calculation thread stopped unexpectedly')));
    idle.push(worker);
    return worker;
  };

  // One after another: starting many threads at the same moment is the riskiest part.
  const workers: Worker[] = [];
  try {
    for (let i = 0; i < size; i++) {
      const worker = startWorker();
      workers.push(worker);
      await once(worker, 'online');
    }
  } catch (error) {
    closing = true;
    await Promise.all(workers.map((worker) => worker.terminate()));
    throw new Error(`The calculation threads could not start: ${errorMessage(error)}`, {
      cause: error,
    });
  }

  return {
    size,
    evaluate(strategy) {
      if (broken) return Promise.reject(broken);
      return new Promise((resolve, reject) => {
        queue.push({ strategy, resolve, reject });
        dispatch();
      });
    },
    async close() {
      closing = true;
      await Promise.all(workers.map((worker) => worker.terminate()));
    },
  };
}

/** Evaluates in this thread; used by the tests and wherever threads are not worth it. */
export function localPool(context: VariantContext, size = 1): EvaluatorPool {
  return {
    size,
    evaluate: (strategy) => evaluateStrategy(context, strategy),
    close: async () => undefined,
  };
}
