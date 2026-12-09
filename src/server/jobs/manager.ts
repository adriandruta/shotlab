import { Worker } from 'node:worker_threads';
import type { RunProgress, RunStatus, TimeRange } from '../../shared/types.ts';
import { UserError, errorMessage } from '../errors.ts';
import { resolveRange } from '../runs/range.ts';
import { newJobId, type JobStore } from './store.ts';

const MAX_QUEUED = 20;
const WORKER_MEMORY_MB = 6144;

export interface JobRecord<TRequest> {
  id: string;
  createdAt: number;
  finishedAt: number | null;
  status: RunStatus;
  from: number;
  to: number;
  request: TRequest;
  progress: RunProgress;
  error: string | null;
}

/** What a job's worker thread receives. */
export interface JobInput<TRequest> {
  id: string;
  dataDir: string;
  request: TRequest;
  from: number;
  to: number;
  now: number;
}

/** What a job's worker thread reports; `done` carries the fields to add to the record. */
export type JobMessage<TPatch> =
  | { type: 'progress'; progress: RunProgress }
  | { type: 'done'; patch: TPatch }
  | { type: 'failed'; error: string; expected: boolean };

/** Sent to a running worker to end it early but keep what it has found. */
export interface StopMessage {
  type: 'stop';
}

/**
 * Lets one job run at a time across all managers, because all jobs share the request limits of
 * the exchanges. Whoever leaves wakes the others.
 */
export class Gate {
  private holder: object | null = null;
  private readonly listeners: (() => void)[] = [];

  get busy(): boolean {
    return this.holder !== null;
  }

  tryEnter(owner: object): boolean {
    if (this.holder && this.holder !== owner) return false;
    this.holder = owner;
    return true;
  }

  leave(owner: object): void {
    if (this.holder !== owner) return;
    this.holder = null;
    for (const listener of this.listeners) {
      listener();
      if (this.holder) break;
    }
  }

  onFree(listener: () => void): void {
    this.listeners.push(listener);
  }
}

export interface JobTexts {
  /** "This test does not exist" */
  notFound: string;
  noResult: string;
  notRunning: string;
  tooMany: string;
  closedEarly: string;
  waiting: string;
  outOfMemory: string;
  /** Used in the server log: "Test" */
  logName: string;
}

export interface JobKind<TRequest, TRecord extends JobRecord<TRequest>, TResult, TPatch> {
  store: JobStore<TRecord, TResult>;
  workerUrl: URL;
  /** More data for the worker thread besides the job itself. */
  workerData?: Record<string, unknown>;
  /** Adds the fields of this kind of job that are empty until it is done. */
  complete: (record: JobRecord<TRequest>) => TRecord;
  texts: JobTexts;
  /** Kept with the patch type so that both sides of the worker agree on it. */
  applyPatch: (record: TRecord, patch: TPatch) => void;
}

interface ActiveJob<TRecord> {
  record: TRecord;
  worker: Worker;
}

/** Queues jobs, runs each in a worker thread and keeps their records. */
export class JobManager<
  TRequest extends { range: TimeRange } | { base: { range: TimeRange } },
  TRecord extends JobRecord<TRequest>,
  TResult,
  TPatch,
