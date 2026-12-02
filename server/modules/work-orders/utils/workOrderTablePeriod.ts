import { TZDate } from '@date-fns/tz';
import { parseWorkOrderDate } from '@shared/workOrders/dateParse';
import type { WorkOrderPageQuery } from '@shared/workOrdersPagination';
import type { WorkOrderListRow } from '@shared/workOrders/tableList';

/** ISO datetimes without an offset are browser-local; date-only values retain
 * the shared parser's UTC contract. Never change the stored/displayed string. */
export function parseTableBrowserDate(value: Parameters<typeof parseWorkOrderDate>[0], zone: string) {
  if (typeof value === 'string') {
    const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/);
    if (match) {
      if (!parseWorkOrderDate(value)) return null;
      return new TZDate(Number(match[1]), Number(match[2]) - 1, Number(match[3]),
        Number(match[4]), Number(match[5]), Number(match[6] ?? 0),
        Number((match[7] ?? '').slice(0, 3).padEnd(3, '0')), zone);
    }
  }
  return parseWorkOrderDate(value);
}

// A list-only adapter: mirror the existing browser's local Date getters and
// setters in its supplied zone, without changing process.env.TZ or other readers.
export function tablePeriodMatcher(period: WorkOrderPageQuery['period'], zone: string) {
  if (!period) return (_row: WorkOrderListRow) => true;
  const inZone = (date: Date) => new TZDate(date.getTime(), zone);
  const midnight = (value: string) => {
    const date = inZone(parseTableBrowserDate(value, zone) ?? new Date(NaN));
    date.setHours(0, 0, 0, 0);
    return date;
  };
  let hours = 0;
  let from: TZDate | undefined, to: TZDate | undefined;
  if (period.mode === 'year-only') {
    const leap = period.year % 4 === 0 && (period.year % 100 !== 0 || period.year % 400 === 0);
    hours = (leap ? 366 : 365) * 24;
  } else if (period.mode === 'year-quarter') {
    const start = new TZDate(period.year, (period.quarter - 1) * 3, 1, zone);
    const end = new TZDate(period.year, period.quarter * 3, 0, zone);
    hours = (Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1) * 24;
  } else if (period.mode === 'year-months') {
    hours = period.months.reduce((sum, month) =>
      sum + new TZDate(period.year, month, 0, zone).getDate(), 0) * 24;
  } else {
    from = midnight(period.dateFrom);
    to = midnight(period.dateTo);
    hours = (Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1) * 24;
    to.setHours(23, 59, 59, 999);
  }
  return (row: WorkOrderListRow) => {
    if (row.maintenanceBasis === 'Running Hours') {
      const target = row.dueRH ?? (row.nextDueReading != null ? Number(row.nextDueReading) : null);
      const current = row.currentRH ?? (row.currentReading != null ? Number(row.currentReading) : null);
      return target != null && !Number.isNaN(target) && current != null && !Number.isNaN(current)
        && target - current <= hours;
    }
    const parsed = parseTableBrowserDate(row.dueDate, zone);
    if (!parsed) return false;
    const due = inZone(parsed);
    if (period.mode === 'year-only') return due.getFullYear() === period.year;
    if (period.mode === 'year-quarter') return due.getFullYear() === period.year
      && due.getMonth() + 1 >= (period.quarter - 1) * 3 + 1
      && due.getMonth() + 1 <= period.quarter * 3;
    if (period.mode === 'year-months')
      return due.getFullYear() === period.year && period.months.includes(due.getMonth() + 1);
    return due.getTime() >= from!.getTime() && due.getTime() <= to!.getTime();
  };
}
