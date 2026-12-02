import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { checkFormFile, FormFileError, safeFormFileName, zipEntryNames } from '../services/formFileCheck';
import { nextGroupKey } from '../services/formLibraryService';
import { FORM_LIBRARY_MAX_FILE_BYTES } from '@shared/pmsFormLibraryContracts';
import { excelLike, makeZip, wordLike } from './zipFixture';

const file = (originalname: string, buffer: Buffer, mimetype = 'application/octet-stream') => ({ originalname, buffer, mimetype });
const codeOf = (run: () => unknown): string | null => {
  try { run(); return null; } catch (e) { return e instanceof FormFileError ? e.code : `other:${(e as Error).message}`; }
};

describe('form file check: Word or Excel without macros', () => {
  it('accepts a Word file and reports its type, size and hash', () => {
    const buffer = wordLike('hot work permit');
    const checked = checkFormFile(file('Hot Work Permit.docx', buffer));
    expect(checked.extension).toBe('.docx');
    expect(checked.contentType).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(checked.fileSize).toBe(buffer.length);
    expect(checked.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(checked.fileName).toBe('Hot Work Permit.docx');
  });

  it('accepts a real Excel workbook written by a spreadsheet library', async () => {
    const wb = new ExcelJS.Workbook(); wb.addWorksheet('Checklist').addRow(['Item', 'Done']);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    expect(checkFormFile(file('checklist.xlsx', buffer)).extension).toBe('.xlsx');
  });

  it('the hash follows the content: same content same hash, different content different hash', () => {
    const a = checkFormFile(file('a.docx', wordLike('one'))).sha256;
    expect(checkFormFile(file('b.docx', wordLike('one'))).sha256).toBe(a);
    expect(checkFormFile(file('a.docx', wordLike('two'))).sha256).not.toBe(a);
  });

  it('refuses other extensions, including the macro and the old binary formats', () => {
    for (const name of ['form.pdf', 'form.docm', 'form.xlsm', 'form.doc', 'form.xls', 'form.zip', 'form']) {
      expect(codeOf(() => checkFormFile(file(name, wordLike()))), name).toBe('FORM_FILE_TYPE');
    }
  });

  it('refuses a file with a macro project even when it is named .docx or .xlsx', () => {
    expect(codeOf(() => checkFormFile(file('form.docx', wordLike('x', { 'word/vbaProject.bin': 'macro' })))) ).toBe('FORM_FILE_HAS_MACROS');
    expect(codeOf(() => checkFormFile(file('form.xlsx', excelLike('x', { 'xl/vbaProject.bin': 'macro' })))) ).toBe('FORM_FILE_HAS_MACROS');
  });

  it('refuses content that does not match the extension', () => {
    expect(codeOf(() => checkFormFile(file('form.docx', excelLike())))).toBe('FORM_FILE_INVALID'); // an Excel file named .docx
    expect(codeOf(() => checkFormFile(file('form.xlsx', wordLike())))).toBe('FORM_FILE_INVALID');
    expect(codeOf(() => checkFormFile(file('form.docx', Buffer.from('%PDF-1.7 not a word file'))))).toBe('FORM_FILE_INVALID');
    expect(codeOf(() => checkFormFile(file('form.docx', makeZip({ 'readme.txt': 'just a zip' }))))).toBe('FORM_FILE_INVALID');
    expect(codeOf(() => checkFormFile(file('form.docx', wordLike().subarray(0, 40))))).toBe('FORM_FILE_INVALID'); // cut off
  });

  it('refuses an empty file and a file above the size limit', () => {
    expect(codeOf(() => checkFormFile(file('form.docx', Buffer.alloc(0))))).toBe('FORM_FILE_EMPTY');
    const big = wordLike('x', { 'word/media/image1.bin': Buffer.alloc(FORM_LIBRARY_MAX_FILE_BYTES) });
    expect(codeOf(() => checkFormFile(file('form.docx', big)))).toBe('FORM_FILE_TOO_LARGE');
  });

  it('a saved form must stay the same kind of document as the copy it replaces', () => {
    expect(codeOf(() => checkFormFile(file('form.xlsx', excelLike()), { expectedExtension: '.docx' }))).toBe('FORM_FILE_TYPE_CHANGED');
    expect(codeOf(() => checkFormFile(file('form.docx', wordLike()), { expectedExtension: '.docx' }))).toBeNull();
  });

  it('keeps only a safe display name: no folders, no odd characters', () => {
    expect(safeFormFileName('C:\\Users\\crew\\Desktop\\Permit (rev 2).docx')).toBe('Permit (rev 2).docx');
    expect(safeFormFileName('../../etc/passwd.docx')).toBe('passwd.docx');
    expect(safeFormFileName('perm<it>:"1".docx')).toBe('perm_it___1_.docx');
    expect(codeOf(() => safeFormFileName('.docx'))).toBe('FORM_FILE_NAME_INVALID');
    expect(codeOf(() => safeFormFileName(''))).toBe('FORM_FILE_NAME_INVALID');
  });

  it('reads the entry names of an archive and refuses what is not an archive', () => {
    expect(zipEntryNames(makeZip({ 'a.txt': '1', 'dir/b.txt': '2' }))).toEqual(['a.txt', 'dir/b.txt']);
    expect(() => zipEntryNames(Buffer.from('plain text, long enough to pass the length test'))).toThrow();
  });
});

describe('group keys: A, B, C ... assigned by the server and never reused', () => {
  it('gives the first key that was never used', () => {
    expect(nextGroupKey([])).toBe('A');
    expect(nextGroupKey(['A', 'B'])).toBe('C');
    expect(nextGroupKey(['A', 'C'])).toBe('B');
    expect(nextGroupKey(['a'])).toBe('B');
  });
  it('continues with AA after Z', () => {
    const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i));
    expect(nextGroupKey(letters)).toBe('AA');
    expect(nextGroupKey([...letters, 'AA'])).toBe('AB');
  });
});
