import * as XLSX from 'xlsx';

export const COMPONENT_LAST_UPDATED_GUIDE =
  'Excel dates or date text (14-07-2006, 14/07/2006, 2006-07-14, 14-Jul-2006, ISO datetime). Ambiguous numeric dates are day-first; stored/displayed as DD-MM-YYYY.';

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthNames = /^(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)$/i;

/** Calendar-day parsing only: never use the host's locale or shift ISO dates by timezone. */
export function parseComponentImportDate(raw: unknown, date1904 = false): {
  text: string;
  timestamp: Date;
} | null {
  if (raw == null || (typeof raw === 'string' && raw.trim() === '')) return null;
  let day: number, month: number, year: number;
  if (raw instanceof Date) {
    if (!Number.isFinite(raw.getTime())) throw new Error('Invalid date');
    [day, month, year] = [raw.getUTCDate(), raw.getUTCMonth() + 1, raw.getUTCFullYear()];
  } else if (typeof raw === 'number') {
    // Excel's fictional 29-Feb-1900 is not a real calendar date.
    if (!Number.isFinite(raw) || raw < 0 || (!date1904 && Math.floor(raw) === 60)) throw new Error('Invalid Excel date');
    const parsed = XLSX.SSF.parse_date_code(raw, { date1904 });
    if (!parsed) throw new Error('Invalid Excel date');
    [day, month, year] = [parsed.d, parsed.m, parsed.y];
  } else if (typeof raw === 'string') {
    const value = raw.trim();
    const iso = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:[Zz]|([+-])(\d{2}):?(\d{2}))?)?$/);
    const numeric = value.match(/^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})$/);
    const named = value.match(/^(\d{1,2})[- /]([A-Za-z]+)[- /](\d{4})$/);
    const monthFirst = value.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);
    if (iso) {
      [year, month, day] = [+iso[1], +iso[2], +iso[3]];
      if ((iso[4] && +iso[4] > 23) || (iso[5] && +iso[5] > 59) ||
          (iso[6] && +iso[6] > 59) || (iso[8] && +iso[8] > 23) ||
          (iso[9] && +iso[9] > 59)) throw new Error('Invalid date/time');
    } else if (numeric) {
      [day, month, year] = [+numeric[1], +numeric[3], +numeric[4]];
      // Prefer day-first; permit month-first only when unambiguous.
      if (month > 12 && day <= 12) [day, month] = [month, day];
    } else if (named && monthNames.test(named[2])) {
      [day, month, year] = [+named[1], months.indexOf(named[2].slice(0, 3).toLowerCase()) + 1, +named[3]];
    } else if (monthFirst && monthNames.test(monthFirst[1])) {
      [day, month, year] = [+monthFirst[2], months.indexOf(monthFirst[1].slice(0, 3).toLowerCase()) + 1, +monthFirst[3]];
    } else {
      throw new Error('Unrecognized date format');
    }
  } else {
    throw new Error('Invalid date value');
  }
  const timestamp = new Date(0);
  timestamp.setUTCFullYear(year, month - 1, day);
  timestamp.setUTCHours(0, 0, 0, 0);
  if (year < 1000 || year > 9999 || timestamp.getUTCFullYear() !== year ||
      timestamp.getUTCMonth() + 1 !== month || timestamp.getUTCDate() !== day) {
    throw new Error('Invalid calendar date');
  }
  return { text: `${String(day).padStart(2, '0')}-${String(month).padStart(2, '0')}-${year}`, timestamp };
}
