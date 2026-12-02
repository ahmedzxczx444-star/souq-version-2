// One encrypted file that holds a complete backup folder (services/backup.ts):
// manifest.json, automarket.db and every uploaded file.
//
//   "ASUAQBK1" | 12-byte nonce | AES-256-GCM(ustar archive) | 16-byte tag
//
// Everything is streamed, so a backup never has to fit in memory. GCM proves
// that the file is complete and unchanged: nothing read from an archive counts
// until its tag has been checked at the very end.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Readable } from "stream";

const MAGIC = Buffer.from("ASUAQBK1");
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const BLOCK = 512;
/** Added to each file's size and to the end of the archive. */
const END_BYTES = 2 * BLOCK;

export interface ArchiveEntry {
  /** Relative, with forward slashes. */
  name: string;
  file: string;
  size: number;
}

/** The 32-byte key from its base64 text, or null if it is not a valid key. */
export function parseBackupKey(text: string): Buffer | null {
  const value = text.trim();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
  const key = Buffer.from(value, "base64");
  return key.length === 32 && new Set(key).size > 8 ? key : null;
}

/** A relative path that can never leave the folder it is restored into. */
export function isSafeName(name: string): boolean {
  return /^[A-Za-z0-9._\-/]+$/.test(name) && !name.startsWith("/") && name.split("/").every((part) => part && part !== "." && part !== "..");
}

/** Every regular file of a backup folder: the manifest first, then the rest by name. */
export function listEntries(folder: string): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + item.name;
      const file = path.join(dir, item.name);
      if (item.isDirectory()) walk(file, `${name}/`);
      else if (item.isFile()) {
        if (!isSafeName(name) || Buffer.byteLength(name) > 100) throw new Error("the backup has a file name that cannot be archived");
        entries.push({ name, file, size: fs.statSync(file).size });
      }
    }
  };
  walk(folder, "");
  const rank = (e: ArchiveEntry) => (e.name === "manifest.json" ? "0" : "1") + e.name;
  return entries.sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
}

const padding = (size: number) => (BLOCK - (size % BLOCK)) % BLOCK;

/** The exact size of the encrypted file, known before it is made. */
export function archiveSize(entries: ArchiveEntry[]): number {
  const tar = entries.reduce((n, e) => n + BLOCK + e.size + padding(e.size), END_BYTES);
  return MAGIC.length + NONCE_BYTES + tar + TAG_BYTES;
}

function header(entry: ArchiveEntry): Buffer {
  const block = Buffer.alloc(BLOCK);
  block.write(entry.name, 0, "utf8");
  block.write("0000600\0", 100);
  block.write("0000000\0", 108);
  block.write("0000000\0", 116);
  if (entry.size > 0o77777777777) throw new Error("a file is too large for the archive");
  block.write(`${entry.size.toString(8).padStart(11, "0")}\0`, 124);
  block.write("00000000000\0", 136);
  block.write("        ", 148);
  block.write("0", 156);
  block.write("ustar\0", 257);
  block.write("00", 263);
  const sum = block.reduce((n, byte) => n + byte, 0);
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}

async function* tarStream(entries: ArchiveEntry[]): AsyncGenerator<Buffer> {
  for (const entry of entries) {
    yield header(entry);
    let sent = 0;
    for await (const chunk of fs.createReadStream(entry.file)) {
      sent += (chunk as Buffer).length;
      yield chunk as Buffer;
    }
    if (sent !== entry.size) throw new Error("a file changed while it was being archived");
    if (padding(entry.size)) yield Buffer.alloc(padding(entry.size));
  }
  yield Buffer.alloc(END_BYTES);
}

/** The encrypted archive. Each call uses a new random nonce. */
export function encryptedArchive(entries: ArchiveEntry[], key: Buffer): Readable {
  return Readable.from(
    (async function* () {
      const nonce = crypto.randomBytes(NONCE_BYTES);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(MAGIC);
      yield Buffer.concat([MAGIC, nonce]);
      for await (const chunk of tarStream(entries)) {
        const encrypted = cipher.update(chunk);
        if (encrypted.length) yield encrypted;
      }
      yield Buffer.concat([cipher.final(), cipher.getAuthTag()]);
    })(),
    { objectMode: false }
  );
}

/** Decrypts the stream. Throws at the end unless every byte is authentic. */
async function* decrypt(source: AsyncIterable<Buffer>, key: Buffer): AsyncGenerator<Buffer> {
  let held = Buffer.alloc(0);
  let decipher: crypto.DecipherGCM | null = null;
  for await (const chunk of source) {
    held = held.length ? Buffer.concat([held, chunk]) : chunk;
    if (!decipher) {
      if (held.length < MAGIC.length + NONCE_BYTES) continue;
      if (!held.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("this is not an Asuaq Cars backup archive");
      decipher = crypto.createDecipheriv("aes-256-gcm", key, held.subarray(MAGIC.length, MAGIC.length + NONCE_BYTES));
      decipher.setAAD(MAGIC);
      held = held.subarray(MAGIC.length + NONCE_BYTES);
    }
    // The last 16 bytes may be the tag, so they always wait for the next chunk.
    if (held.length > TAG_BYTES) {
      const data = held.subarray(0, held.length - TAG_BYTES);
      held = Buffer.from(held.subarray(held.length - TAG_BYTES));
      yield decipher.update(data);
    }
  }
  if (!decipher || held.length !== TAG_BYTES) throw new Error("the archive is incomplete");
  decipher.setAuthTag(held);
  try {
    const rest = decipher.final();
    if (rest.length) yield rest;
  } catch {
    throw new Error("the archive is damaged, or the key is wrong");
  }
}

/**
 * Decrypts an archive into a new, empty folder. The folder is only complete
 * and trustworthy once this has returned: on any error the caller must delete it.
 */
export async function extractArchive(source: AsyncIterable<Buffer>, key: Buffer, folder: string): Promise<{ files: number }> {
  if (fs.readdirSync(folder).length > 0) throw new Error("the restore folder is not empty");
  let buffer = Buffer.alloc(0);
  let current: { out: number; left: number; pad: number } | null = null;
  let ended = false;
  let files = 0;
  try {
    for await (const chunk of decrypt(source, key)) {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      for (;;) {
        if (current) {
          if (current.left > 0) {
            if (buffer.length === 0) break;
            const part = buffer.subarray(0, Math.min(buffer.length, current.left));
            fs.writeSync(current.out, part);
            current.left -= part.length;
            buffer = buffer.subarray(part.length);
            continue;
          }
          if (buffer.length < current.pad) break;
          buffer = buffer.subarray(current.pad);
          fs.closeSync(current.out);
          current = null;
          continue;
        }
        if (buffer.length < BLOCK) break;
        const block = buffer.subarray(0, BLOCK);
        buffer = buffer.subarray(BLOCK);
        if (block.every((byte) => byte === 0)) {
          ended = true;
          continue;
        }
        if (ended) throw new Error("the archive has data after its end");
        const name = block.toString("utf8", 0, 100).replace(/\0.*$/s, "");
        const size = parseInt(block.toString("ascii", 124, 135), 8);
        if (!isSafeName(name) || !Number.isSafeInteger(size) || size < 0) throw new Error("the archive has an unexpected file name");
        const target = path.join(folder, ...name.split("/"));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        current = { out: fs.openSync(target, "wx", 0o600), left: size, pad: padding(size) };
        files += 1;
      }
    }
    if (current || buffer.length > 0 || !ended) throw new Error("the archive is incomplete");
  } finally {
    if (current) fs.closeSync(current.out);
  }
  return { files };
}
