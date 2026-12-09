/**
 * Regression harness — how a SINGLE work order behaves (9-Dec-2026, the "before" record of the
 * Work Order Batching build). Every batching stage must leave this harness passing unchanged.
 * Runs against the VESSEL of the office + vessel test pair (single-tenant):
 *   vessel AE_TEST_SHIP_BASE (default :5177), container AE_TEST_SHIP (default pms-ship-wb0)
 *
 *   C1  Calendar work order generated from a Job.
 *   C2  Save with a consumed spare: stock reduces once; saving again does not reduce again;
 *       a lower quantity returns the difference.
 *   C3  Number of persons below 1 is refused.
 *   C4  Submit → Pending Approval. Part B cannot be changed while pending.
 *   C5  Reject → back to Due with "was rejected"; completion date cleared, the other Part B
 *       details kept; stock is NOT returned.
 *   C6  Resubmit and approve → Completed; the Job moves to the next cycle; one maintenance
 *       history row; stock not reduced a second time.
 *   R1  Running Hours work order: the component counter moves only at approval, and the Job's
 *       last done RH follows the WO Completion RH.
 * The vessel is a throwaway container; the harness removes the work orders it creates and puts
 * the Job dates, the stock and the counter back (maintenance history rows cannot be deleted: they stay).
 *   npx tsx scripts/test-wo-single-baseline.ts
 */
import { execSync } from 'child_process';

