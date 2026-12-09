import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_HEADER = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const DEFLATE = 8;
const STORED = 0;

/** Extracts the only file of a zip archive, as published by Binance. */
export function unzipSingleFile(archive: Buffer): Buffer {
  let end = archive.length - 22;
  while (end >= 0 && archive.readUInt32LE(end) !== END_OF_CENTRAL_DIRECTORY) end--;
  if (end < 0) throw new Error('Damaged zip archive');
  const central = archive.readUInt32LE(end + 16);
  if (archive.readUInt32LE(central) !== CENTRAL_HEADER) throw new Error('Damaged zip archive');
  const method = archive.readUInt16LE(central + 10);
  const compressedSize = archive.readUInt32LE(central + 20);
  const local = archive.readUInt32LE(central + 42);
  if (archive.readUInt32LE(local) !== LOCAL_HEADER) throw new Error('Damaged zip archive');
  const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
  const content = archive.subarray(start, start + compressedSize);
  if (method === STORED) return Buffer.from(content);
  if (method !== DEFLATE) throw new Error(`Unsupported zip compression ${method}`);
  return inflateRawSync(content);
}

export function assertChecksum(file: Buffer, checksumFile: Buffer): void {
  const expected = checksumFile.toString('utf8').trim().split(/\s+/)[0];
  const actual = createHash('sha256').update(file).digest('hex');
  if (actual !== expected) throw new Error('A downloaded archive failed its checksum test');
}

const COMMA = 44;
const NEWLINE = 10;
const CARRIAGE_RETURN = 13;
const DOT = 46;
const ZERO = 48;
const NINE = 57;

/** Parses a plain decimal such as "0.02605" exactly, without allocating a string. */
export function parseDecimal(data: Buffer, start: number, end: number): number {
  let digits = 0;
  let scale = 0;
  let afterDot = false;
  for (let i = start; i < end; i++) {
    const code = data[i]!;
    if (code === DOT) {
      afterDot = true;
      continue;
    }
    if (code < ZERO || code > NINE || digits > 900_000_000_000_000) {
      // Scientific notation, signs or very long numbers take the slow path.
      return Number(data.toString('latin1', start, end));
    }
    digits = digits * 10 + (code - ZERO);
    if (afterDot) scale++;
  }
  return scale === 0 ? digits : digits / 10 ** scale;
}

/** Calls `onRow` with the byte offsets of every field; a header line is skipped. */
export function parseCsv(
  data: Buffer,
  onRow: (starts: Int32Array, ends: Int32Array, fields: number) => void,
): void {
  const starts = new Int32Array(32);
  const ends = new Int32Array(32);
  let position = 0;
  while (position < data.length) {
    let fields = 0;
    let fieldStart = position;
    let i = position;
    for (; i < data.length && data[i] !== NEWLINE; i++) {
      if (data[i] === COMMA && fields < 31) {
        starts[fields] = fieldStart;
        ends[fields++] = i;
        fieldStart = i + 1;
      }
    }
    const lineEnd = i > position && data[i - 1] === CARRIAGE_RETURN ? i - 1 : i;
    starts[fields] = fieldStart;
    ends[fields++] = lineEnd;
    const first = data[position]!;
    if (lineEnd > position && first >= ZERO && first <= NINE) onRow(starts, ends, fields);
    position = i + 1;
  }
}
