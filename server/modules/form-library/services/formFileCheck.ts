/**
 * Form files (Forms Master, Job copy, Work Order copy): only Word (.docx) or Excel (.xlsx) without macros.
 * Pure functions, no I/O: the same check is used wherever a form file enters the system (upload, helper save,
 * and later the incoming file sync).
 *
 * A .docx / .xlsx is a ZIP archive. The check reads the archive's own list of entries (its central directory):
 *   - the extension, the declared type and the content must all agree;
 *   - a file with a macro project (vbaProject.bin) is refused, whatever its extension says.
 * It does not judge whether the content is harmful: that is the file scanner's job on the office.
 */
import { createHash } from 'crypto';
import { ValidationError } from '../../shared/errors';
import { FORM_LIBRARY_FILE_TYPES, FORM_LIBRARY_MAX_FILE_BYTES, type FormLibraryFileExtension } from '@shared/pmsFormLibraryContracts';

/** A refused form file: answered as 400 with the reason and a stable code. */
export class FormFileError extends ValidationError {
  constructor(message: string, readonly code: string) { super(message, { code }); }
}

export interface CheckedFormFile {
  fileName: string;
  extension: FormLibraryFileExtension;
  contentType: string;
  fileSize: number;
  sha256: string;
}

/** Display name: no paths, no control characters; keeps letters, digits, space, dot, dash, underscore, brackets. */
export function safeFormFileName(original: string): string {
  const base = String(original ?? '').replace(/\\/g, '/').split('/').pop() || '';
  const clean = base.replace(/[^A-Za-z0-9 ._()\-]/g, '_').replace(/\s+/g, ' ').trim();
  if (!clean || clean.startsWith('.')) throw new FormFileError('The file name is not valid.', 'FORM_FILE_NAME_INVALID');
  return clean.length > 150 ? clean.slice(0, 150 - 5) + clean.slice(-5) : clean;
}

/** The names of all entries of a ZIP archive, read from its central directory. Throws when it is not a readable ZIP. */
export function zipEntryNames(buffer: Buffer): string[] {
  const EOCD = 0x06054b50; const CENTRAL = 0x02014b50;
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) throw new Error('not a zip');
  // The end record sits in the last 22..(22+65535) bytes.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i--) {
    if (buffer.readUInt32LE(i) === EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('no end record');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let n = 0; n < count; n++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL) throw new Error('bad central directory');
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    if (offset + 46 + nameLength > buffer.length) throw new Error('bad entry name');
    names.push(buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}

const MAIN_PART: Record<FormLibraryFileExtension, string> = { '.docx': 'word/document.xml', '.xlsx': 'xl/workbook.xml' };
const LABEL: Record<FormLibraryFileExtension, string> = { '.docx': 'Word', '.xlsx': 'Excel' };

/**
 * Checks one form file. `expectedExtension` is given when the file replaces an existing one (a saved form must stay
 * the same kind of document as the copy it replaces).
 */
export function checkFormFile(
  file: { originalname: string; mimetype?: string | null; buffer: Buffer },
  options: { expectedExtension?: FormLibraryFileExtension } = {},
): CheckedFormFile {
  const fileName = safeFormFileName(file.originalname);
  const dot = fileName.lastIndexOf('.');
  const extension = (dot >= 0 ? fileName.slice(dot).toLowerCase() : '') as FormLibraryFileExtension;
  if (!(extension in FORM_LIBRARY_FILE_TYPES)) {
    throw new FormFileError('Only Word (.docx) or Excel (.xlsx) files without macros can be used as forms.', 'FORM_FILE_TYPE');
  }
  if (options.expectedExtension && options.expectedExtension !== extension) {
    throw new FormFileError(`This form is a ${LABEL[options.expectedExtension]} file. Save it as ${options.expectedExtension}.`, 'FORM_FILE_TYPE_CHANGED');
  }
  if (file.buffer.length === 0) throw new FormFileError('The file is empty.', 'FORM_FILE_EMPTY');
  if (file.buffer.length > FORM_LIBRARY_MAX_FILE_BYTES) {
    throw new FormFileError(`The file is larger than ${FORM_LIBRARY_MAX_FILE_BYTES / 1024 / 1024} MB.`, 'FORM_FILE_TOO_LARGE');
  }
  let names: string[];
  try { names = zipEntryNames(file.buffer); }
  catch { throw new FormFileError(`The file is not a valid ${LABEL[extension]} file.`, 'FORM_FILE_INVALID'); }
  const lower = names.map((n) => n.toLowerCase());
  if (!lower.includes('[content_types].xml') || !lower.includes(MAIN_PART[extension])) {
    throw new FormFileError(`The file is not a valid ${LABEL[extension]} file.`, 'FORM_FILE_INVALID');
  }
  if (lower.some((n) => n.endsWith('vbaproject.bin'))) {
    throw new FormFileError('The file contains macros. Forms must be saved without macros.', 'FORM_FILE_HAS_MACROS');
  }
  return {
    fileName, extension, contentType: FORM_LIBRARY_FILE_TYPES[extension], fileSize: file.buffer.length,
    sha256: createHash('sha256').update(file.buffer).digest('hex'),
  };
}
