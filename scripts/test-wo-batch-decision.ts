/**
 * Regression harness — Work Order Batching, Stage 3: submit, approve and reject a batch (9-Dec-2026).
 * Needs the office + vessel pair built from this tree (single-tenant test pair):
 *   office AE_TEST_BASE (default :5077, DB pms_ae_test) · vessel AE_TEST_SHIP_BASE (default :5177, container AE_TEST_SHIP)
 *
 *   D1  A work order that changed after linking stops the submit; a postponement request is allowed on the
 *       Master; a submit that stopped half way is finished by pressing Submit again.
 *   D2  Check first: one work order fails, nothing is submitted. Then all go to Pending Approval together;
 *       the Master's details are copied, persons / time / manhours are 0 on Inherited work orders.
 *   D3  A work order of a batch cannot be approved or rejected on its own, nor by Bulk Approve.
 *   D4  The Master rejected: every work order rejected, the batch stays together, details kept; resubmit.
 *   D5  Office review of a batch: approved on board, Pending Office Review, office approves one and sends
 *       one back (it leaves the batch); office sends the Master back and the waiting ones go back with it.
 *   D6  Approve with one rejected: the rejected Inherited work order leaves the batch with its details and is
 *       completed alone; stock reduced once per spare line; a shared meter is updated once; each approved
 *       work order has its own history entry and its Job moved on.
 * Refuses an office DB not ending in _test. Removes what it creates on both sides.
 *   npx tsx scripts/test-wo-batch-decision.ts
 */
import { Pool } from 'pg';
import { execSync } from 'child_process';
import { readFileSync } from 'fs';

const SHORE = process.env.AE_TEST_BASE || 'http://localhost:5077/technical/api';
const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const DB = process.env.AE_TEST_DB || 'pms_ae_test';
const CONTAINER = process.env.AE_TEST_SHIP || 'pms-ship-wb6';
if (!DB.endsWith('_test')) { console.error(`refusing: database '${DB}' is not a *_test database`); process.exit(2); }
const pool = new Pool({ connectionString: `postgres://postgres:admin123@localhost:5432/${DB}` });
const shoreSql = async (q: string, p: any[] = []) => (await pool.query(q, p)).rows;
const shipSql = (q: string): string =>
  execSync(`docker exec -i ${CONTAINER} su postgres -c "psql -d pms_arch_ship -tA -F '|'"`, { encoding: 'utf8', input: q + '\n' }).trim();
const shipQuiet = (q: string) => shipSql(`SET sync.bypass_trigger='true'; ${q}`);

