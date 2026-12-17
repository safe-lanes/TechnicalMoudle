/**
 * Permit numbers per side — mirrors server/utils/defectNumberSeries.ts:
 *   Vessel (ship):  {VCODE}-DP-{yy}-0001   (fallback if no usable vCode: D{vessel}-DP-{yy}-0001)
 *   Office (shore): {VCODE}-DP-{yy}-O0001  (fallback if no usable vCode: D{vessel}-DP-{yy}-O0001)
 *
 * IMPORTANT: Never read vessels.code (for many companies it holds a UUID).
 * Always use vessels.vCode (alphanumeric only), falling back to vessels.id / vesselId.
 */

export const OFFICE_PERMIT_SERIES_MARK = 'O';
export type PermitSide = 'ship' | 'shore';

export function vcodePermitSeriesPrefix(
  vCode: string | null | undefined,
  yearShort: number,
  side: PermitSide,
): string | null {
  const vc = (vCode ?? '').trim();
  if (!/^[A-Za-z0-9]+$/.test(vc)) return null;
  const yy = String(yearShort % 100).padStart(2, '0');
  return `${vc}-DP-${yy}-${side === 'shore' ? OFFICE_PERMIT_SERIES_MARK : ''}`;
}

export function fallbackPermitSeriesPrefix(
  vesselNumericOrId: number | string,
  yearShort: number,
  side: PermitSide,
): string {
  const raw = String(vesselNumericOrId).replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || '000';
  const vc = /^\d+$/.test(raw) ? raw.padStart(3, '0') : raw;
  const yy = String(yearShort % 100).padStart(2, '0');
  return `D${vc}-DP-${yy}-${side === 'shore' ? OFFICE_PERMIT_SERIES_MARK : ''}`;
}

export function permitSeriesPrefix(
  vessel: { vCode?: string | null; id?: number | string | null; vuuid?: string | null },
  yearShort: number,
  side: PermitSide,
): string {
  return (
    vcodePermitSeriesPrefix(vessel.vCode, yearShort, side) ??
    fallbackPermitSeriesPrefix(vessel.id ?? vessel.vuuid ?? '000', yearShort, side)
  );
}

export function highestPermitInSeries(permitNos: readonly string[], prefix: string): number {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${escaped}(\\d+)$`);
  let max = 0;
  for (const no of permitNos) {
    const m = re.exec(no);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max;
}

export function formatPermitNumber(prefix: string, seq: number): string {
  return `${prefix}${String(seq).padStart(4, '0')}`;
}