const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const CONTAINER = process.env.AE_TEST_SHIP || 'pms-ship-wb0';
const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86'; // WK Frontier Pilot
const TAG = 'WSB';
const CE = { id: 'wsb-ce', name: 'WSB Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
const THIRD = { id: 'wsb-3e', name: 'WSB Third Engineer', role: 'Vessel User', type: 'Ship', rank: 'Third Engineer' };

const sql = (q: string): string =>
  execSync(`docker exec -i ${CONTAINER} su postgres -c "psql -d pms_arch_ship -tA -F '|'"`, { encoding: 'utf8', input: q + '\n' }).trim();
const quiet = (q: string) => sql(`SET sync.bypass_trigger='true'; ${q}`);

async function call(method: string, path: string, body: any, who: any) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json',
    'x-user-id': who.id, 'x-user-name': encodeURIComponent(who.name), 'x-user-role': encodeURIComponent(who.role), 'x-user-type': who.type, 'x-rank': who.rank };
  let r: Response | null = null;
  for (let attempt = 0; ; attempt++) {
    try { r = await fetch(`${SHIP}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); break; }
    catch (e) { if (attempt >= 3) throw e; await new Promise((res) => setTimeout(res, 4000)); } // the vessel drops idle connections while it scans
  }
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  console.log(`   → ${method} ${path} as ${who.name} ← ${r.status} ${text.slice(0, 140).replace(/\s+/g, ' ')}`);
  return { status: r.status, json, text };
}
let fails = 0; let passes = 0;
const check = (label: string, ok: boolean, detail = '') => { console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? '  — ' + detail : ''}`); ok ? passes++ : fails++; };
const hr = (t: string) => console.log(`\n── ${t}`);
const codeOf = (r: any) => r.json?.details?.code ?? r.json?.code;
const now = () => new Date().toISOString();
const wo = (wouuid: string, cols: string) => sql(`SELECT ${cols} FROM work_orders WHERE wouuid='${wouuid}'`);

let startedAt = '';
const created: string[] = [];
const hidden: string[] = [];
const restore: string[] = [];
function cleanup() {
  try {
    // Nothing this test did may travel to the office: drop the sync entries it produced on the vessel
    // (a running hours record that reached the office would come back with the next test vessel).
    if (startedAt) quiet(`DELETE FROM sync_field_log WHERE created_at >= '${startedAt}' AND coalesce(is_synced,false)=false;`);
    if (created.length) {
      const u = created.map((x) => `'${x}'`).join(',');
      quiet(`DELETE FROM sync_field_log WHERE row_uuid IN (${u});
        DELETE FROM approval_history WHERE subject_ref IN (${u});
        DELETE FROM work_orders WHERE wouuid IN (${u});`);
    }
    if (hidden.length) quiet(`UPDATE work_orders SET is_deleted=false WHERE wouuid IN (${hidden.map((x) => `'${x}'`).join(',')});`);
    for (const q of restore) quiet(q);
  } catch (e) { console.error('cleanup problem:', e); }
}

(async () => {
  hr('0. set-up');
  startedAt = sql(`SELECT now()::text`);
  // A Calendar Job that needs no office review and is not critical.
  const jobRow = sql(`SELECT j.id, j.juuid, coalesce(j.last_done_date::text,''), coalesce(j.next_due_date::text,'') FROM jobs j JOIN components c ON c.cuuid = j.component_id
    WHERE j.vessel_id='${V}' AND coalesce(j.is_deleted,false)=false AND coalesce(j.is_active,true)=true
      AND (j.criticality IS NULL OR j.criticality <> 'Yes') AND (c.critical IS NOT TRUE) AND j.level2_reviewer_rank_id IS NULL
      AND coalesce(jsonb_array_length(j.office_reviewer_role_ruids),0)=0 AND j.maintenance_basis='Calendar'
      AND j.frequency_value IS NOT NULL AND j.frequency_unit IS NOT NULL
    ORDER BY j.id DESC LIMIT 1`);
  check('a Calendar Job without office review exists on the vessel', !!jobRow, 'none found');
  const [jobId, juuid, jLast, jNext] = jobRow.split('|');
  restore.push(`UPDATE jobs SET last_done_date=${jLast ? `'${jLast}'` : 'NULL'}, next_due_date=${jNext ? `'${jNext}'` : 'NULL'} WHERE juuid='${juuid}';`);
  quiet(`UPDATE jobs SET last_done_date='2026-10-01', next_due_date='01-Nov-2026' WHERE juuid='${juuid}';`);
  const hide = sql(`SET sync.bypass_trigger='true'; UPDATE work_orders SET is_deleted=true WHERE job_id IN ('${jobId}','${juuid}') AND coalesce(is_deleted,false)=false AND status NOT IN ('Completed','Cancelled') RETURNING wouuid`);
  hidden.push(...hide.split('\n').map((s) => s.trim()).filter((s) => /^[0-9a-f-]{36}$/i.test(s)));

  // A spare with stock at one location.
  const stockRow = sql(`SELECT s.id, s.part_code, coalesce(s.part_number,''), l.location_id, l.qty, loc.location_name FROM spare_location_stock l JOIN spares s ON s.id = l.spare_id JOIN locations loc ON loc.id = l.location_id
    WHERE s.vessel_id='${V}' AND coalesce(l.is_deleted,false)=false AND l.location_id IS NOT NULL AND l.qty >= 6 ORDER BY l.qty DESC LIMIT 1`);
  check('a spare with at least 6 in stock at one location exists', !!stockRow, 'none found');
  const [spareId, partCode, partNumber, locationId, qty0s, locationName] = stockRow.split('|');
  const qty0 = Number(qty0s);
  const stock = () => Number(sql(`SELECT qty FROM spare_location_stock WHERE spare_id=${spareId} AND location_id=${locationId}`));
  const consumeRows = (wouuid: string) => sql(`SELECT count(*) FROM inventory_transactions WHERE reference_id='${wouuid}'`);
  const robRestore = sql(`SELECT coalesce(rob::text,'') FROM spares WHERE id=${spareId}`);
  restore.push(`UPDATE spare_location_stock SET qty=${qty0} WHERE spare_id=${spareId} AND location_id=${locationId};`);
  if (robRestore) restore.push(`UPDATE spares SET rob=${robRestore} WHERE id=${spareId};`);
  const spareLine = (q: number, deducted?: number) => [{ partCode, partNo: partNumber || partCode, quantityConsumed: q, locationId: Number(locationId), location: locationName, ...(deducted !== undefined ? { _deductedQty: deducted } : {}) }];

  hr('C1. Calendar work order generated from the Job');
  const g = await call('POST', `/jobs/${jobId}/generate-wo`, { reason: 'Planning' }, CE);
  check('work order generated', g.status === 201 && !!g.json?.wouuid, g.text.slice(0, 200));
  const w = g.json; created.push(w.wouuid);
  const due = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  await call('PATCH', `/work-orders/${w.id}`, { dueDate: due, nextDueDate: due }, CE);
  check('new work order is open (not completed, not pending)', ['Active', 'Due', 'Due (Grace P)', 'Overdue'].includes(wo(w.wouuid, 'status')), wo(w.wouuid, 'status'));

  hr('C2. Spares: stock reduces at save, once');
  const partB = { startDateTime: now(), performedBy: 'Third Engineer', noOfPersons: 2, totalTimeHours: 3, manhours: 6, workCarriedOut: `${TAG} work carried out` };
  const s1 = await call('PATCH', `/work-orders/${w.id}`, { ...partB, consumedSpareParts: spareLine(3) }, THIRD);
  check('save with 3 consumed accepted', s1.status < 300, s1.text.slice(0, 200));
  check('stock reduced by 3 at save', stock() === qty0 - 3, `stock ${stock()} (was ${qty0})`);
  const stored1 = wo(w.wouuid, `consumed_spare_parts::text`);
  check('the work order records the deducted quantity', /"_deductedQty":\s*3/.test(stored1), stored1.slice(0, 200));
  await call('PATCH', `/work-orders/${w.id}`, { ...partB, consumedSpareParts: spareLine(3, 3) }, THIRD);
  check('saving the same line again does not reduce stock again', stock() === qty0 - 3, `stock ${stock()}`);
  await call('PATCH', `/work-orders/${w.id}`, { ...partB, consumedSpareParts: spareLine(2, 3) }, THIRD);
  check('lowering the quantity to 2 returns 1 to stock', stock() === qty0 - 2, `stock ${stock()}`);

  hr('C3. Number of persons');
  const p0 = await call('PATCH', `/work-orders/${w.id}`, { ...partB, noOfPersons: 0, consumedSpareParts: spareLine(2, 2) }, THIRD);
  check('0 persons is refused', p0.status === 400 && /positive integer/i.test(p0.text), p0.text.slice(0, 200));

  hr('C4. Submit');
  const submit = () => call('PATCH', `/work-orders/${w.id}`, { ...partB, consumedSpareParts: spareLine(2, 2), status: 'Pending Approval', approvalAction: 'submitted', completionDateTime: now(), dateCompleted: now() }, THIRD);
  const sub = await submit();
  check('submit → Pending Approval', sub.status < 300 && wo(w.wouuid, 'status') === 'Pending Approval', wo(w.wouuid, 'status'));
  check('stock unchanged by submit', stock() === qty0 - 2, `stock ${stock()}`);
  const edit = await call('PATCH', `/work-orders/${w.id}`, { status: 'Completed', approvalAction: 'approved', workCarriedOut: `${TAG} changed by approver` }, CE);
  check('Part B cannot be changed inside the approval', edit.status === 400 && codeOf(edit) === 'PENDING_APPROVAL_EXECUTION_FIELDS_READ_ONLY', edit.text.slice(0, 200));

  hr('C5. Reject');
  const rej = await call('PATCH', `/work-orders/${w.id}`, { status: 'Rejected', approvalAction: 'rejected', rejectionComments: `${TAG} please redo` }, CE);
  const afterRej = wo(w.wouuid, `status, coalesce(was_rejected::text,''), coalesce(completion_date_time::text,''), coalesce(performed_by,''), coalesce(no_of_persons::text,''), coalesce(work_carried_out,''), coalesce(start_date_time::text,'')`).split('|');
  check('reject accepted', rej.status < 300, rej.text.slice(0, 200));
  check('rejected work order is back in Due with "was rejected"', afterRej[0] === 'Due' && afterRej[1] === 'true', afterRej.join(' | '));
  check('completion date cleared on rejection', afterRej[2] === '', afterRej[2]);
  check('performed by, persons, work carried out and start date kept on rejection', afterRej[3] === 'Third Engineer' && afterRej[4] === '2' && afterRej[5].includes(TAG) && afterRej[6] !== '', afterRej.join(' | '));
  check('stock NOT returned on rejection', stock() === qty0 - 2, `stock ${stock()}`);
  const hist = (await call('GET', `/work-orders/${w.id}/rejection-history`, undefined, CE)).json;
  check('rejection history has the comment', Array.isArray(hist) && hist.some((h: any) => String(h.rejectionComments ?? '').includes(TAG)), JSON.stringify(hist).slice(0, 200));

  hr('C6. Resubmit and approve');
  const sub2 = await submit();
  check('resubmit → Pending Approval', sub2.status < 300 && wo(w.wouuid, 'status') === 'Pending Approval', wo(w.wouuid, 'status'));
  const appr = await call('PATCH', `/work-orders/${w.id}`, { status: 'Completed', approvalAction: 'approved', approver: 'Chief Engineer', approverRemarks: `${TAG} ok` }, CE);
  check('approve → Completed', appr.status < 300 && wo(w.wouuid, 'status') === 'Completed', `${appr.text.slice(0, 160)} · status ${wo(w.wouuid, 'status')}`);
  const jobAfter = sql(`SELECT coalesce(last_done_date::text,''), coalesce(next_due_date::text,'') FROM jobs WHERE juuid='${juuid}'`).split('|');
  check('the Job moved to the next cycle (last done = today, next due later)', jobAfter[0] !== '2026-10-01' && jobAfter[1] !== '01-Nov-2026', jobAfter.join(' | '));
  check('one maintenance history row for the work order', sql(`SELECT count(*) FROM component_maintenance_history WHERE work_order_id='${w.wouuid}'`) === '1');
  check('stock not reduced again at approval', stock() === qty0 - 2, `stock ${stock()}`);
  console.log(`   inventory transactions recorded for the work order: ${consumeRows(w.wouuid)}`);

  hr('R1. Running Hours work order: the counter moves at approval only');
  const rhRow = sql(`SELECT j.id, j.juuid, c.cuuid, greatest(coalesce(c.rh_current_master::numeric,0), coalesce(c.current_cumulative_rh::numeric,0))::text, coalesce(j.last_done_rh::text,''), coalesce(j.next_due_rh::text,''), coalesce(j.last_done_date::text,''), coalesce(j.interval_running_hour::text,'')
    FROM jobs j JOIN components c ON c.cuuid = j.component_id
    WHERE j.vessel_id='${V}' AND coalesce(j.is_deleted,false)=false AND coalesce(j.is_active,true)=true AND j.maintenance_basis='Running Hours'
      AND c.rh_counter_type='MASTER' AND coalesce(j.interval_running_hour,0) > 0
      AND (j.criticality IS NULL OR j.criticality <> 'Yes') AND (c.critical IS NOT TRUE) AND j.level2_reviewer_rank_id IS NULL
      AND coalesce(jsonb_array_length(j.office_reviewer_role_ruids),0)=0
    ORDER BY j.id DESC LIMIT 1`);
  if (!rhRow) {
    console.log('   SKIPPED: no Running Hours Job on a MASTER counter component without office review on this vessel');
  } else {
    const [rJobId, rJuuid, cuuid, rhNowS, rLastRh, rNextRh, rLastDate] = rhRow.split('|');
    const rhNow = Math.floor(Number(rhNowS) || 0);
    // The component's counter state is put back exactly, including "last updated" (one running hours update per day is allowed).
    const lit = (v: string) => (v === '' ? 'NULL' : `'${v.replace(/'/g, "''")}'`);
    const compRestore = sql(`SELECT coalesce(rh_current_master::text,''), coalesce(current_cumulative_rh::text,''), coalesce(rh_master_updated_at::text,''), coalesce(last_updated::text,''), coalesce(rh_master_update_source,''), coalesce(rh_master_updated_by,'') FROM components WHERE cuuid='${cuuid}'`).split('|');
    restore.push(`UPDATE components SET rh_current_master=${lit(compRestore[0])}, current_cumulative_rh=${lit(compRestore[1] || '0')}, rh_master_updated_at=${lit(compRestore[2])}, last_updated=${lit(compRestore[3])}, rh_master_update_source=${lit(compRestore[4])}, rh_master_updated_by=${lit(compRestore[5])} WHERE cuuid='${cuuid}';`);
    restore.push(`UPDATE jobs SET last_done_rh=${rLastRh ? `'${rLastRh}'` : 'NULL'}, next_due_rh=${rNextRh ? `'${rNextRh}'` : 'NULL'}, last_done_date=${rLastDate ? `'${rLastDate}'` : 'NULL'} WHERE juuid='${rJuuid}';`);
    const auditBefore = sql(`SELECT count(*) FROM running_hours_audit WHERE component_id='${cuuid}'`);
    restore.push(`DELETE FROM running_hours_audit WHERE component_id='${cuuid}' AND entered_at_utc > now() - interval '2 hours' AND (SELECT count(*) FROM running_hours_audit WHERE component_id='${cuuid}') > ${auditBefore};`);
    const hideR = sql(`SET sync.bypass_trigger='true'; UPDATE work_orders SET is_deleted=true WHERE job_id IN ('${rJobId}','${rJuuid}') AND coalesce(is_deleted,false)=false AND status NOT IN ('Completed','Cancelled') RETURNING wouuid`);
    hidden.push(...hideR.split('\n').map((s) => s.trim()).filter((s) => /^[0-9a-f-]{36}$/i.test(s)));
    const gr = await call('POST', `/jobs/${rJobId}/generate-wo`, { reason: 'Planning' }, CE);
    check('Running Hours work order generated', gr.status === 201 && !!gr.json?.wouuid, gr.text.slice(0, 220));
    if (gr.json?.wouuid) {
      const rw = gr.json; created.push(rw.wouuid);
      const reading = rhNow + 5;
      const lastDone = Math.floor(Number(rLastRh) || 0);
      const completionRh = Math.min(reading, Math.max(lastDone + 1, rhNow + 2));
      const counter = () => Math.floor(Number(sql(`SELECT greatest(coalesce(rh_current_master::numeric,0), coalesce(current_cumulative_rh::numeric,0))::text FROM components WHERE cuuid='${cuuid}'`)) || 0);
      const body = { startDateTime: now(), performedBy: 'Third Engineer', noOfPersons: 1, totalTimeHours: 1, manhours: 1, workCarriedOut: `${TAG} rh work`,
        runningHours: String(reading), currentReading: String(reading), currentReadingDate: now().slice(0, 10), woCompletionRh: String(completionRh), consumedSpareParts: [] };
      const rs = await call('PATCH', `/work-orders/${rw.id}`, { ...body, status: 'Pending Approval', approvalAction: 'submitted', completionDateTime: now(), dateCompleted: now() }, THIRD);
      check('submit → Pending Approval', rs.status < 300 && wo(rw.wouuid, 'status') === 'Pending Approval', `${rs.text.slice(0, 200)} · ${wo(rw.wouuid, 'status')}`);
      check('component counter NOT moved by submit', counter() === rhNow, `counter ${counter()} (was ${rhNow})`);
      const ra = await call('PATCH', `/work-orders/${rw.id}`, { status: 'Completed', approvalAction: 'approved', approver: 'Chief Engineer', approverRemarks: `${TAG} ok`,
        skippedCyclesJustification: `${TAG} justification text of more than thirty characters`, ceApprovalRemarks: `${TAG} chief engineer remarks long enough` }, CE);
      check('approve → Completed', ra.status < 300 && wo(rw.wouuid, 'status') === 'Completed', `${ra.text.slice(0, 220)} · ${wo(rw.wouuid, 'status')}`);
      check('component counter moved to the reading at approval', counter() === reading, `counter ${counter()} (reading ${reading})`);
      const jr = sql(`SELECT coalesce(last_done_rh::text,''), coalesce(next_due_rh::text,'') FROM jobs WHERE juuid='${rJuuid}'`).split('|');
      check("the Job's last done RH = the WO Completion RH", Math.floor(Number(jr[0])) === completionRh, `job ${jr.join(' | ')} · completion RH ${completionRh}`);
      check('one more running hours record for the component', Number(sql(`SELECT count(*) FROM running_hours_audit WHERE component_id='${cuuid}'`)) === Number(auditBefore) + 1);
    }
  }

  cleanup();
  console.log(`\n${fails === 0 ? 'ALL PASS' : 'FAILURES'} — ${passes} passed, ${fails} failed`);
  process.exit(fails === 0 ? 0 : 1);
})().catch((e) => { console.error(e); cleanup(); process.exit(1); });