const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86'; // WK Frontier Pilot
const TAG = 'WBD';
const ADMIN = { id: 'wbd-admin', name: 'WBD Admin', role: 'Sail Admin', type: 'Office', rank: 'Technical Superintendent' };
const CE = { id: 'wbd-ce', name: 'WBD Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
const THIRD = { id: 'wbd-3e', name: 'WBD Third Engineer', role: 'Vessel User', type: 'Ship', rank: 'Third Engineer' };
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
const testJobs: Array<{ id: string; juuid: string }> = [];
const shoreRestore: Array<() => Promise<void>> = [];
let startedAt = '';
const hidden: string[] = [];
const shipRestore: string[] = [];
const inList = (u: string[]) => u.map((x) => `'${x}'`).join(',');

async function cleanup() {
  try {
    // Work orders generated for the next cycle of the test Jobs (after an approval) are removed too.
    if (testJobs.length && startedAt) {
      const keys = inList([...testJobs.map((j) => j.id), ...testJobs.map((j) => j.juuid)]);
      const extra = shipSql(`SELECT wouuid FROM work_orders WHERE job_id IN (${keys}) AND created_at >= '${startedAt}'`).split(NL).map((s) => s.trim()).filter((s) => /^[0-9a-f-]{36}$/i.test(s));
      for (const u of extra) if (!created.includes(u)) created.push(u);
    }
    if (created.length) {
      const u = inList(created);
      shipQuiet(`DELETE FROM sync_field_log WHERE row_uuid IN (${u}) OR row_uuid IN (SELECT woluuid FROM work_order_links WHERE master_wo_id IN (${u}) OR inherited_wo_id IN (${u}));
        DELETE FROM work_order_links WHERE master_wo_id IN (${u}) OR inherited_wo_id IN (${u});
        DELETE FROM approval_history WHERE subject_ref IN (${u});
        DELETE FROM work_order_postponements WHERE work_order_id IN (${u});
        DELETE FROM work_orders WHERE wouuid IN (${u});`);
      await shoreSql(`DELETE FROM apprv_request_slots WHERE requuid IN (SELECT requuid FROM apprv_requests WHERE subject_ref = ANY($1))`, [created]).catch(() => {});
      await shoreSql(`DELETE FROM apprv_requests WHERE subject_ref = ANY($1)`, [created]).catch(() => {});
      await shoreSql(`DELETE FROM work_order_postponements WHERE work_order_id = ANY($1)`, [created]).catch(() => {});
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
    for (const f of shoreRestore) await f();
  } catch (e) { console.error('cleanup problem:', e); }
}

(async () => {
  hr('0. set-up');
  startedAt = shipSql(`SELECT now()::text`);
  check('baseline sync', (await sync('baseline')).success === true);
  const pickJobs = (basis: string, extra: string, limit: number) => shipSql(`SELECT j.id, j.juuid, c.cuuid, coalesce(j.last_done_date::text,''), coalesce(j.next_due_date::text,''), coalesce(j.last_done_rh::text,''), coalesce(j.next_due_rh::text,'')
    FROM jobs j JOIN components c ON c.cuuid = j.component_id
    WHERE j.vessel_id='${V}' AND coalesce(j.is_deleted,false)=false AND coalesce(j.is_active,true)=true
      AND (j.criticality IS NULL OR j.criticality <> 'Yes') AND (c.critical IS NOT TRUE) AND j.level2_reviewer_rank_id IS NULL
      AND coalesce(jsonb_array_length(j.office_reviewer_role_ruids),0)=0 AND j.maintenance_basis='${basis}' AND j.department='Engine' ${extra}
      AND NOT EXISTS (SELECT 1 FROM job_component_links l WHERE l.job_id = j.juuid AND l.component_id <> j.component_id)
    ORDER BY j.id LIMIT ${limit}`).split(NL).filter(Boolean).map((l) => { const [id, juuid, cuuid, last, next, lastRh, nextRh] = l.split('|'); return { id, juuid, cuuid, last, next, lastRh, nextRh }; });
  const cal = pickJobs('Calendar', `AND j.frequency_value IS NOT NULL AND j.frequency_unit IS NOT NULL`, 12);
  const meterRow = shipSql(`SELECT j.component_id FROM jobs j JOIN components c ON c.cuuid=j.component_id
    WHERE j.vessel_id='${V}' AND coalesce(j.is_deleted,false)=false AND coalesce(j.is_active,true)=true AND j.maintenance_basis='Running Hours' AND j.department='Engine'
      AND c.rh_counter_type='MASTER' AND coalesce(j.interval_running_hour,0) > 0 AND (j.criticality IS NULL OR j.criticality <> 'Yes') AND (c.critical IS NOT TRUE)
      AND j.level2_reviewer_rank_id IS NULL AND coalesce(jsonb_array_length(j.office_reviewer_role_ruids),0)=0
      AND NOT EXISTS (SELECT 1 FROM job_component_links l WHERE l.job_id = j.juuid AND l.component_id <> j.component_id)
    GROUP BY j.component_id HAVING count(*) >= 2 ORDER BY count(*) DESC LIMIT 1`);
  const rhSame = meterRow ? pickJobs('Running Hours', `AND j.component_id='${meterRow}' AND coalesce(j.interval_running_hour,0) > 0`, 2) : [];
  check('twelve Calendar Jobs and two Running Hours Jobs on one meter exist on the vessel', cal.length === 12 && rhSame.length === 2, `calendar ${cal.length}, running hours on one meter ${rhSame.length}`);
  const jobs = [...cal, ...rhSame];
  testJobs.push(...jobs.map((j) => ({ id: j.id, juuid: j.juuid })));
  const lit = (v: string) => (v === '' ? 'NULL' : `'${v.replace(/'/g, "''")}'`);
  shipRestore.push(...jobs.map((j) => `UPDATE jobs SET last_done_date=${lit(j.last)}, next_due_date=${lit(j.next)}, last_done_rh=${lit(j.lastRh)}, next_due_rh=${lit(j.nextRh)} WHERE juuid='${j.juuid}';`));
  const shoreJobs = await shoreSql(`SELECT juuid, last_done_date, next_due_date FROM jobs WHERE juuid = ANY($1)`, [jobs.map((j) => j.juuid)]);
  shoreRestore.push(async () => { for (const j of shoreJobs) await shoreSql(`UPDATE jobs SET last_done_date=$2, next_due_date=$3 WHERE juuid=$1`, [j.juuid, j.last_done_date, j.next_due_date]); });
  shipQuiet(`UPDATE jobs SET last_done_date='2026-10-01', next_due_date='25-Dec-2026' WHERE juuid IN (${inList(cal.map((j) => j.juuid))});`);
  const hide = shipSql(`SET sync.bypass_trigger='true'; UPDATE work_orders SET is_deleted=true WHERE (job_id IN (${inList(jobs.map((j) => j.juuid))}) OR job_id IN (${inList(jobs.map((j) => j.id))})) AND coalesce(is_deleted,false)=false AND status NOT IN ('Completed','Cancelled') RETURNING wouuid`);
  hidden.push(...hide.split(NL).map((s) => s.trim()).filter((s) => /^[0-9a-f-]{36}$/i.test(s)));
  if (hidden.length) await shoreSql(`UPDATE work_orders SET is_deleted=true WHERE wouuid = ANY($1)`, [hidden]);
  const wos: TestWo[] = [];
  for (const j of jobs) {
    const g = await call(SHIP, 'POST', `/jobs/${j.id}/generate-wo`, { reason: 'Planning' }, CE);
    if (g.json?.wouuid) { created.push(g.json.wouuid); wos.push({ id: g.json.id, wouuid: g.json.wouuid, workOrderNo: g.json.workOrderNo, jobId: j.id, juuid: j.juuid, componentId: j.cuuid }); }
  }
  check('fourteen work orders generated on the vessel', wos.length === 14, `generated ${wos.length}`);
  const [E0, E1, B0, B1, C0, C1, C2, F0, F1, A0, A1, A2, R1, R2] = wos;
  const grant = (role: string, edit: boolean) => shipQuiet(`INSERT INTO adm_role_menu_access (role_ruid, menu_muid, can_view, can_create, can_edit, can_delete, is_deleted)
    SELECT r.ruid, m.muid, true, false, ${edit}, false, false FROM admn_role_master r CROSS JOIN adm_menumaster_ac m
    WHERE r.assigned_role='${role}' AND m.name='pms-work-orders'
    ON CONFLICT (role_ruid, menu_muid) DO UPDATE SET can_view=true, can_edit=${edit}, is_deleted=false;`);
  const rightsBefore = shipSql(`SELECT a.id FROM adm_role_menu_access a JOIN admn_role_master r ON r.ruid=a.role_ruid WHERE r.assigned_role IN ('Vessel Admin','Vessel User')`).split(NL).filter(Boolean);
  shipRestore.push(`DELETE FROM adm_role_menu_access WHERE role_ruid IN (SELECT ruid FROM admn_role_master WHERE assigned_role IN ('Vessel Admin','Vessel User'))${rightsBefore.length ? ` AND id NOT IN (${rightsBefore.join(',')})` : ''};`);
  grant('Vessel Admin', true); grant('Vessel User', true);

  const now = () => new Date().toISOString();
  const today = now().slice(0, 10);
  const codeOf = (r: any) => r.json?.code ?? r.json?.details?.code;
  const col = (w: TestWo, c: string) => shipSql(`SELECT coalesce((${c})::text,'') FROM work_orders WHERE wouuid='${w.wouuid}'`);
  const status = (w: TestWo) => col(w, 'status');
  const linked = (w: TestWo) => shipSql(`SELECT count(*) FROM work_order_links WHERE inherited_wo_id='${w.wouuid}' AND is_deleted=false`) === '1';
  const mkBatch = async (m: TestWo, members: TestWo[]) => (await call(SHIP, 'POST', '/work-order-batches', { masterId: m.id, workOrderIds: members.map((x) => x.id), source: 'planner' }, CE)).status === 200;
  const masterBody = (extra: Record<string, unknown> = {}) => ({ startDateTime: now(), completionDateTime: now(), dateCompleted: now(), performedBy: 'Third Engineer', executionAssignedTo: 'Third Engineer',
    noOfPersons: '2', totalTimeHours: '3', manhours: '6', workCarriedOut: `${TAG} work carried out on the whole batch`, consumedSpareParts: [], ...extra });
  const submit = (m: TestWo, body: any, who: any = THIRD) => call(SHIP, 'POST', `/work-order-batches/${m.id}/submit`, body === null ? {} : { master: body }, who);
  const ok = { ceApprovalRemarks: `${TAG} chief engineer remarks long enough`, skippedCyclesJustification: `${TAG} justification text of more than thirty characters` };
  const approve = { action: 'approve', ...ok };
  const decide = (base: string, m: TestWo, decisions: Record<string, any>, who: any = CE) => call(base, 'POST', `/work-order-batches/${m.id}/decide`, { decisions }, who);
  const view = async (base: string, w: TestWo, who: any = CE) => (await call(base, 'GET', `/work-order-batches/decision/${w.wouuid}`, undefined, who)).json?.decision;

  hr('D1. Changed after linking · postponement · finishing a submit that stopped half way');
  check('batch E made (Master + 1)', await mkBatch(E0, [E1]));
  shipQuiet(`UPDATE work_orders SET status='Postponed' WHERE wouuid='${E1.wouuid}';`);
  const d1a = await submit(E0, masterBody());
  check('a work order that was postponed after linking stops the submit', d1a.status === 400 && codeOf(d1a) === 'BATCH_WORK_ORDER_CHANGED' && /Remove it from the batch/.test(d1a.text), d1a.text.slice(0, 260));
  check('and nothing was submitted', status(E0) !== 'Pending Approval' && status(E1) === 'Postponed', `${status(E0)} / ${status(E1)}`);
  shipQuiet(`UPDATE work_orders SET status='Due' WHERE wouuid='${E1.wouuid}';`);
  const pp1 = await call(SHIP, 'POST', `/work-orders/${E1.id}/postpone-request`, { nextDueDate: '2027-01-20', reason: `${TAG} postpone` }, CE);
  check('an Inherited work order cannot be postponed', pp1.status === 400 && /Inherited work order/i.test(pp1.text) && status(E1) === 'Due', pp1.text.slice(0, 200));
  const pp0 = await call(SHIP, 'POST', `/work-orders/${E0.id}/postpone-request`, { nextDueDate: '2027-01-20', postponedDate: '2027-01-20', reason: `${TAG} postpone`, postponementReason: 'Awaiting Spares', postponementRemarks: `${TAG}` }, CE);
  check('the batch rules do not refuse a postponement request on the Master', !/^BATCH_/.test(String(codeOf(pp0) ?? '')) && !/Inherited work order/i.test(pp0.text), pp0.text.slice(0, 220));
  check('the Inherited work order stays linked', linked(E1));
  shipQuiet(`UPDATE work_orders SET status='Due' WHERE wouuid='${E0.wouuid}'; DELETE FROM work_order_postponements WHERE work_order_id='${E0.wouuid}';`);
  const d1b = await submit(E0, masterBody());
  check('batch E submitted', d1b.status === 200 && status(E0) === 'Pending Approval' && status(E1) === 'Pending Approval', d1b.text.slice(0, 260));
  // Simulate a submit that stopped after the Master: the Inherited work order is still with the crew.
  shipQuiet(`UPDATE work_orders SET status='Due', completion_date_time=NULL, date_completed=NULL WHERE wouuid='${E1.wouuid}';`);
  const v1 = await view(SHIP, E0);
  check('the approver sees that the submit is not finished', v1?.submitIncomplete === true, JSON.stringify(v1).slice(0, 200));
  const d1c = await decide(SHIP, E0, { [E0.id]: approve });
  check('approval is refused until the submit is finished', d1c.status === 400 && codeOf(d1c) === 'BATCH_SUBMIT_INCOMPLETE' && status(E0) === 'Pending Approval', d1c.text.slice(0, 220));
  const d1d = await submit(E0, null);
  check('pressing Submit again finishes the remaining work order only', d1d.status === 200 && d1d.json?.submitted?.length === 1 && d1d.json?.submitted?.[0]?.workOrderNo === E1.workOrderNo && status(E1) === 'Pending Approval', d1d.text.slice(0, 260));
  const d1e = await submit(E0, null);
  check('a batch that is fully submitted cannot be submitted again', d1e.status === 400 && codeOf(d1e) === 'BATCH_NOTHING_TO_SUBMIT', d1e.text.slice(0, 200));

  hr('D2. Check first, then all together');
  check('batch B made (Master + 1)', await mkBatch(B0, [B1]));
  const d2a = await submit(B0, masterBody({ workCarriedOut: '' }));
  check('a missing required field on the Master stops the submit', d2a.status === 400 && codeOf(d2a) === 'BATCH_SUBMIT_CHECK_FAILED' && /Work Carried Out/.test(d2a.text), d2a.text.slice(0, 260));
  const d2b = await submit(B0, masterBody({ noOfPersons: '0' }));
  check('0 persons on the Master is refused', d2b.status === 400 && codeOf(d2b) === 'BATCH_SUBMIT_CHECK_FAILED' && /positive integer/i.test(d2b.text), d2b.text.slice(0, 260));
  check('nothing was submitted', status(B0) !== 'Pending Approval' && status(B1) !== 'Pending Approval', `${status(B0)} / ${status(B1)}`);
  await call(SHIP, 'POST', `/work-order-batches/${B0.id}/fill`, { members: { [B1.wouuid]: { jobExperienceNotes: `${TAG} notes of B1` } } }, CE);
  const body2 = masterBody();
  const d2c = await submit(B0, body2);
  check('batch B submitted: both in Pending Approval', d2c.status === 200 && d2c.json?.submitted?.length === 2 && status(B0) === 'Pending Approval' && status(B1) === 'Pending Approval', d2c.text.slice(0, 260));
  check("the Master's details are copied to the Inherited work order", col(B1, 'work_carried_out') === body2.workCarriedOut && col(B1, 'performed_by') === 'Third Engineer' && col(B1, 'completion_date_time').slice(0, 10) === today && col(B1, 'start_date_time') !== '', `${col(B1, 'work_carried_out')} | ${col(B1, 'performed_by')} | ${col(B1, 'completion_date_time')}`);
  check('persons, time and manhours are 0 on the Inherited work order, as entered on the Master', col(B1, 'no_of_persons') === '0' && col(B1, 'total_time_hours') === '0' && col(B1, 'manhours') === '0' && col(B0, 'no_of_persons') === '2' && col(B0, 'manhours') === '6', `${col(B1, 'no_of_persons')}/${col(B1, 'total_time_hours')}/${col(B1, 'manhours')} · master ${col(B0, 'no_of_persons')}`);
  check('its own notes are saved on it and its draft is cleared', col(B1, 'job_experience_notes') === `${TAG} notes of B1` && col(B1, 'draft_execution_data') === '', `${col(B1, 'job_experience_notes')} | ${col(B1, 'draft_execution_data')}`);
  const lock = await call(SHIP, 'POST', `/work-order-batches/${B0.id}/remove`, { workOrderId: B1.id }, CE);
  check('the batch is locked after submit', lock.status === 400 && codeOf(lock) === 'BATCH_LOCKED', lock.text.slice(0, 200));

  hr('D3. Decided through the batch only');
  const n1 = await call(SHIP, 'PATCH', `/work-orders/${B0.id}`, { status: 'Completed', approvalAction: 'approved', ...ok }, CE);
  check('the Master cannot be approved on its own', n1.status === 400 && codeOf(n1) === 'BATCH_DECIDE_AS_BATCH' && status(B0) === 'Pending Approval', n1.text.slice(0, 220));
  const n2 = await call(SHIP, 'PATCH', `/work-orders/${B1.id}`, { status: 'Rejected', approvalAction: 'rejected', rejectionComments: 'x' }, CE);
  check('an Inherited work order cannot be rejected on its own', n2.status === 400 && codeOf(n2) === 'BATCH_INHERITED_LOCKED' && status(B1) === 'Pending Approval', n2.text.slice(0, 220));
  const n3 = await call(SHIP, 'POST', `/work-orders/bulk-approve`, { workOrderIds: [B0.id, B1.id], approver: 'Chief Engineer', approverRemarks: ok.ceApprovalRemarks, skippedCyclesJustification: ok.skippedCyclesJustification }, CE);
  check('Bulk Approve refuses the work orders of a batch', status(B0) === 'Pending Approval' && status(B1) === 'Pending Approval' && /batch approval/.test(n3.text), n3.text.slice(0, 260));
  const v3 = await view(SHIP, B1);
  check('the approver sees the batch: two work orders waiting', v3?.pendingApproval === 2 && v3?.rows?.length === 2 && v3?.rows?.[0]?.role === 'master', JSON.stringify(v3).slice(0, 260));
  const n4 = await decide(SHIP, B0, { [B0.id]: approve });
  check('a decision is needed for every waiting work order', n4.status === 400 && codeOf(n4) === 'BATCH_DECISION_MISSING', n4.text.slice(0, 200));
  const n5 = await decide(SHIP, B0, { [B0.id]: approve, [B1.id]: { action: 'reject', rejectionComments: ' ' } });
  check('rejection comments are required, and nothing is decided', n5.status === 400 && codeOf(n5) === 'BATCH_DECISION_CHECK_FAILED' && status(B0) === 'Pending Approval', n5.text.slice(0, 220));
  const n6 = await decide(SHIP, B0, { [B0.id]: approve, [B1.id]: approve }, { ...THIRD, role: 'No Rights Role' });
  check('a role without rights cannot decide', n6.status === 403 && status(B0) === 'Pending Approval', n6.text.slice(0, 200));

  hr('D4. The Master rejected');
  const r1 = await decide(SHIP, B0, { [B0.id]: { action: 'reject', rejectionComments: `${TAG} wrong date on the Master` }, [B1.id]: approve });
  check('Master rejected: both work orders are back with the crew', r1.status === 200 && r1.json?.masterRejected === true && status(B0) === 'Due' && status(B1) === 'Due' && col(B0, 'was_rejected') === 'true' && col(B1, 'was_rejected') === 'true', `${r1.text.slice(0, 200)} · ${status(B0)}/${status(B1)}`);
  check('the Inherited work order says why', /Rejected together with the Master/.test(col(B1, 'rejection_comments')), col(B1, 'rejection_comments'));
  check('the batch stays together', linked(B1));
  check('the details stay filled (work, performed by, start; completion date kept for the form)', col(B1, 'work_carried_out') === body2.workCarriedOut && col(B1, 'start_date_time') !== '' && /completionDateTime/.test(col(B1, 'draft_execution_data')) && /completionDateTime/.test(col(B0, 'draft_execution_data')), `${col(B1, 'draft_execution_data')}`);
  const r2 = await submit(B0, masterBody({ workCarriedOut: `${TAG} corrected work carried out on the batch` }));
  check('the corrected batch is submitted again', r2.status === 200 && status(B0) === 'Pending Approval' && status(B1) === 'Pending Approval' && col(B1, 'was_rejected') !== 'true' && col(B1, 'work_carried_out') === `${TAG} corrected work carried out on the batch`, `${r2.text.slice(0, 200)} · ${col(B1, 'work_carried_out')}`);

  hr('D5. Office review of a batch');
  const role = (await shoreSql(`SELECT ruid FROM admn_role_master WHERE is_active=true AND is_deleted=false AND roletype <> 'Ship' ORDER BY assigned_role LIMIT 1`))[0]?.ruid;
  const cfg = JSON.stringify({ roles: [role], rule: 'any' });
  check('batch C made (Master + 2) and batch F made (Master + 1)', (await mkBatch(C0, [C1, C2])) && (await mkBatch(F0, [F1])));
  shipQuiet(`UPDATE work_orders SET office_review_config='${cfg}'::jsonb WHERE wouuid IN (${inList([C0, C1, F0, F1].map((w) => w.wouuid))});`);
  check('batches C and F submitted', (await submit(C0, masterBody())).status === 200 && (await submit(F0, masterBody())).status === 200);
  const o1 = await decide(SHIP, C0, { [C0.id]: approve, [C1.id]: approve, [C2.id]: approve });
  check('approved on board: two go to office review, the one without office review is completed', o1.status === 200 && status(C0) === 'Pending Office Review' && status(C1) === 'Pending Office Review' && status(C2) === 'Completed', `${o1.text.slice(0, 200)} · ${status(C0)}/${status(C1)}/${status(C2)}`);
  const o2 = await decide(SHIP, F0, { [F0.id]: approve, [F1.id]: approve });
  check('batch F approved on board: both in office review', o2.status === 200 && status(F0) === 'Pending Office Review' && status(F1) === 'Pending Office Review');
  const lk = await call(SHIP, 'PATCH', `/work-orders/${C0.id}`, { draftExecutionData: { jobExperienceNotes: 'during review' } }, THIRD);
  check('a work order of the batch is locked for the crew during office review', lk.status === 400, lk.text.slice(0, 200));
  await sync('D5a');
  const shoreStatus = async (w: TestWo) => (await shoreSql(`SELECT status FROM work_orders WHERE wouuid=$1`, [w.wouuid]))[0]?.status;
  const sv = await view(SHORE, C0, ADMIN);
  check('office: the batch arrived with two work orders waiting for office review', sv?.pendingOfficeReview === 2 && sv?.rows?.length === 3, JSON.stringify(sv).slice(0, 260));
  const o3 = await call(SHORE, 'POST', `/work-order-batches/${C0.wouuid}/office-review`, { decisions: { [C1.wouuid]: { action: 'reject', comments: '' } } }, ADMIN);
  check('office: sending back needs comments', o3.status === 400, o3.text.slice(0, 200));
  const o4 = await call(SHORE, 'POST', `/work-order-batches/${C0.wouuid}/office-review`, { decisions: { [C0.wouuid]: { action: 'approve', comments: `${TAG} office ok` }, [C1.wouuid]: { action: 'reject', comments: `${TAG} photos missing` } } }, ADMIN);
  check('office: Master approved, one Inherited work order sent back', o4.status === 200 && (await shoreStatus(C0)) === 'Completed' && (await shoreStatus(C1)) === 'Reopened', `${o4.text.slice(0, 260)} · ${await shoreStatus(C0)}/${await shoreStatus(C1)}`);
  const shoreLinked = async (w: TestWo) => (await shoreSql(`SELECT count(*)::int n FROM work_order_links WHERE inherited_wo_id=$1 AND is_deleted=false`, [w.wouuid]))[0].n === 1;
  check('office: the work order sent back has left the batch; the other stays', !(await shoreLinked(C1)) && (await shoreLinked(C2)));
  const o5 = await call(SHORE, 'POST', `/work-order-batches/${F0.wouuid}/office-review`, { decisions: { [F0.wouuid]: { action: 'reject', comments: `${TAG} wrong work description` } } }, ADMIN);
  check('office: the Master sent back takes the waiting Inherited work order with it; the batch stays together', o5.status === 200 && (await shoreStatus(F0)) === 'Reopened' && (await shoreStatus(F1)) === 'Reopened' && (await shoreLinked(F1)), `${o5.text.slice(0, 220)} · ${await shoreStatus(F0)}/${await shoreStatus(F1)}`);
  const office = await call(SHORE, 'POST', `/work-order-batches/${F0.wouuid}/office-review`, { decisions: { [F0.wouuid]: { action: 'approve' } } }, CE);
  check('office review of a batch is for office roles only', office.status === 403, office.text.slice(0, 160));
  await sync('D5b');
  check('vessel: office decisions arrived (Master completed, one sent back and out of the batch)', status(C0) === 'Completed' && status(C1) === 'Reopened' && !linked(C1) && linked(C2), `${status(C0)}/${status(C1)} linked C1=${linked(C1)}`);
  check('vessel: batch F is back with the crew, still together', status(F0) === 'Reopened' && status(F1) === 'Reopened' && linked(F1), `${status(F0)}/${status(F1)}`);
  const alone = await call(SHIP, 'PATCH', `/work-orders/${C1.id}`, { ...masterBody({ noOfPersons: '1', totalTimeHours: '1', manhours: '1' }), status: 'Pending Approval' }, THIRD);
  check('vessel: the work order sent back is corrected and submitted on its own', alone.status < 300 && status(C1) === 'Pending Approval', `${alone.text.slice(0, 220)} · ${status(C1)}`);
  const again = await submit(F0, masterBody({ workCarriedOut: `${TAG} work described again for the office` }));
  check('vessel: batch F is corrected and submitted again as a batch', again.status === 200 && status(F0) === 'Pending Approval' && status(F1) === 'Pending Approval', `${again.text.slice(0, 220)} · ${status(F0)}/${status(F1)}`);
  await sync('D5c');
  const conflicts = await shoreSql(`SELECT count(*)::int n FROM sync_conflicts WHERE row_uuid = ANY($1)`, [created]).catch(() => [{ n: -1 }]);
  check('no sync conflicts on the test work orders', conflicts[0].n <= 0, `conflicts=${conflicts[0].n}`);
  // From here on nothing may travel to the office (running hours and stock): what is not yet sent is dropped at the end.
  shipRestore.push(`DELETE FROM sync_field_log WHERE created_at >= '${shipSql(`SELECT now()::text`)}' AND coalesce(is_synced,false)=false;`);

  hr('D6. Approve with one rejected · stock · shared meter');
  const stockRow = shipSql(`SELECT s.id, s.part_code, coalesce(s.part_number,''), l.location_id, l.qty, loc.location_name, coalesce(s.rob::text,'') FROM spare_location_stock l JOIN spares s ON s.id = l.spare_id JOIN locations loc ON loc.id = l.location_id
    WHERE s.vessel_id='${V}' AND coalesce(l.is_deleted,false)=false AND l.location_id IS NOT NULL AND l.qty >= 8 ORDER BY l.qty DESC LIMIT 1`);
  const [spareId, partCode, partNumber, locationId, qty0s, locationName, rob0] = stockRow.split('|');
  const qty0 = Number(qty0s);
  shipRestore.push(`UPDATE spare_location_stock SET qty=${qty0} WHERE spare_id=${spareId} AND location_id=${locationId};`);
  if (rob0) shipRestore.push(`UPDATE spares SET rob=${rob0} WHERE id=${spareId};`);
  const stock = () => Number(shipSql(`SELECT qty FROM spare_location_stock WHERE spare_id=${spareId} AND location_id=${locationId}`));
  const spareLine = (q: number) => ({ partCode, partNo: partNumber || partCode, description: `${TAG} spare`, quantityConsumed: q, locationId: Number(locationId), location: locationName, comments: '' });
  const meter = R1.componentId;
  const compRestore = shipSql(`SELECT coalesce(rh_current_master::text,''), coalesce(current_cumulative_rh::text,''), coalesce(rh_master_updated_at::text,''), coalesce(last_updated::text,''), coalesce(rh_master_update_source,''), coalesce(rh_master_updated_by,'') FROM components WHERE cuuid='${meter}'`).split('|');
  shipRestore.push(`UPDATE components SET rh_current_master=${lit(compRestore[0])}, current_cumulative_rh=${lit(compRestore[1] || '0')}, rh_master_updated_at=${lit(compRestore[2])}, last_updated=${lit(compRestore[3])}, rh_master_update_source=${lit(compRestore[4])}, rh_master_updated_by=${lit(compRestore[5])} WHERE cuuid='${meter}';`);
  const auditCount = () => Number(shipSql(`SELECT count(*) FROM running_hours_audit WHERE component_id='${meter}'`));
  const audit0 = auditCount();
  shipRestore.push(`DELETE FROM running_hours_audit WHERE component_id='${meter}' AND entered_at_utc > now() - interval '3 hours' AND (SELECT count(*) FROM running_hours_audit WHERE component_id='${meter}') > ${audit0};`);
  const counter = () => Math.floor(Number(shipSql(`SELECT greatest(coalesce(rh_current_master::numeric,0), coalesce(current_cumulative_rh::numeric,0))::text FROM components WHERE cuuid='${meter}'`)) || 0);
  const counter0 = counter();
  const reading = counter0 + 4;
  const lastRh = (w: TestWo) => Math.floor(Number(shipSql(`SELECT coalesce(last_done_rh::text,'0') FROM jobs WHERE juuid='${w.juuid}'`)) || 0);
  const rh1 = Math.min(reading, Math.max(lastRh(R1) + 1, counter0 + 1));
  const rh2 = Math.min(reading, Math.max(lastRh(R2) + 1, counter0 + 2));

  check('batch A made (Master + 4: two Calendar, two Running Hours on one meter)', await mkBatch(A0, [A1, A2, R1, R2]));
  const f1 = await call(SHIP, 'POST', `/work-order-batches/${A0.id}/fill`, { members: {
    [A1.wouuid]: { jobExperienceNotes: `${TAG} notes A1`, consumedSpareParts: [spareLine(2)] },
    [A2.wouuid]: { jobExperienceNotes: `${TAG} notes A2`, consumedSpareParts: [spareLine(1)] },
    [R1.wouuid]: { currentReading: String(reading), currentReadingDate: today },
    [R2.wouuid]: { woCompletionRh: String(rh2) } } }, CE);
  check('details of the four Inherited work orders saved', f1.status === 200, f1.text.slice(0, 220));
  const a1 = await submit(A0, masterBody({ consumedSpareParts: [spareLine(1)] }));
  check('one work order without its WO Completion RH stops the whole submit, and the answer names it', a1.status === 400 && codeOf(a1) === 'BATCH_SUBMIT_CHECK_FAILED' && (a1.json?.errors ?? []).some((e: any) => e.workOrderNo === R1.workOrderNo && /WO Completion RH/.test(e.message)), a1.text.slice(0, 300));
  check('nothing was submitted and no stock was reduced', [A0, A1, A2, R1, R2].every((w) => status(w) !== 'Pending Approval') && stock() === qty0, `stock ${stock()} (was ${qty0})`);
  await call(SHIP, 'POST', `/work-order-batches/${A0.id}/fill`, { members: { [R1.wouuid]: { woCompletionRh: String(rh1), currentReading: String(reading), currentReadingDate: today } } }, CE);
  const a2 = await submit(A0, masterBody({ consumedSpareParts: [spareLine(1)] }));
  check('batch A submitted: five work orders in Pending Approval', a2.status === 200 && a2.json?.submitted?.length === 5 && [A0, A1, A2, R1, R2].every((w) => status(w) === 'Pending Approval'), a2.text.slice(0, 300));
  check('stock reduced once per spare line (1 + 2 + 1 = 4)', stock() === qty0 - 4, `stock ${stock()} (was ${qty0})`);
  check('each work order records what was deducted for it', /"_deductedQty":\s*2/.test(col(A1, 'consumed_spare_parts')) && /"_deductedQty":\s*1/.test(col(A2, 'consumed_spare_parts')) && /"_deductedQty":\s*1/.test(col(A0, 'consumed_spare_parts')), col(A1, 'consumed_spare_parts').slice(0, 200));
  check('both Running Hours work orders carry the one reading of their meter', Number(col(R1, 'running_hours')) === reading && Number(col(R2, 'running_hours')) === reading && Number(col(R2, 'wo_completion_rh')) === rh2, `${col(R1, 'running_hours')} / ${col(R2, 'running_hours')} / completion RH ${col(R2, 'wo_completion_rh')} (${rh2})`);
  check('the counter is not moved by the submit', counter() === counter0, `counter ${counter()} (was ${counter0})`);

  const a3 = await decide(SHIP, A0, { [A0.id]: approve, [A1.id]: approve, [A2.id]: { action: 'reject', rejectionComments: `${TAG} wrong spare quantity` }, [R1.id]: approve, [R2.id]: approve });
  const res = (w: TestWo) => (a3.json?.results ?? []).find((r: any) => r.workOrderId === w.id);
  check('decision taken: four approved, one rejected', a3.status === 200 && [A0, A1, R1, R2].every((w) => res(w)?.ok === true && status(w) === 'Completed') && res(A2)?.ok === true, `${a3.text.slice(0, 400)} · ${[A0, A1, A2, R1, R2].map(status).join('/')}`);
  check('the rejected Inherited work order is back in Due, marked rejected, with the comments', status(A2) === 'Due' && col(A2, 'was_rejected') === 'true' && col(A2, 'rejection_comments') === `${TAG} wrong spare quantity`, `${status(A2)} · ${col(A2, 'rejection_comments')}`);
  check('it has left the batch; the others stay linked', !linked(A2) && linked(A1) && linked(R1) && linked(R2));
  check('its details stay filled: work, notes, spares, and the completion date for the form', col(A2, 'work_carried_out') !== '' && col(A2, 'job_experience_notes') === `${TAG} notes A2` && /"_deductedQty":\s*1/.test(col(A2, 'consumed_spare_parts')) && /completionDateTime/.test(col(A2, 'draft_execution_data')), col(A2, 'draft_execution_data'));
  check('nothing is returned to stock on rejection, and approval does not reduce it again', stock() === qty0 - 4, `stock ${stock()} (was ${qty0})`);
  check('the shared meter is at the reading and was updated once', counter() === reading && auditCount() === audit0 + 1, `counter ${counter()} (reading ${reading}), records ${auditCount()} (were ${audit0})`);
  check('each Running Hours Job took its own WO Completion RH', lastRh(R1) === rh1 && lastRh(R2) === rh2, `${lastRh(R1)} (${rh1}) / ${lastRh(R2)} (${rh2})`);
  check('each approved work order has its own maintenance history entry', [A0, A1, R1, R2].every((w) => shipSql(`SELECT count(*) FROM component_maintenance_history WHERE work_order_id='${w.wouuid}'`) === '1') && shipSql(`SELECT count(*) FROM component_maintenance_history WHERE work_order_id='${A2.wouuid}'`) === '0');
  check('each approved Calendar Job moved on (last done = today)', [A0, A1].every((w) => shipSql(`SELECT coalesce(last_done_date::text,'') FROM jobs WHERE juuid='${w.juuid}'`).slice(0, 10) === today), shipSql(`SELECT coalesce(last_done_date::text,'') FROM jobs WHERE juuid='${A1.juuid}'`));
  const zero = await call(SHIP, 'PATCH', `/work-orders/${A2.id}`, { ...masterBody({ noOfPersons: '0', consumedSpareParts: [{ ...spareLine(1), _deductedQty: 1 }] }), status: 'Pending Approval' }, THIRD);
  check('alone, the rejected work order is a normal work order again: 0 persons is refused', zero.status === 400 && /positive integer/i.test(zero.text), zero.text.slice(0, 200));
  const solo = await call(SHIP, 'PATCH', `/work-orders/${A2.id}`, { ...masterBody({ noOfPersons: '1', totalTimeHours: '1', manhours: '1', consumedSpareParts: [{ ...spareLine(1), _deductedQty: 1 }] }), status: 'Pending Approval' }, THIRD);
  check('corrected and submitted on its own', solo.status < 300 && status(A2) === 'Pending Approval', `${solo.text.slice(0, 200)} · ${status(A2)}`);
  const soloOk = await call(SHIP, 'PATCH', `/work-orders/${A2.id}`, { status: 'Completed', approvalAction: 'approved', ...ok }, CE);
  check('and approved on its own, without reducing stock again', soloOk.status < 300 && status(A2) === 'Completed' && stock() === qty0 - 4, `${soloOk.text.slice(0, 200)} · ${status(A2)} · stock ${stock()}`);
  const audits = shipSql(`SELECT string_agg(DISTINCT action_type, ',') FROM audit_log WHERE entity_type='work_order_batch' AND entity_id='${A0.wouuid}'`);
  check('audit entries: batch created, submitted, approved, rejected', ['batch_created', 'batch_submitted', 'batch_approved', 'batch_rejected'].every((a) => audits.includes(a)), audits);

  await cleanup();
  await sync('cleanup');
  console.log(`\n${fails === 0 ? 'ALL PASS' : 'FAILURES'} — ${passes} passed, ${fails} failed`);
  await pool.end();
  process.exit(fails === 0 ? 0 : 1);
})().catch(async (e) => { console.error(e); await cleanup(); await pool.end(); process.exit(1); });
