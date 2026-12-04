/**
 * Where form files are kept (Forms Master revisions; later the Job copies and the Work Order copies).
 * Same arrangement as Job Work Instructions: object storage on Replit, otherwise a private directory on the server.
 * A key is made by the server, is never a public URL, and a stored file is never overwritten: every revision and
 * every saved version gets its own key.
 */
import * as fs from 'fs';
import * as path from 'path';
import { objectStorageClient, ObjectNotFoundError } from '../../../objectStorage';

export type FormFileBackend = 'local' | 'object';
export const FORM_FILES_DIR_NAME = 'form-files';

function useObjectStorage(): boolean {
  return !!process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID && !!process.env.REPL_ID;
}
/** Resolved per call, not at import. */
export function formFilesDir(): string { return path.resolve(process.cwd(), '.private', FORM_FILES_DIR_NAME); }

function localPath(fileKey: string): string {
  const full = path.resolve(formFilesDir(), fileKey);
  if (!full.startsWith(formFilesDir() + path.sep)) throw new Error('Invalid form file key');
  return full;
}
const objectName = (fileKey: string) => `.private/${FORM_FILES_DIR_NAME}/${fileKey}`;

/** A key segment: letters, digits, dot, dash, underscore only. */
export function keySegment(value: string): string {
  return String(value).replace(/[^A-Za-z0-9.\-_]/g, '_').slice(0, 120) || '_';
}

export async function saveFormFile(fileKey: string, buffer: Buffer, contentType: string): Promise<FormFileBackend> {
  if (useObjectStorage()) {
    const bucket = objectStorageClient.bucket(process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID!);
    await bucket.file(objectName(fileKey)).save(buffer, { metadata: { contentType } });
    return 'object';
  }
  const target = localPath(fileKey);
  if (fs.existsSync(target)) throw new Error('A form file with this key already exists');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // Write beside the target and rename, so a reader never sees a half-written file.
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, buffer);
  fs.renameSync(temp, target);
  return 'local';
}

/** Returns null when the file is not on this server (for example it has not arrived by sync yet). */
export async function readFormFile(fileKey: string, backend: string): Promise<Buffer | null> {
  if (backend === 'object' && useObjectStorage()) {
    try {
      const bucket = objectStorageClient.bucket(process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID!);
      const [buffer] = await bucket.file(objectName(fileKey)).download();
      return buffer;
    } catch (e) {
      if (e instanceof ObjectNotFoundError || (e as { code?: number })?.code === 404) return null;
      throw e;
    }
  }
  const p = localPath(fileKey);
  return fs.existsSync(p) ? fs.readFileSync(p) : null;
}

/** Whether the file is on this installation. An object-stored file is taken as present (it is not on local disk). */
export function formFileIsHere(fileKey: string, backend: string): boolean {
  if (backend === 'object' && useObjectStorage()) return true;
  try { return fs.existsSync(localPath(fileKey)); } catch { return false; }
}

/** Best effort: used only to remove a file whose database row could not be written. */
export async function removeFormFile(fileKey: string, backend: FormFileBackend): Promise<void> {
  try {
    if (backend === 'object') {
      await objectStorageClient.bucket(process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID!).file(objectName(fileKey)).delete();
    } else fs.unlinkSync(localPath(fileKey));
  } catch { /* best effort */ }
}
