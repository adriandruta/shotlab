import type { RunRecord, RunRequest, RunResult, RunSummary } from '../../shared/types.ts';
import { Gate, JobManager } from '../jobs/manager.ts';
import { RunStore } from './store.ts';

export interface RunPatch {
  summary: RunSummary;
}

/** Single tests; they wait for each other and for searches. */
export class RunManager extends JobManager<RunRequest, RunRecord, RunResult, RunPatch> {
  static async open(dataDir: string, workerUrl: URL, gate = new Gate()): Promise<RunManager> {
    const manager = new RunManager(
      dataDir,
      {
        store: new RunStore(dataDir),
        workerUrl,
        complete: (record) => ({ ...record, summary: null }),
        applyPatch: (record, patch) => void (record.summary = patch.summary),
        texts: {
          notFound: 'This test does not exist',
          noResult: 'This test has no results',
          notRunning: 'This test is not running',
          tooMany: 'Too many tests are waiting; let some finish first',
          closedEarly: 'The app was closed before this test finished',
          waiting: 'Another test is running',
          outOfMemory: 'The test needs too much memory: choose fewer markets or a shorter period',
          logName: 'Test',
        },
      },
      gate,
    );
    await manager.load();
    return manager;
  }
}
