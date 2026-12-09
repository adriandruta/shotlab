import type {
  OptimizeRecord,
  OptimizeRequest,
  OptimizeResult,
  Variant,
} from '../../shared/optimize.ts';
import { Gate, JobManager } from '../jobs/manager.ts';
import { OptimizeStore } from './store.ts';

export interface OptimizePatch {
  best: Variant | null;
  baseline: Variant;
}

export interface OptimizeWorkers {
  /** The thread that runs a search. */
  search: URL;
  /** The calculation threads a search starts. */
  evaluator: URL;
}

/** Settings searches; they wait for each other and for tests. */
export class OptimizeManager extends JobManager<
  OptimizeRequest,
  OptimizeRecord,
  OptimizeResult,
  OptimizePatch
> {
  static async open(
    dataDir: string,
    workers: OptimizeWorkers,
    gate: Gate,
  ): Promise<OptimizeManager> {
    const manager = new OptimizeManager(
      dataDir,
      {
        store: new OptimizeStore(dataDir),
        workerUrl: workers.search,
        workerData: { evaluatorUrl: workers.evaluator.href },
        complete: (record) => ({ ...record, best: null, baseline: null }),
        applyPatch: (record, patch) => {
          record.best = patch.best;
          record.baseline = patch.baseline;
        },
        texts: {
          notFound: 'This search does not exist',
          noResult: 'This search has no results',
          notRunning: 'This search is not running',
          tooMany: 'Too many searches are waiting; let some finish first',
          closedEarly: 'The app was closed before this search finished',
          waiting: 'Another test or search is running',
          outOfMemory: 'The search needs too much memory: choose fewer markets or a shorter period',
          logName: 'Search',
        },
      },
      gate,
    );
    await manager.load();
    return manager;
  }
}
