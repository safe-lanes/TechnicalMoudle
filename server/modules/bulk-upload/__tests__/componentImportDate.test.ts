import { describe, expect, it } from 'vitest';
import { parseComponentImportDate } from '../services/componentImportDate';
import { formatComponentDate } from '../../../../client/src/lib/componentDatePresentation';

describe('Component import Last Updated dates', () => {
  it.each([
    '14-07-2006', '14-7-2006', '14/07/2006', '14.07.2006',
    '2006-07-14', '14-Jul-2006', '14 July 2006', 'July 14, 2006',
    '07/14/2006', '2006-07-14T23:45:00-07:00', '2006-07-14T00:15:00+05:30',
  ])('normalizes %s without shifting its calendar day', raw => {
    const parsed = parseComponentImportDate(raw)!;
    expect(parsed.text).toBe('14-07-2006');
    expect(parsed.timestamp.toISOString()).toBe('2006-07-14T00:00:00.000Z');
    expect(formatComponentDate(parsed.text)).toBe('14-07-2006');
  });

  it('uses day-first for ambiguous numeric dates', () => {
    expect(parseComponentImportDate('07/08/2006')?.text).toBe('07-08-2006');
  });

  it('accepts real leap days and Date objects', () => {
    expect(parseComponentImportDate('29/02/2024')?.text).toBe('29-02-2024');
    expect(parseComponentImportDate(new Date('2006-07-14T00:00:00Z'))?.text).toBe('14-07-2006');
  });

  it.each(['31-02-2006', '29/02/2025', '2006-02-30', '14-Foo-2006',
    'today', '06/07/08', '39643', '2006-07-14T25:00:00Z',
    '2006-07-14T12:60:00Z', '2006-07-14T12:00:00+99:00', 60, NaN, Infinity, -1, {}])(
    'rejects invalid or unrecognized input %s', raw => {
      expect(() => parseComponentImportDate(raw)).toThrow();
    },
  );

  it.each([undefined, null, '', '  '])('leaves blank %s optional', raw => {
    expect(parseComponentImportDate(raw)).toBeNull();
  });

  it('supports serial fractions and the 1904 epoch', () => {
    expect(parseComponentImportDate(39643.75)?.text).toBe('14-07-2008');
    expect(parseComponentImportDate(39643 - 1462, true)?.text).toBe('14-07-2008');
    expect(parseComponentImportDate(0, true)?.text).toBe('01-01-1904');
  });
});