> {
  private readonly kind: JobKind<TRequest, TRecord, TResult, TPatch>;
  private readonly dataDir: string;
  private readonly gate: Gate;
  private readonly records = new Map<string, TRecord>();
  private readonly queue: TRecord[] = [];
  private active: ActiveJob<TRecord> | null = null;
  private closed = false;

  protected constructor(
    dataDir: string,
    kind: JobKind<TRequest, TRecord, TResult, TPatch>,
    gate: Gate,
  ) {
    this.dataDir = dataDir;
    this.kind = kind;
    this.gate = gate;
    gate.onFree(() => this.startNext());
  }

  /** Marks jobs that were interrupted by closing the app. */
  protected async load(): Promise<void> {
    for (const record of await this.kind.store.loadAll()) {
      if (record.status === 'queued' || record.status === 'running') {
        record.status = 'failed';
        record.error = this.kind.texts.closedEarly;
        record.finishedAt = Date.now();
        await this.kind.store.saveRecord(record);
      }
      this.records.set(record.id, record);
    }
  }

  get isBusy(): boolean {
    return this.active !== null || this.queue.length > 0;
  }

  list(): TRecord[] {
    return [...this.records.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id: string): TRecord {
    const record = this.records.get(id);
    if (!record) throw new UserError(this.kind.texts.notFound, 404);
    return record;
  }

  async result(id: string): Promise<TResult> {
    this.get(id);
    const result = await this.kind.store.loadResult(id);
    if (!result) throw new UserError(this.kind.texts.noResult, 404);
    return result;
  }

  async start(request: TRequest, now = Date.now()): Promise<TRecord> {
    if (this.queue.length >= MAX_QUEUED) throw new UserError(this.kind.texts.tooMany, 429);
    const range = 'base' in request ? request.base.range : request.range;
    const record = this.kind.complete({
      id: newJobId(now),
      createdAt: now,
      finishedAt: null,
      status: 'queued',
      ...resolveRange(range, now),
      request,
      progress: { stage: 'Waiting', detail: this.kind.texts.waiting, fraction: 0 },
      error: null,
    });
    await this.kind.store.saveRecord(record);
    this.records.set(record.id, record);
    this.queue.push(record);
    this.startNext();
    return record;
  }

  async cancel(id: string): Promise<TRecord> {
    const record = this.get(id);
    const position = this.queue.indexOf(record);
    if (position >= 0) {
      this.queue.splice(position, 1);
    } else if (this.active?.record === record) {
      const { worker } = this.active;
      this.active = null;
      await worker.terminate();
      this.gate.leave(this);
    } else {
      throw new UserError(this.kind.texts.notRunning, 409);
    }
    await this.finish(record, 'cancelled', null);
    return record;
  }

  /** Asks a running job to finish early with what it has; a waiting one is cancelled. */
  async stop(id: string): Promise<TRecord> {
    const record = this.get(id);
    if (this.active?.record !== record) return this.cancel(id);
    this.active.worker.postMessage({ type: 'stop' } satisfies StopMessage);
    record.progress = { ...record.progress, detail: 'Finishing with the results so far' };
    return record;
  }

  async remove(id: string): Promise<void> {
    const { status } = this.get(id);
    if (status === 'queued' || status === 'running') await this.cancel(id);
    this.records.delete(id);
    await this.kind.store.remove(id);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.queue.length = 0;
    const { active } = this;
    this.active = null;
    await active?.worker.terminate();
    this.gate.leave(this);
  }

  private startNext(): void {
    if (this.active || this.closed || this.queue.length === 0) return;
    if (!this.gate.tryEnter(this)) return;
    const record = this.queue.shift()!;
    record.status = 'running';
    record.progress = { stage: 'Starting', detail: '', fraction: 0 };
    const { id, request, from, to } = record;
    const input: JobInput<TRequest> = {
      id,
      request,
      from,
      to,
      dataDir: this.dataDir,
      now: Date.now(),
    };
    const worker = new Worker(this.kind.workerUrl, {
      workerData: { ...this.kind.workerData, ...input },
      resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY_MB },
    });
    this.active = { record, worker };
    this.watch(this.active);
  }

  private watch(job: ActiveJob<TRecord>): void {
    const { record, worker } = job;
    /** Ignores everything a worker still sends after it was cancelled or has reported back. */
    const settle = (status: 'done' | 'failed', error: string | null) => {
      if (this.active !== job) return;
      this.active = null;
      void worker.terminate();
      void this.finish(record, status, error).finally(() => this.gate.leave(this));
    };
    worker.on('message', (message: JobMessage<TPatch>) => {
      if (this.active !== job) return;
      if (message.type === 'progress') {
        // A stop that was asked for stays visible until the worker is done.
        const stopping = record.progress.detail.startsWith('Finishing');
        record.progress = stopping
          ? { ...message.progress, detail: record.progress.detail }
          : message.progress;
      } else if (message.type === 'done') {
        this.kind.applyPatch(record, message.patch);
        settle('done', null);
      } else {
        if (!message.expected) {
          console.error(`${this.kind.texts.logName} ${record.id} failed: ${message.error}`);
        }
        settle('failed', message.error);
      }
    });
    worker.on('error', (error) => {
      const outOfMemory = (error as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY';
      settle('failed', outOfMemory ? this.kind.texts.outOfMemory : errorMessage(error));
    });
    worker.on('exit', () => settle('failed', 'The calculation stopped unexpectedly'));
  }

  private async finish(
    record: TRecord,
    status: 'done' | 'failed' | 'cancelled',
    error: string | null,
  ): Promise<void> {
    record.status = status;
    record.error = error;
    record.finishedAt = Date.now();
    if (status === 'done') record.progress = { stage: 'Done', detail: '', fraction: 1 };
    try {
      if (this.records.has(record.id)) await this.kind.store.saveRecord(record);
    } catch (problem) {
      console.error(
        `${this.kind.texts.logName} ${record.id} could not be saved: ${errorMessage(problem)}`,
      );
    }
    if (status !== 'done' && status !== 'failed') this.startNext();
  }
}
