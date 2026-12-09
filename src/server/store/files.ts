import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';

export const TEMP_SUFFIX = '.tmp';

/** Windows briefly locks files that a virus scanner is reading. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw error;
      await sleep(50 * 2 ** attempt);
    }
  }
}

/** Readers never see a half-written file, even if the process is stopped. */
export async function writeAtomic(file: string, data: Uint8Array | string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}${TEMP_SUFFIX}`;
  try {
    await writeFile(temporary, data);
    await renameWithRetry(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function readOptional(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

type Column = Float64Array | Float32Array | Uint8Array;

/** Compressed columnar container: [length of header][header JSON][columns...]. */
export function encodeColumns(meta: object, columns: Column[]): Buffer {
  const header = Buffer.from(JSON.stringify(meta), 'utf8');
  const size = Buffer.alloc(4);
  size.writeUInt32LE(header.length);
  const parts = columns.map((column) =>
    Buffer.from(column.buffer, column.byteOffset, column.byteLength),
  );
  return zstdCompressSync(Buffer.concat([size, header, ...parts]));
}

export class ColumnReader<Meta> {
  readonly meta: Meta;
  private readonly data: Buffer;
  private offset: number;

  constructor(file: Buffer) {
    this.data = zstdDecompressSync(file);
    const length = this.data.readUInt32LE(0);
    this.meta = JSON.parse(this.data.toString('utf8', 4, 4 + length)) as Meta;
    this.offset = 4 + length;
  }

  /** Copies the bytes, because typed arrays need aligned memory. */
  private take(bytes: number): ArrayBuffer {
    const end = this.offset + bytes;
    if (end > this.data.length) throw new Error('Damaged cache file');
    const copy = new Uint8Array(bytes);
    copy.set(this.data.subarray(this.offset, end));
    this.offset = end;
    return copy.buffer;
  }

  float64(count: number): Float64Array {
    return new Float64Array(this.take(count * 8));
  }

  float32(count: number): Float32Array {
    return new Float32Array(this.take(count * 4));
  }

  uint8(count: number): Uint8Array {
    return new Uint8Array(this.take(count));
  }
}

export async function directoryUsage(root: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isFile()) return;
      const info = await stat(path.join(entry.parentPath, entry.name)).catch(() => null);
      if (!info) return;
      files++;
      bytes += info.size;
    }),
  );
  return { files, bytes };
}
