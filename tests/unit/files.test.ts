import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertChecksum,
  parseCsv,
  parseDecimal,
  unzipSingleFile,
} from '../../src/server/exchanges/csv.ts';
import { TradeColumns } from '../../src/server/exchanges/types.ts';
import {
  ColumnReader,
  directoryUsage,
  encodeColumns,
  readOptional,
  writeAtomic,
} from '../../src/server/store/files.ts';
import { mergeSpans, missingSpans } from '../../src/server/store/spans.ts';
import { zipFile } from '../fake/exchange.ts';
import { random } from './helpers.ts';

describe('archives', () => {
  it('unpacks the single file of a zip archive', () => {
    const content = 'id,price\n1,0.5\n'.repeat(500);
    expect(unzipSingleFile(zipFile('a.csv', content)).toString()).toBe(content);
  });

  it('reports a damaged archive', () => {
    expect(() => unzipSingleFile(Buffer.from('not a zip archive at all'))).toThrow('Damaged');
    const cut = zipFile('a.csv', 'content');
    cut.writeUInt32LE(0, 0);
    expect(() => unzipSingleFile(cut)).toThrow('Damaged');
  });

  it('compares the checksum', () => {
    const file = Buffer.from('abc');
    const hash = createHash('sha256').update(file).digest('hex');
    expect(() => assertChecksum(file, Buffer.from(`${hash}  a.zip\n`))).not.toThrow();
    expect(() => assertChecksum(file, Buffer.from('00  a.zip\n'))).toThrow('checksum');
  });
});

describe('CSV', () => {
  it('parses decimals exactly as JavaScript does', () => {
    const next = random(4);
    const samples = ['0', '0.02605', '1e-7', '-3.25', '123456789.12345678', '0.00000548', '5.'];
    for (let i = 0; i < 2000; i++) samples.push((next() * 10 ** (i % 8)).toFixed(i % 9));
    for (const text of samples) {
      const data = Buffer.from(`x${text},`);
      expect(parseDecimal(data, 1, data.length - 1), text).toBe(Number(text));
    }
  });

  it('skips the header, blank lines and Windows line ends', () => {
    const data = Buffer.from('id,price\r\n1,2.5\r\n\r\n2,3.5');
    const rows: string[][] = [];
    parseCsv(data, (starts, ends, fields) => {
      const read = (i: number) => data.toString('latin1', starts[i], ends[i]);
      rows.push(Array.from({ length: fields }, (_, i) => read(i)));
    });
    expect(rows).toEqual([
      ['1', '2.5'],
      ['2', '3.5'],
    ]);
  });

  it('grows the trade buffer without losing rows', () => {
    const columns = new TradeColumns(2);
    for (let i = 0; i < 100; i++) columns.push(i, i / 2, 1, i % 2 === 0);
    expect(columns.length).toBe(100);
    expect(columns.price[99]).toBe(49.5);
    expect(columns.buyerMaker[98]).toBe(1);
  });
});

describe('spans', () => {
  it('finds what is missing', () => {
    expect(missingSpans([], [0, 10])).toEqual([[0, 10]]);
    expect(missingSpans([[0, 10]], [2, 8])).toEqual([]);
    expect(
      missingSpans(
        [
          [2, 4],
          [6, 8],
        ],
        [0, 10],
      ),
    ).toEqual([
      [0, 2],
      [4, 6],
      [8, 10],
    ]);
    expect(missingSpans([[20, 30]], [0, 10])).toEqual([[0, 10]]);
  });

  it('joins neighbours and overlaps', () => {
    expect(
      mergeSpans([
        [5, 7],
        [0, 2],
        [2, 4],
        [6, 9],
      ]),
    ).toEqual([
      [0, 4],
      [5, 9],
    ]);
  });
});

describe('files', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'shotlab-files-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('writes whole files, also at the same time, and leaves nothing behind', async () => {
    const file = path.join(dir, 'deep', 'er', 'a.txt');
    const contents = Array.from({ length: 12 }, (_, i) => String(i).repeat(5000));
    await Promise.all(contents.map((content) => writeAtomic(file, content)));
    expect(contents).toContain((await readOptional(file))!.toString());
    expect(await readdir(path.dirname(file))).toEqual(['a.txt']);
  });

  it('returns null for a missing file', async () => {
    expect(await readOptional(path.join(dir, 'missing'))).toBeNull();
  });

  it('stores columns without loss', () => {
    const packed = encodeColumns({ count: 3 }, [
      Float64Array.of(1.1, 2.2, 3.3),
      Float32Array.of(0.5, 1.5, 2.5),
      Uint8Array.of(1, 0, 1),
    ]);
    const reader = new ColumnReader<{ count: number }>(packed);
    expect(reader.meta.count).toBe(3);
    expect([...reader.float64(3)]).toEqual([1.1, 2.2, 3.3]);
    expect([...reader.float32(3)]).toEqual([0.5, 1.5, 2.5]);
    expect([...reader.uint8(3)]).toEqual([1, 0, 1]);
    expect(() => reader.uint8(1)).toThrow('Damaged');
  });

  it('adds up the size of a folder', async () => {
    const root = path.join(dir, 'usage');
    await writeAtomic(path.join(root, 'a', 'b.bin'), Buffer.alloc(100));
    await writeFile(path.join(root, 'c.bin'), Buffer.alloc(50));
    expect(await directoryUsage(root)).toEqual({ files: 2, bytes: 150 });
    expect(await directoryUsage(path.join(dir, 'none'))).toEqual({ files: 0, bytes: 0 });
  });
});
