import { RunRequestSchema, type RunRecord, type RunResult } from '../../shared/types.ts';
import { JobStore } from '../jobs/store.ts';

export { newJobId as newRunId } from '../jobs/store.ts';

/** Tests on disk, in data/runs. */
export class RunStore extends JobStore<RunRecord, RunResult> {
  constructor(dataDir: string) {
    super({
      dataDir,
      folder: 'runs',
      recordFile: 'run.json',
      parse: (record) => ({ ...record, request: RunRequestSchema.parse(record.request) }),
      notFound: 'This test does not exist',
    });
  }
}
