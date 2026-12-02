/**
 * Test helper: builds a small ZIP archive (stored, no compression) from named entries, so tests can make
 * Word-like and Excel-like files, with or without a macro project, without any extra package.
 */
import { crc32 } from 'zlib';

export function makeZip(entries: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = []; const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data); centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const count = Object.keys(entries).length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

const CONTENT_TYPES = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>';

/** A file with the parts the form check looks for in a Word document. `text` only makes the content differ. */
export const wordLike = (text = 'form', extra: Record<string, string | Buffer> = {}) =>
  makeZip({ '[Content_Types].xml': CONTENT_TYPES, 'word/document.xml': `<w:document>${text}</w:document>`, ...extra });

/** A file with the parts the form check looks for in an Excel workbook. */
export const excelLike = (text = 'form', extra: Record<string, string | Buffer> = {}) =>
  makeZip({ '[Content_Types].xml': CONTENT_TYPES, 'xl/workbook.xml': `<workbook>${text}</workbook>`, ...extra });
