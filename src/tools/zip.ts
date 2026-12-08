import { inflateRawSync } from "node:zlib";

/**
 * Minimal ZIP reader — just enough to open an `.xlsx`, which is a ZIP of XML
 * parts. Written in-repo because importing a zip/office library to read one
 * file format would add a dependency tree far larger than this file.
 *
 * Scope, stated so callers do not over-trust it:
 *
 * - Stored (method 0) and deflated (method 8) entries only. Anything else
 *   throws rather than returning bytes it did not decompress.
 * - ZIP64 is refused explicitly. A document needing it is outside what this
 *   reader claims to handle, and silently reading the low 32 bits would be
 *   worse than failing.
 * - No encryption, no multi-disk, no CRC verification (the consumer parses XML
 *   and fails loudly on garbage anyway).
 */

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const EOCD_MIN_BYTES = 22;
const MAX_COMMENT = 0xffff;

export interface ZipEntry {
  name: string;
  /** Uncompressed bytes. */
  data: Buffer;
}

function findEocd(buf: Buffer): number {
  // The EOCD sits at the end, followed only by an optional comment of up to
  // 64 KiB, so the search window is bounded.
  const start = Math.max(0, buf.length - (EOCD_MIN_BYTES + MAX_COMMENT));
  for (let i = buf.length - EOCD_MIN_BYTES; i >= start; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

export function readZip(buf: Buffer): Map<string, Buffer> {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error("not a zip archive: end-of-central-directory not found");

  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || totalEntries === 0xffff) {
    throw new Error("zip64 archives are not supported");
  }
  if (cdOffset + cdSize > buf.length) throw new Error("zip central directory is out of bounds");

  const entries = new Map<string, Buffer>();
  let p = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL_SIG) {
      throw new Error(`zip central directory entry ${String(i)} is corrupt`);
    }
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);

    // Directory entries carry no data.
    if (!name.endsWith("/")) {
      if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOCAL_SIG) {
        throw new Error(`zip local header for "${name}" is corrupt`);
      }
      const localNameLen = buf.readUInt16LE(localOffset + 26);
      const localExtraLen = buf.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > buf.length) throw new Error(`zip entry "${name}" runs past the archive`);

      const raw = buf.subarray(dataStart, dataEnd);
      if (method === 0) {
        entries.set(name, Buffer.from(raw));
      } else if (method === 8) {
        entries.set(name, inflateRawSync(raw));
      } else {
        throw new Error(`zip entry "${name}" uses unsupported compression method ${String(method)}`);
      }
    }

    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
