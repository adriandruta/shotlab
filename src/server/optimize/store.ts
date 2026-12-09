import {
  OptimizeRequestSchema,
  type OptimizeRecord,
  type OptimizeResult,
} from '../../shared/optimize.ts';
import { JobStore } from '../jobs/store.ts';

/** Searches on disk, in data/searches. */
export class OptimizeStore extends JobStore<OptimizeRecord, OptimizeResult> {
  constructor(dataDir: string) {
    super({
      dataDir,
      folder: 'searches',
      recordFile: 'search.json',
      parse: (record) => ({ ...record, request: OptimizeRequestSchema.parse(record.request) }),
      notFound: 'This search does not exist',
    });
  }
}
