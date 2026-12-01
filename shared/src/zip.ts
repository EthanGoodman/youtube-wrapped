/**
 * Read one file out of a .zip in the browser, without loading the whole archive: only the directory at the
 * end and the one member are read. Same limits as the Python importer (backend/ytw/imports.py), so a zip
 * bomb or an oversized file is refused before it is unpacked.
 */

const MiB = 1024 * 1024;
export const ZIP_LIMITS = {
  maxFiles: 200_000,
  maxMember: 1024 * MiB, // the JSON we read (Python: max_json)
  maxRatio: 200,         // uncompressed / compressed, for members over 1 MiB
};

export class ZipRejected extends Error {}

interface Member {
  name: string;
  method: number;
  compressed: number;
  size: number;
  offset: number;
}

async function bytes(blob: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

/** Every member's name and position, from the central directory. */
export async function listZip(blob: Blob): Promise<Member[]> {
  // End of central directory: 22 bytes + a comment of up to 64 KiB, at the very end
  const tailStart = Math.max(0, blob.size - (22 + 65535));
  const tail = await bytes(blob, tailStart, blob.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipRejected("not a .zip file");
  let count = tail.getUint16(eocd + 10, true);
  let dirSize = tail.getUint32(eocd + 12, true);
  let dirOffset = tail.getUint32(eocd + 16, true);
  // ZIP64: the real numbers are in the zip64 end record, found through its locator just before
  if (count === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== 0x07064b50) throw new ZipRejected("damaged .zip file");
    const rec = Number(tail.getBigUint64(loc + 8, true));
    const z = await bytes(blob, rec, rec + 56);
    if (z.getUint32(0, true) !== 0x06064b50) throw new ZipRejected("damaged .zip file");
    count = Number(z.getBigUint64(32, true));
    dirSize = Number(z.getBigUint64(40, true));
    dirOffset = Number(z.getBigUint64(48, true));
  }
  if (count > ZIP_LIMITS.maxFiles) throw new ZipRejected(`ZIP has more than ${ZIP_LIMITS.maxFiles.toLocaleString("en-US")} files`);
  if (dirOffset + dirSize > blob.size) throw new ZipRejected("damaged .zip file");

  const dir = await bytes(blob, dirOffset, dirOffset + dirSize);
  const decoder = new TextDecoder();
  const out: Member[] = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > dir.byteLength || dir.getUint32(p, true) !== 0x02014b50) throw new ZipRejected("damaged .zip file");
    const method = dir.getUint16(p + 10, true);
    let compressed = dir.getUint32(p + 20, true);
    let size = dir.getUint32(p + 24, true);
    const nameLen = dir.getUint16(p + 28, true);
    const extraLen = dir.getUint16(p + 30, true);
    const commentLen = dir.getUint16(p + 32, true);
    let offset = dir.getUint32(p + 42, true);
    const name = decoder.decode(new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nameLen));
    // ZIP64 extra field: the 8-byte values, in this order, for whichever fields were maxed out
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = dir.getUint16(e, true);
      const len = dir.getUint16(e + 2, true);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) { size = Number(dir.getBigUint64(q, true)); q += 8; }
        if (compressed === 0xffffffff) { compressed = Number(dir.getBigUint64(q, true)); q += 8; }
        if (offset === 0xffffffff) { offset = Number(dir.getBigUint64(q, true)); }
      }
      e += 4 + len;
    }
    out.push({ name, method, compressed, size, offset });
    p = extraEnd + commentLen;
  }
  return out;
}

async function unpack(blob: Blob, m: Member): Promise<Uint8Array> {
  if (m.size > ZIP_LIMITS.maxMember) throw new ZipRejected(`${m.name.slice(0, 80)} is over ${ZIP_LIMITS.maxMember / MiB} MiB`);
  if (m.size > MiB && m.size / Math.max(m.compressed, 1) > ZIP_LIMITS.maxRatio) {
    throw new ZipRejected(`${m.name.slice(0, 80)} is compressed suspiciously well (not a real export?)`);
  }
  const head = await bytes(blob, m.offset, m.offset + 30);
  if (head.getUint32(0, true) !== 0x04034b50) throw new ZipRejected("damaged .zip file");
  const start = m.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const raw = blob.slice(start, start + m.compressed);
  let stream: ReadableStream<Uint8Array>;
  if (m.method === 0) stream = raw.stream();
  else if (m.method === 8) stream = raw.stream().pipeThrough(new DecompressionStream("deflate-raw"));
  else throw new ZipRejected(`${m.name.slice(0, 80)} uses a compression this page can't open; re-export the .zip`);

  // read no more than the declared size (a lying header can't make us unpack more)
  const out = new Uint8Array(m.size);
  let got = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.byteLength > m.size) {
      await reader.cancel();
      throw new ZipRejected(`${m.name.slice(0, 80)} is bigger than the .zip says`);
    }
    out.set(value, got);
    got += value.byteLength;
  }
  if (got !== m.size) throw new ZipRejected("damaged .zip file");
  return out;
}

/** The first member whose file name is `basename` (any folder, any case), or null. */
export async function readFromZip(blob: Blob, basename: string): Promise<Uint8Array | null> {
  const want = basename.toLowerCase();
  const hit = (await listZip(blob)).find((m) => !m.name.endsWith("/") && m.name.split("/").pop()!.toLowerCase() === want);
  return hit ? unpack(blob, hit) : null;
}

/** Every member whose file name (any folder) passes `want`, in the archive's order, as [name, bytes]. */
export async function readAllFromZip(blob: Blob, want: (basename: string) => boolean): Promise<[string, Uint8Array][]> {
  const out: [string, Uint8Array][] = [];
  for (const m of await listZip(blob)) {
    const base = m.name.split("/").pop()!;
    if (!m.name.endsWith("/") && want(base)) out.push([base, await unpack(blob, m)]);
  }
  return out;
}

/** Is this file a zip (by its first bytes)? */
export async function isZip(blob: Blob): Promise<boolean> {
  if (blob.size < 4) return false;
  return (await bytes(blob, 0, 4)).getUint32(0, true) === 0x04034b50;
}
