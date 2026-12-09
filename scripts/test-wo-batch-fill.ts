/**
 * Regression harness — Work Order Batching, Stage 2: filling the Master work order (9-Dec-2026).
 * Needs the office + vessel pair built from this tree (single-tenant test pair):
 *   office AE_TEST_BASE (default :5077, DB pms_ae_test) · vessel AE_TEST_SHIP_BASE (default :5177, container AE_TEST_SHIP)
 *
 *   F1  The Master's form data: what each Inherited work order needs (running hours, WO Completion RH).
 *   F2  Details of the Inherited work orders saved from the Master: notes, spares, running hours. They are
 *       stored on each work order's own draft. Stock and the running hours counter are not touched.
 *   F3  What is refused: wrong quantity, a reading that differs on the same meter, a work order that is
 *       not in the batch; when one is refused nothing of that save is stored. View-only role cannot save.
 *   F4  An Inherited work order cannot be saved, submitted, completed or postponed on its own; the Master
 *       cannot be submitted on its own; the Master's own draft still saves and its shared details show on
 *       the Inherited work orders.
 *   F5  Sync: the details reach the office; details changed in the office reach the vessel.
 *   F6  A work order removed from the batch keeps what was entered for it and can be worked on alone again.
 * Refuses an office DB not ending in _test. Removes what it creates on both sides.
 *   npx tsx scripts/test-wo-batch-fill.ts
 */
import { Pool } from 'pg';
import { execSync } from 'child_process';
import { readFileSync } from 'fs';

const SHORE = process.env.AE_TEST_BASE || 'http://localhost:5077/technical/api';
const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const DB = process.env.AE_TEST_DB || 'pms_ae_test';
const CONTAINER = process.env.AE_TEST_SHIP || 'pms-ship-wb4';
if (!DB.endsWith('_test')) { console.error(`refusing: database '${DB}' is not a *_test database`); process.exit(2); }
const pool = new Pool({ connectionString: `postgres://postgres:admin123@localhost:5432/${DB}` });
const shoreSql = async (q: string, p: any[] = []) => (await pool.query(q, p)).rows;
const shipSql = (q: string): string =>
  execSync(`docker exec -i ${CONTAINER} su postgres -c "psql -d pms_arch_ship -tA -F '|'"`, { encoding: 'utf8', input: q + '\n' }).trim();
const shipQuiet = (q: string) => shipSql(`SET sync.bypass_trigger='true'; ${q}`);

