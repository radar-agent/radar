// Reading a zip archive in memory: the files it holds, stored or deflated (what every zip tool writes). No zip64, no
// encryption: an archive that needs either is refused.
import { inflateRawSync } from "node:zlib";

/** The files in the zip `bytes`, by their path inside it, for the names `want` accepts (every file by default). */
export function unzip(bytes: Uint8Array, want: (name: string) => boolean = () => true): Map<string, Buffer> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new Error("not a zip archive (no end of central directory)");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error("a broken zip archive (bad central directory entry)");
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const skip = nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLen);
    at += 46 + skip;
    if (name.endsWith("/") || !want(name)) continue;
    if (size === 0xffffffff || local === 0xffffffff) throw new Error(`${name}: zip64 archives aren't read`);
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`${name}: a broken zip archive (bad local header)`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (method === 0) files.set(name, Buffer.from(data));
    else if (method === 8) files.set(name, inflateRawSync(data));
    else throw new Error(`${name}: compression method ${method} isn't read`);
  }
  return files;
}
