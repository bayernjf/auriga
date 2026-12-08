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
 * - Decompression bombs are bounded before any entry is inflated: the central
 *   directory's declared sizes are summed first, and each inflate call is
 *   capped at what is left of the budget. A forged header cannot get past the
 *   first check, and a lying one cannot allocate past the second.
 */

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const EOCD_MIN_BYTES = 22;
const MAX_COMMENT = 0xffff;

/**
 * Ceilings for one archive, matched to the source product's `safeUnzip`
 * (`packages/server/src/parse-file.ts:10-14`): generous for a real Office
 * document, fatal to a zip bomb.
 */
export const MAX_ZIP_ENTRIES = 20_000;
/** Summed uncompressed bytes across all entries. */
export const MAX_ZIP_TOTAL_UNCOMPRESSED = 500 * 1024 * 1024;

/** Injectable so tests can exercise the guards without giant fixtures. */
export interface ZipLimits {
  maxEntries?: number;
  maxTotalUncompressed?: number;
}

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

export function readZip(buf: Buffer, limits: ZipLimits = {}): Map<string, Buffer> {
  const maxEntries = limits.maxEntries ?? MAX_ZIP_ENTRIES;
  const maxTotal = limits.maxTotalUncompressed ?? MAX_ZIP_TOTAL_UNCOMPRESSED;
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error("not a zip archive: end-of-central-directory not found");

  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || totalEntries === 0xffff) {
    throw new Error("zip64 archives are not supported");
  }
  if (cdOffset + cdSize > buf.length) throw new Error("zip central directory is out of bounds");
  if (totalEntries > maxEntries) {
    throw new Error(`zip archive declares ${String(totalEntries)} entries, above the ${String(maxEntries)} limit`);
  }

  const entries = new Map<string, Buffer>();
  let declaredTotal = 0;
  let actualTotal = 0;
  let p = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL_SIG) {
      throw new Error(`zip central directory entry ${String(i)} is corrupt`);
    }
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const uncompressedSize = buf.readUInt32LE(p + 24);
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

      // Checked against the declared size before inflating, so a bomb that
      // announces itself is refused without allocating anything.
      declaredTotal += uncompressedSize;
      if (declaredTotal > maxTotal) {
        throw new Error(`zip archive declares more than ${String(maxTotal)} uncompressed bytes (possible decompression bomb)`);
      }

      const raw = buf.subarray(dataStart, dataEnd);
      let data: Buffer;
      if (method === 0) {
        data = Buffer.from(raw);
      } else if (method === 8) {
        // A header that under-declares its size still cannot exceed what is
        // left of the budget: the inflater is capped at the remainder.
        data = inflateRawSync(raw, { maxOutputLength: Math.max(1, maxTotal - actualTotal) });
      } else {
        throw new Error(`zip entry "${name}" uses unsupported compression method ${String(method)}`);
      }
      // And the real bytes are counted too, because a forged header is not
      // proof of the output size (the source product re-checks the same way).
      actualTotal += data.length;
      if (actualTotal > maxTotal) {
        throw new Error(`zip output exceeds ${String(maxTotal)} bytes (possible decompression bomb)`);
      }
      entries.set(name, data);
    }

    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
