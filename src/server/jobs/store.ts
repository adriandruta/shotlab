import { randomBytes } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';
import { UserError } from '../errors.ts';
import { readOptional, writeAtomic } from '../store/files.ts';

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);

const ID_PATTERN = /^\d{14}-[0-9a-f]{8}$/;

export function newJobId(now: number): string {
  const stamp = new Date(now).toISOString().replace(/\D/g, '').slice(0, 14);
  return `${stamp}-${randomBytes(4).toString('hex')}`;
}

export interface JobStoreOptions<TRecord> {
  dataDir: string;
  /** Folder below the data folder, e.g. "runs". */
  folder: string;
  /** Name of the record file in each job's folder, e.g. "run.json". */
  recordFile: string;
  /** Checks a record read from disk; throws if it is outdated or damaged. */
  parse: (record: TRecord) => TRecord;
  /** "This test does not exist" */
  notFound: string;
}

/** Jobs on disk: one folder each with the record and, compressed, the result. */
export class JobStore<TRecord extends { id: string }, TResult> {
  private readonly root: string;
  private readonly options: JobStoreOptions<TRecord>;

  constructor(options: JobStoreOptions<TRecord>) {
    this.options = options;
    this.root = path.join(options.dataDir, options.folder);
  }

  /** Rejecting anything but our own ids also keeps requests inside the folder. */
  private dir(id: string): string {
    if (!ID_PATTERN.test(id)) throw new UserError(this.options.notFound, 404);
    return path.join(this.root, id);
  }

  async loadAll(): Promise<TRecord[]> {
    const names = await readdir(this.root).catch(() => []);
    const records = await Promise.all(
      names.filter((name) => ID_PATTERN.test(name)).map((name) => this.loadRecord(name)),
    );
    return records.filter((record) => record !== null);
  }

  /** One damaged or outdated file must not hide the other jobs. */
  private async loadRecord(id: string): Promise<TRecord | null> {
    const content = await readOptional(path.join(this.dir(id), this.options.recordFile));
    if (!content) return null;
    try {
      const record = JSON.parse(content.toString('utf8')) as TRecord;
      return { ...this.options.parse(record), id };
    } catch {
      return null;
    }
  }

  async saveRecord(record: TRecord): Promise<void> {
    const file = path.join(this.dir(record.id), this.options.recordFile);
    await writeAtomic(file, JSON.stringify(record));
  }

  async saveResult(id: string, result: TResult): Promise<void> {
    const data = await compress(Buffer.from(JSON.stringify(result)));
    await writeAtomic(path.join(this.dir(id), 'result.json.zst'), data);
  }

  async loadResult(id: string): Promise<TResult | null> {
    const content = await readOptional(path.join(this.dir(id), 'result.json.zst'));
    if (!content) return null;
    return JSON.parse((await decompress(content)).toString('utf8')) as TResult;
  }

  async remove(id: string): Promise<void> {
    await rm(this.dir(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