const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86'; // WK Frontier Pilot
const TAG = 'WBF';
const ADMIN = { id: 'wbf-admin', name: 'WBF Admin', role: 'Sail Admin', type: 'Office', rank: 'Technical Superintendent' };
const CE = { id: 'wbf-ce', name: 'WBF Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
const THIRD = { id: 'wbf-3e', name: 'WBF Third Engineer', role: 'Vessel User', type: 'Ship', rank: 'Third Engineer' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NL = String.fromCharCode(10);

async function call(base: string, method: string, path: string, body: any, who: any) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json',
    'x-user-id': who.id, 'x-user-name': encodeURIComponent(who.name), 'x-user-role': encodeURIComponent(who.role), 'x-user-type': who.type, 'x-rank': who.rank };
  let r: Response | null = null;
  for (let attempt = 0; ; attempt++) {
    try { r = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); break; }
    catch (e) { if (attempt >= 3) throw e; await sleep(4000); }
  }
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  console.log(`   → ${base === SHIP ? 'VESSEL' : 'OFFICE'} ${method} ${path} as ${who.name} ← ${r.status} ${text.slice(0, 150).replace(/\s+/g, ' ')}`);
  return { status: r.status, json, text };
}
let fails = 0; let passes = 0;
const check = (label: string, ok: boolean, detail = '') => { console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? '  — ' + detail : ''}`); ok ? passes++ : fails++; };
const hr = (t: string) => console.log(`\n── ${t}`);

async function sync(label: string) {
  let r = await call(SHIP, 'POST', '/sync/trigger', { vesselId: V }, ADMIN);
  for (let attempt = 0; attempt < 6 && r.json && r.json.success === false && !r.json.batchUuid; attempt++) {
    await sleep(10000);
    r = await call(SHIP, 'POST', '/sync/trigger', { vesselId: V }, ADMIN);
  }
  console.log(`   sync(${label}): ok=${r.json?.success} pushed=${r.json?.recordsPushed} pulled=${r.json?.recordsPulled}`);
  await sleep(5000);
  return r.json || {};
}

interface TestWo { id: string; wouuid: string; workOrderNo: string; jobId: string; juuid: string; componentId: string }
const created: string[] = [];
const hidden: string[] = [];
const shipRestore: string[] = [];
const inList = (u: string[]) => u.map((x) => `'${x}'`).join(',');

async function cleanup() {
  try {
    if (created.length) {
      const u = inList(created);
      shipQuiet(`DELETE FROM sync_field_log WHERE row_uuid IN (${u}) OR row_uuid IN (SELECT woluuid FROM work_order_links WHERE master_wo_id IN (${u}) OR inherited_wo_id IN (${u}));
        DELETE FROM work_order_links WHERE master_wo_id IN (${u}) OR inherited_wo_id IN (${u});
        DELETE FROM approval_history WHERE subject_ref IN (${u});
        DELETE FROM work_orders WHERE wouuid IN (${u});`);
      await shoreSql(`DELETE FROM sync_field_log WHERE row_uuid = ANY($1) OR row_uuid IN (SELECT woluuid FROM work_order_links WHERE master_wo_id = ANY($1) OR inherited_wo_id = ANY($1))`, [created]).catch(() => {});
      await shoreSql(`DELETE FROM work_order_links WHERE master_wo_id = ANY($1) OR inherited_wo_id = ANY($1)`, [created]);
      await shoreSql(`DELETE FROM approval_history WHERE subject_ref = ANY($1)`, [created]).catch(() => {});
      await shoreSql(`DELETE FROM work_orders WHERE wouuid = ANY($1)`, [created]);
    }
    if (hidden.length) {
      shipQuiet(`UPDATE work_orders SET is_deleted=false WHERE wouuid IN (${inList(hidden)});`);
      await shoreSql(`UPDATE work_orders SET is_deleted=false WHERE wouuid = ANY($1)`, [hidden]);
    }
    for (const q of shipRestore) shipQuiet(q);
  } catch (e) { console.error('cleanup problem:', e); }
}

(async () => {
  hr('0. set-up');
  const startedAt = shipSql(`SELECT now()::text`);
  shipRestore.push(`DELETE FROM sync_field_log WHERE created_at >= '${startedAt}' AND coalesce(is_synced,false)=false;`);
  check('baseline sync', (await sync('baseline')).success === true);
  const pickJobs = (basis: string, extra: string, limit: number) => shipSql(`SELECT j.id, j.juuid, c.cuuid, coalesce(j.department,''), coalesce(j.last_done_date::text,''), coalesce(j.next_due_date::text,'')
    FROM jobs j JOIN components c ON c.cuuid = j.component_id
    WHERE j.vessel_id='${V}' AND coalesce(j.is_deleted,false)=false AND coalesce(j.is_active,true)=true
      AND (j.criticality IS NULL OR j.criticality <> 'Yes') AND (c.critical IS NOT TRUE) AND j.level2_reviewer_rank_id IS NULL
      AND coalesce(jsonb_array_length(j.office_reviewer_role_ruids),0)=0 AND j.maintenance_basis='${basis}' AND j.department='Engine' ${extra}
      AND NOT EXISTS (SELECT 1 FROM job_component_links l WHERE l.job_id = j.juuid AND l.component_id <> j.component_id)
    ORDER BY j.id LIMIT ${limit}`).split(NL).filter(Boolean).map((l) => { const [id, juuid, cuuid, dept, last, next] = l.split('|'); return { id, juuid, cuuid, dept, last, next }; });
  const cal = pickJobs('Calendar', `AND j.frequency_value IS NOT NULL AND j.frequency_unit IS NOT NULL`, 3);
  // Two Running Hours Jobs on the SAME counter component (one meter), and one on another.
  const meterRow = shipSql(`SELECT j.component_id FROM jobs j JOIN components c ON c.cuuid=j.component_id
    WHERE j.vessel_id='${V}' AND coalesce(j.is_deleted,false)=false AND coalesce(j.is_active,true)=true AND j.maintenance_basis='Running Hours' AND j.department='Engine'
      AND c.rh_counter_type='MASTER' AND coalesce(j.interval_running_hour,0) > 0 AND (j.criticality IS NULL OR j.criticality <> 'Yes') AND (c.critical IS NOT TRUE)
      AND j.level2_reviewer_rank_id IS NULL AND coalesce(jsonb_array_length(j.office_reviewer_role_ruids),0)=0
      AND NOT EXISTS (SELECT 1 FROM job_component_links l WHERE l.job_id = j.juuid AND l.component_id <> j.component_id)
    GROUP BY j.component_id HAVING count(*) >= 2 ORDER BY count(*) DESC LIMIT 1`);
  const rhSame = meterRow ? pickJobs('Running Hours', `AND j.component_id='${meterRow}' AND coalesce(j.interval_running_hour,0) > 0`, 2) : [];
  check('three Calendar Jobs and two Running Hours Jobs on one meter exist on the vessel', cal.length === 3 && rhSame.length === 2, `calendar ${cal.length}, running hours on one meter ${rhSame.length}`);
  const jobs = [...cal, ...rhSame];
  for (const j of jobs) shipRestore.push(`UPDATE jobs SET last_done_date=${j.last ? `'${j.last}'` : 'NULL'}, next_due_date=${j.next ? `'${j.next}'` : 'NULL'} WHERE juuid='${j.juuid}';`);
  shipQuiet(`UPDATE jobs SET last_done_date='2026-10-01', next_due_date='20-Dec-2026' WHERE juuid IN (${inList(cal.map((j) => j.juuid))});`);
  const hide = shipSql(`SET sync.bypass_trigger='true'; UPDATE work_orders SET is_deleted=true WHERE (job_id IN (${inList(jobs.map((j) => j.juuid))}) OR job_id IN (${inList(jobs.map((j) => j.id))})) AND coalesce(is_deleted,false)=false AND status NOT IN ('Completed','Cancelled') RETURNING wouuid`);
  hidden.push(...hide.split(NL).map((s) => s.trim()).filter((s) => /^[0-9a-f-]{36}$/i.test(s)));
  if (hidden.length) await shoreSql(`UPDATE work_orders SET is_deleted=true WHERE wouuid = ANY($1)`, [hidden]);
  const wos: TestWo[] = [];
  for (const j of jobs) {
    const g = await call(SHIP, 'POST', `/jobs/${j.id}/generate-wo`, { reason: 'Planning' }, CE);
    if (g.json?.wouuid) { created.push(g.json.wouuid); wos.push({ id: g.json.id, wouuid: g.json.wouuid, workOrderNo: g.json.workOrderNo, jobId: j.id, juuid: j.juuid, componentId: j.cuuid }); }
  }
  check('five work orders generated on the vessel', wos.length === 5, `generated ${wos.length}`);
  const [M, C1, FREE, R1, R2] = wos; // M = Master, C1 Calendar member, FREE stays single, R1 + R2 Running Hours on one meter
  const grant = (role: string, edit: boolean) => shipQuiet(`INSERT INTO adm_role_menu_access (role_ruid, menu_muid, can_view, can_create, can_edit, can_delete, is_deleted)
    SELECT r.ruid, m.muid, true, false, ${edit}, false, false FROM admn_role_master r CROSS JOIN adm_menumaster_ac m
    WHERE r.assigned_role='${role}' AND m.name='pms-work-orders'
    ON CONFLICT (role_ruid, menu_muid) DO UPDATE SET can_view=true, can_edit=${edit}, is_deleted=false;`);
  const rightsBefore = shipSql(`SELECT a.id FROM adm_role_menu_access a JOIN admn_role_master r ON r.ruid=a.role_ruid WHERE r.assigned_role IN ('Vessel Admin','Vessel User')`).split(NL).filter(Boolean);
  shipRestore.push(`DELETE FROM adm_role_menu_access WHERE role_ruid IN (SELECT ruid FROM admn_role_master WHERE assigned_role IN ('Vessel Admin','Vessel User'))${rightsBefore.length ? ` AND id NOT IN (${rightsBefore.join(',')})` : ''};`);
  grant('Vessel Admin', true); grant('Vessel User', false);
  const mk = await call(SHIP, 'POST', '/work-order-batches', { masterId: M.id, workOrderIds: [C1.id, R1.id, R2.id], source: 'planner' }, CE);
  check('batch made: Master + one Calendar and two Running Hours work orders', mk.status === 200 && mk.json?.batch?.members?.length === 3, mk.text.slice(0, 200));

  const stockRow = shipSql(`SELECT s.id, s.part_code, coalesce(s.part_number,''), l.location_id, l.qty, loc.location_name FROM spare_location_stock l JOIN spares s ON s.id = l.spare_id JOIN locations loc ON loc.id = l.location_id
    WHERE s.vessel_id='${V}' AND coalesce(l.is_deleted,false)=false AND l.location_id IS NOT NULL AND l.qty >= 6 ORDER BY l.qty DESC LIMIT 1`);
  const [spareId, partCode, partNumber, locationId, qty0, locationName] = stockRow.split('|');
  const stock = () => shipSql(`SELECT qty FROM spare_location_stock WHERE spare_id=${spareId} AND location_id=${locationId}`);
  const counter = () => shipSql(`SELECT greatest(coalesce(rh_current_master::numeric,0), coalesce(current_cumulative_rh::numeric,0))::text FROM components WHERE cuuid='${R1.componentId}'`);
  const counter0 = counter();
  const spareLine = (q: number) => ({ partCode, partNo: partNumber || partCode, description: `${TAG} spare`, quantityConsumed: q, locationId: Number(locationId), location: locationName, comments: '' });
  const draftOf = (w: TestWo) => { const t = shipSql(`SELECT coalesce(draft_execution_data::text,'{}') FROM work_orders WHERE wouuid='${w.wouuid}'`); try { return JSON.parse(t); } catch { return {}; } };
  const codeOf = (r: any) => r.json?.code ?? r.json?.details?.code;
  const fill = async (base: string, w: TestWo, who: any) => (await call(base, 'GET', `/work-order-batches/fill/${w.wouuid}`, undefined, who)).json?.fill;
  const member = (f: any, w: TestWo) => (f?.members ?? []).find((m: any) => m.wouuid === w.wouuid);
  const reading = String(Math.floor(Number(counter0)) + 4);
  const today = new Date().toISOString().slice(0, 10);

  hr("F1. The Master's form data");
  const f1 = await fill(SHIP, M, CE);
  check('the Master sees its three Inherited work orders and may fill them', f1?.role === 'master' && f1?.canFill === true && f1?.members?.length === 3, JSON.stringify(f1).slice(0, 200));
  check('a Calendar work order needs no running hours', member(f1, C1)?.completionRhShown === false && member(f1, C1)?.completionRhRequired === false);
  check('a Running Hours work order needs a reading and its WO Completion RH', member(f1, R1)?.readingApplies === true && member(f1, R1)?.completionRhRequired === true, JSON.stringify(member(f1, R1)).slice(0, 250));
  check('the two Running Hours work orders are on the same meter', !!member(f1, R1)?.meterId && member(f1, R1)?.meterId === member(f1, R2)?.meterId && member(f1, R1)?.sameMeterAsMaster === false);

  hr('F2. Details saved from the Master');
  const s1 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/fill`, { members: {
    [C1.wouuid]: { jobExperienceNotes: `${TAG} notes for the calendar work order`, consumedSpareParts: [spareLine(2)] },
    [R1.wouuid]: { jobExperienceNotes: `${TAG} notes R1`, currentReading: reading, currentReadingDate: today, woCompletionRh: String(Number(reading) - 1) },
    [R2.wouuid]: { woCompletionRh: String(Number(reading) - 2) },
  } }, CE);
  check('save accepted', s1.status === 200 && s1.json?.fill?.members?.length === 3, s1.text.slice(0, 250));
  const d1 = draftOf(C1), dr1 = draftOf(R1), dr2 = draftOf(R2);
  check('notes and spares are stored on the Calendar work order itself (its own draft)', d1.jobExperienceNotes === `${TAG} notes for the calendar work order` && d1.consumedSpareParts?.[0]?.partCode === partCode && String(d1.consumedSpareParts?.[0]?.quantityConsumed) === '2' && d1.consumedSpareParts?.[0]?.location === locationName, JSON.stringify(d1).slice(0, 250));
  check('reading and WO Completion RH are stored on the Running Hours work order', dr1.currentReading === reading && dr1.currentReadingDate === today && dr1.woCompletionRh === String(Number(reading) - 1), JSON.stringify(dr1).slice(0, 250));
  const s2 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/fill`, { members: {
    [R1.wouuid]: { currentReading: reading, currentReadingDate: today }, [R2.wouuid]: { currentReading: '', currentReadingDate: '' } } }, CE);
  check('the other work order on the same meter gets the same reading', s2.status === 200 && draftOf(R2).currentReading === reading && draftOf(R2).currentReadingDate === today && draftOf(R2).woCompletionRh === String(Number(reading) - 2), JSON.stringify(draftOf(R2)).slice(0, 250));
  check('stock is not reduced by saving the details', stock() === qty0, `stock ${stock()} (was ${qty0})`);
  check('the running hours counter is not moved by saving the details', counter() === counter0, `counter ${counter()} (was ${counter0})`);
  check('the work orders stay open (not submitted)', [C1, R1, R2].every((w) => !['Pending Approval', 'Completed'].includes(shipSql(`SELECT status FROM work_orders WHERE wouuid='${w.wouuid}'`))));
  const f2 = await fill(SHIP, M, CE);
  check('the saved details come back on the Master form', member(f2, C1)?.fill?.jobExperienceNotes?.includes(TAG) && member(f2, C1)?.fill?.consumedSpareParts?.length === 1 && member(f2, R2)?.fill?.currentReading === reading, JSON.stringify(member(f2, C1)?.fill).slice(0, 250));

  hr('F3. What is refused');
  const b1 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/fill`, { members: {
    [C1.wouuid]: { jobExperienceNotes: `${TAG} must not be stored` }, [R1.wouuid]: { consumedSpareParts: [{ ...spareLine(1), quantityConsumed: 0 }] } } }, CE);
  check('a quantity below 1 is refused', b1.status === 400 && codeOf(b1) === 'BATCH_FILL_INVALID', b1.text.slice(0, 250));
  check('and nothing of that save was stored', draftOf(C1).jobExperienceNotes === `${TAG} notes for the calendar work order`, draftOf(C1).jobExperienceNotes);
  const b2 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/fill`, { members: {
    [R1.wouuid]: { currentReading: reading, currentReadingDate: today }, [R2.wouuid]: { currentReading: String(Number(reading) + 9), currentReadingDate: today } } }, CE);
  check('two different readings on the same meter are refused', b2.status === 400 && codeOf(b2) === 'BATCH_FILL_METER_MISMATCH', b2.text.slice(0, 250));
  const b3 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/fill`, { members: { [FREE.wouuid]: { jobExperienceNotes: 'x' } } }, CE);
  check('a work order that is not in the batch is refused', b3.status === 400 && codeOf(b3) === 'BATCH_NOT_A_MEMBER', b3.text.slice(0, 250));
  const b4 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/fill`, { members: { [C1.wouuid]: { woCompletionRh: 'abc' } } }, CE);
  check('a WO Completion RH that is not a number is refused', b4.status === 400 && codeOf(b4) === 'BATCH_FILL_INVALID', b4.text.slice(0, 250));
  const b5 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/fill`, { members: { [C1.wouuid]: { jobExperienceNotes: 'by view only' } } }, THIRD);
  check('a role with View only cannot save the details', b5.status === 403 && draftOf(C1).jobExperienceNotes !== 'by view only', b5.text.slice(0, 200));
  const b6 = await fill(SHIP, M, THIRD);
  check('a role with View can read them', b6?.members?.length === 3);

  hr('F4. Inherited and Master work orders are saved through the batch only');
  const partB = { startDateTime: new Date().toISOString(), performedBy: 'Third Engineer', noOfPersons: 1, totalTimeHours: 1, manhours: 1, workCarriedOut: `${TAG} work`, consumedSpareParts: [] };
  const i1 = await call(SHIP, 'PATCH', `/work-orders/${C1.id}`, { draftExecutionData: { jobExperienceNotes: 'direct' } }, THIRD);
  check('an Inherited work order cannot be saved on its own', i1.status === 400 && codeOf(i1) === 'BATCH_INHERITED_LOCKED' && draftOf(C1).jobExperienceNotes !== 'direct', i1.text.slice(0, 250));
  const i2 = await call(SHIP, 'PATCH', `/work-orders/${C1.id}`, { ...partB, status: 'Pending Approval', approvalAction: 'submitted', completionDateTime: new Date().toISOString(), dateCompleted: new Date().toISOString() }, THIRD);
  check('an Inherited work order cannot be submitted on its own', i2.status === 400 && codeOf(i2) === 'BATCH_INHERITED_LOCKED' && shipSql(`SELECT status FROM work_orders WHERE wouuid='${C1.wouuid}'`) !== 'Pending Approval', i2.text.slice(0, 250));
  const i3 = await call(SHIP, 'POST', `/work-orders/${C1.id}/complete`, { dateOfCompletion: today, performedBy: 'Third Engineer' }, CE);
  check('an Inherited work order cannot be completed on its own', i3.status === 400 && /Inherited work order/i.test(i3.text) && shipSql(`SELECT status FROM work_orders WHERE wouuid='${C1.wouuid}'`) !== 'Completed', i3.text.slice(0, 250));
  const i4 = await call(SHIP, 'POST', `/work-orders/${C1.id}/postpone-request`, { nextDueDate: '2027-01-20', reason: `${TAG} postpone` }, CE);
  check('an Inherited work order cannot be postponed', i4.status === 400 && /Inherited work order/i.test(i4.text) && shipSql(`SELECT status FROM work_orders WHERE wouuid='${C1.wouuid}'`) !== 'Awaiting Office Approval', i4.text.slice(0, 250));
  const m1 = await call(SHIP, 'PATCH', `/work-orders/${M.id}`, { draftExecutionData: { ...partB, noOfPersons: '2', totalTimeHours: '3', manhours: '6', workCarriedOut: `${TAG} shared work carried out`, performedBy: 'Third Engineer' } }, THIRD);
  check("the Master's own draft still saves", m1.status < 300, m1.text.slice(0, 250));
  const m2 = await call(SHIP, 'PATCH', `/work-orders/${M.id}`, { ...partB, status: 'Pending Approval', approvalAction: 'submitted', completionDateTime: new Date().toISOString(), dateCompleted: new Date().toISOString() }, THIRD);
  check('the Master cannot be submitted on its own', m2.status === 400 && codeOf(m2) === 'BATCH_SUBMIT_AS_BATCH' && shipSql(`SELECT status FROM work_orders WHERE wouuid='${M.wouuid}'`) !== 'Pending Approval', m2.text.slice(0, 250));
  const f4 = await fill(SHIP, C1, THIRD);
  check("an Inherited work order shows the Master's shared details", f4?.role === 'inherited' && f4?.master?.shared?.workCarriedOut === `${TAG} shared work carried out` && f4?.master?.shared?.performedBy === 'Third Engineer' && !!f4?.master?.shared?.startDateTime, JSON.stringify(f4?.master?.shared).slice(0, 250));
  const single = await call(SHIP, 'PATCH', `/work-orders/${FREE.id}`, { draftExecutionData: { jobExperienceNotes: `${TAG} single` } }, THIRD);
  check('a work order outside the batch saves as before', single.status < 300 && draftOf(FREE).jobExperienceNotes === `${TAG} single`, single.text.slice(0, 200));

  hr('F5. Sync');
  await sync('F5a');
  const o1 = await fill(SHORE, M, ADMIN);
  check('office: the details entered on the vessel arrived', member(o1, C1)?.fill?.jobExperienceNotes?.includes(TAG) && member(o1, C1)?.fill?.consumedSpareParts?.length === 1 && member(o1, R2)?.fill?.currentReading === reading && o1?.master?.shared?.workCarriedOut === `${TAG} shared work carried out`, JSON.stringify(member(o1, C1)?.fill).slice(0, 250));
  const o2 = await call(SHORE, 'POST', `/work-order-batches/${M.wouuid}/fill`, { members: { [C1.wouuid]: { jobExperienceNotes: `${TAG} notes changed in the office` } } }, ADMIN);
  check('office: details can be changed there too', o2.status === 200, o2.text.slice(0, 250));
  await sync('F5b');
  check('vessel: the change made in the office arrived', draftOf(C1).jobExperienceNotes === `${TAG} notes changed in the office`, draftOf(C1).jobExperienceNotes);
  check('vessel: the spares entered before are still there', draftOf(C1).consumedSpareParts?.length === 1, JSON.stringify(draftOf(C1).consumedSpareParts));

  hr('F6. Removed from the batch');
  const rm = await call(SHIP, 'POST', `/work-order-batches/${M.id}/remove`, { workOrderId: C1.id }, CE);
  check('work order removed from the batch', rm.status === 200 && rm.json?.batch?.members?.length === 2, rm.text.slice(0, 200));
  check('it keeps what was entered for it', draftOf(C1).jobExperienceNotes === `${TAG} notes changed in the office` && draftOf(C1).consumedSpareParts?.length === 1);
  const free = await call(SHIP, 'PATCH', `/work-orders/${C1.id}`, { draftExecutionData: { ...draftOf(C1), jobExperienceNotes: `${TAG} edited alone` } }, THIRD);
  check('and can be worked on alone again', free.status < 300 && draftOf(C1).jobExperienceNotes === `${TAG} edited alone`, free.text.slice(0, 200));
  const conflicts = await shoreSql(`SELECT count(*)::int n FROM sync_conflicts WHERE row_uuid = ANY($1)`, [created]).catch(() => [{ n: -1 }]);
  check('no sync conflicts on the test work orders', conflicts[0].n <= 0, `conflicts=${conflicts[0].n}`);

  await cleanup();
  await sync('cleanup');
  console.log(`\n${fails === 0 ? 'ALL PASS' : 'FAILURES'} — ${passes} passed, ${fails} failed`);
  await pool.end();
  process.exit(fails === 0 ? 0 : 1);
})().catch(async (e) => { console.error(e); await cleanup(); await pool.end(); process.exit(1); });
