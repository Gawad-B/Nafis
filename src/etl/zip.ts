// Reads the only file inside a ZIP archive, so the CDC download can stay as it is and no library is needed.
import { inflateRawSync } from 'node:zlib';

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const STORED = 0;
const DEFLATED = 8;

export function readSingleEntry(zip: Buffer): Buffer {
  // The end record is the last 22 bytes, or earlier if the archive has a comment.
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== END_OF_DIRECTORY) end--;
  if (end < 0) throw new Error('not a ZIP file');
  if (zip.readUInt16LE(end + 10) !== 1) throw new Error('expected exactly one file in the ZIP');

  // Sizes are taken from the central directory: the local header may hold zeros.
  const entry = zip.readUInt32LE(end + 16);
  if (zip.readUInt32LE(entry) !== DIRECTORY_ENTRY) throw new Error('damaged ZIP directory');
  const method = zip.readUInt16LE(entry + 10);
  const size = zip.readUInt32LE(entry + 20);
  const local = zip.readUInt32LE(entry + 42);

  // The data follows the local header, its name and its extra field.
  const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
  const data = zip.subarray(start, start + size);
  if (method === STORED) return data;
  if (method === DEFLATED) return inflateRawSync(data);
  throw new Error(`unsupported ZIP compression method ${method}`);
}
