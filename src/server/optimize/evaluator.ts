/** A calculation thread of a search: evaluates one variant at a time on the shared data. */
import { parentPort, workerData } from 'node:worker_threads';
import type { RunRequest } from '../../shared/types.ts';
import { errorMessage } from '../errors.ts';
import { READ_AHEAD } from '../runs/execute.ts';
import { createEnvironment } from '../runs/environment.ts';
import { evaluateStrategy, restorePrepared, type PreparedCopy } from './evaluate.ts';
import type { FromEvaluator, ToEvaluator, TradeNeed } from './pool.ts';

export interface EvaluatorInput {
  dataDir: string;
  request: RunRequest;
  from: number;
  to: number;
  splitAt: number;
  prepared: PreparedCopy;
  /** Trades this thread may keep decoded in memory. */
  tradeMemory: number;
}

const port = parentPort;
if (port) {
  const input = workerData as EvaluatorInput;
  const post = (message: FromEvaluator) => port.postMessage(message);
  const prepared = restorePrepared(input.prepared);
  const { trades } = createEnvironment(input.dataDir, input.tradeMemory);
  const { source } = prepared;

  // Downloads go through the search's own thread, which keeps to the exchange's request limit.
  const waiting = new Map<number, (answer: { missing: boolean; error?: string }) => void>();
  let nextNeed = 0;
  const ask = (need: TradeNeed) =>
    new Promise<{ missing: boolean; error?: string }>((resolve) => {
      const id = nextNeed++;
      waiting.set(id, resolve);
      post({ type: 'need', id, ...need });
    });

  const loadTrades = async (symbol: string, from: number, to: number) => {
    if (!(await trades.isStored(source, symbol, from, to))) {
      const fetchTo = Math.min(input.to, from + READ_AHEAD);
      const answer = await ask({ symbol, from, to, fetchTo });
      if (answer.error) throw new Error(answer.error);
      if (answer.missing) return null;
      trades.invalidate(source, symbol, from);
    }
    return trades.load(source, symbol, from, to);
  };

  port.on('message', (message: ToEvaluator) => {
    if (message.type === 'ready') {
      const resolve = waiting.get(message.id);
      waiting.delete(message.id);
      resolve?.(message);
      return;
    }
    const context = { ...input, prepared, loadTrades };
    evaluateStrategy(context, message.strategy).then(
      (parts) => post({ type: 'result', id: message.id, parts }),
      (error: unknown) => post({ type: 'error', id: message.id, error: errorMessage(error) }),
    );
  });
}
