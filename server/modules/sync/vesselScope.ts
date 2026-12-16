/**
 * Which values a `vessel_code` column may hold for one vessel (#815).
 *
 * Section H saves `vessels.code`. SAILERP Sync Masters can later change `code` (normally to the vessel UUID), and
 * entries saved before that keep the old value, which is usually `vessels.id`. So all three are matched.
 *
 * Not cached on purpose: one process serves many companies, and `code` can change while it runs.
 * Throws when the vessel cannot be read. The caller must then NOT move the table's sync position.
 */
import type { Pool } from 'pg';

export async function vesselCodeScopeValues(pool: Pick<Pool, 'query'>, vesselId: string): Promise<string[]> {
  const result = await pool.query('SELECT vuuid, id, code FROM vessels WHERE vuuid = $1 LIMIT 1', [vesselId]);
  const vessel = result.rows[0];
  if (!vessel) throw new Error(`Vessel ${vesselId} was not found`);
  return Array.from(new Set([vessel.vuuid, vessel.id, vessel.code]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)));
}

export const SECTION_H_TABLE = 'component_class_regulatory';

/**
 * The office-to-vessel tables scoped by `vessel_code` that are really sent. The others (the four fleet mapping
 * tables and master_data) have never been sent by normal sync: their only key is a row number that differs between
 * office and vessel, so a later change would be refused on the vessel. They need a permanent UUID first.
 */
export const SENT_VESSEL_CODE_TABLES: ReadonlySet<string> = new Set([SECTION_H_TABLE]);

/**
 * True while Section H of this vessel is held back because an entry has no UUID. Its files are then not offered
 * either: the vessel could not store them, and after a few failed tries a file is marked failed for good.
 */
export async function sectionHHasEntryWithoutUuid(pool: Pick<Pool, 'query'>, vesselId: string): Promise<boolean> {
  const found = await pool.query(`SELECT 1 FROM component_class_regulatory e JOIN vessels v ON v.vuuid = $1
    WHERE e.ccruuid IS NULL AND e.vessel_code IN (v.vuuid, v.id, v.code) LIMIT 1`, [vesselId]);
  return found.rows.length > 0;
}
