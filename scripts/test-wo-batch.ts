/**
 * Regression harness — Work Order Batching, Stage 1: creating and managing a batch (9-Dec-2026).
 * Needs the office + vessel pair built from this tree (single-tenant test pair):
 *   office AE_TEST_BASE (default :5077, DB pms_ae_test) · vessel AE_TEST_SHIP_BASE (default :5177, container pms-ship-wb1)
 *
 *   B0  Who may make or change a batch: Edit on Work Orders (Access Control); View to see one; a role with
 *       no rights set up is refused. Sail Admin / PMS Admin pass.
 *   B1  A batch made on the vessel: one Master, two Inherited work orders.
 *   B2  What the server refuses: another department, a work order waiting for approval, a work order of
 *       another batch, a Master that is Inherited elsewhere, the Master itself, more than 20; and when one
 *       work order of a request is refused, none of that request is linked.
 *   B3  Planned date: Inherited work orders take the Master's date; an Inherited date cannot be changed;
 *       a new Master date is taken over.
 *   B4  The batch and the planned dates reach the office by sync.
 *   B5  A work order removed in the office: it leaves the batch on the vessel after sync and gets its
 *       own planned date back.
 *   B6  A work order added in the office reaches the vessel.
 *   B7  A submitted Master locks the batch; after rejection it can be changed again; cancelling the
 *       batch releases every work order and puts the planned dates back.
 *   B8  Migration 202 is a no-op on a database that already has it.
 * Refuses an office DB not ending in _test. Removes what it creates on both sides.
 *   npx tsx scripts/test-wo-batch.ts
 */
import { Pool } from 'pg';
import { execSync } from 'child_process';
import { readFileSync } from 'fs';

const SHORE = process.env.AE_TEST_BASE || 'http://localhost:5077/technical/api';
const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const DB = process.env.AE_TEST_DB || 'pms_ae_test';
const CONTAINER = process.env.AE_TEST_SHIP || 'pms-ship-wb1';
if (!DB.endsWith('_test')) { console.error(`refusing: database '${DB}' is not a *_test database`); process.exit(2); }
const pool = new Pool({ connectionString: `postgres://postgres:admin123@localhost:5432/${DB}` });
const shoreSql = async (q: string, p: any[] = []) => (await pool.query(q, p)).rows;
const shipSql = (q: string): string =>
  execSync(`docker exec -i ${CONTAINER} su postgres -c "psql -d pms_arch_ship -tA -F '|'"`, { encoding: 'utf8', input: q + '\n' }).trim();
const shipQuiet = (q: string) => shipSql(`SET sync.bypass_trigger='true'; ${q}`);

const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86'; // WK Frontier Pilot
const TAG = 'WOB';
const ADMIN = { id: 'wob-admin', name: 'WOB Admin', role: 'Sail Admin', type: 'Office', rank: 'Technical Superintendent' };
const CE = { id: 'wob-ce', name: 'WOB Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
const THIRD = { id: 'wob-3e', name: 'WOB Third Engineer', role: 'Vessel User', type: 'Ship', rank: 'Third Engineer' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  check('vessel has the batch table (migration 202)', shipSql(`SELECT count(*) FROM information_schema.tables WHERE table_name='work_order_links'`) === '1');
  check('office has the batch table (migration 202)', (await shoreSql(`SELECT count(*)::int n FROM information_schema.tables WHERE table_name='work_order_links'`))[0].n === 1);
  check('baseline sync', (await sync('baseline')).success === true);

  // Calendar Jobs without office review, grouped by department: 5 of one department, 1 of another.
  const rows = shipSql(`SELECT j.id, j.juuid, c.cuuid, coalesce(j.department,''), coalesce(j.last_done_date::text,''), coalesce(j.next_due_date::text,'')
    FROM jobs j JOIN components c ON c.cuuid = j.component_id
    WHERE j.vessel_id='${V}' AND coalesce(j.is_deleted,false)=false AND coalesce(j.is_active,true)=true
      AND (j.criticality IS NULL OR j.criticality <> 'Yes') AND (c.critical IS NOT TRUE) AND j.level2_reviewer_rank_id IS NULL
      AND coalesce(jsonb_array_length(j.office_reviewer_role_ruids),0)=0 AND j.maintenance_basis='Calendar'
      AND j.frequency_value IS NOT NULL AND j.frequency_unit IS NOT NULL AND coalesce(j.department,'') <> ''
      AND NOT EXISTS (SELECT 1 FROM job_component_links l WHERE l.job_id = j.juuid AND l.component_id <> j.component_id)
    ORDER BY j.id`).split('\n').filter(Boolean).map((l) => { const [id, juuid, cuuid, dept, last, next] = l.split('|'); return { id, juuid, cuuid, dept, last, next }; });
  const byDept = new Map<string, typeof rows>();
  for (const r of rows) byDept.set(r.dept, [...(byDept.get(r.dept) ?? []), r]);
  const depts = [...byDept.entries()].sort((a, b) => b[1].length - a[1].length);
  check('six Calendar Jobs of one department exist on the vessel', depts.length >= 1 && depts[0][1].length >= 6, depts.map(([d, r]) => `${d}:${r.length}`).join(', '));
  const jobs = depts[0][1].slice(0, 6);
  console.log(`   department of the batch: "${depts[0][0]}" (the sixth work order is moved to another department for the refusal test)`);

  for (const j of jobs) {
    shipRestore.push(`UPDATE jobs SET last_done_date=${j.last ? `'${j.last}'` : 'NULL'}, next_due_date=${j.next ? `'${j.next}'` : 'NULL'} WHERE juuid='${j.juuid}';`);
    shipRestore.push(`DELETE FROM sync_field_log WHERE row_uuid IN (SELECT pduuid FROM planner_dates WHERE job_id='${j.juuid}'); DELETE FROM planner_dates WHERE job_id='${j.juuid}';`);
  }
  await shoreSql(`DELETE FROM planner_dates WHERE job_id = ANY($1)`, [jobs.map((j) => j.juuid)]);
  shipQuiet(`DELETE FROM planner_dates WHERE job_id IN (${inList(jobs.map((j) => j.juuid))});
    UPDATE jobs SET last_done_date='2026-10-01', next_due_date='20-Dec-2026' WHERE juuid IN (${inList(jobs.map((j) => j.juuid))});`);
  const hide = shipSql(`SET sync.bypass_trigger='true'; UPDATE work_orders SET is_deleted=true WHERE (job_id IN (${inList(jobs.map((j) => j.juuid))}) OR job_id IN (${inList(jobs.map((j) => j.id))})) AND coalesce(is_deleted,false)=false AND status NOT IN ('Completed','Cancelled') RETURNING wouuid`);
  hidden.push(...hide.split('\n').map((s) => s.trim()).filter((s) => /^[0-9a-f-]{36}$/i.test(s)));
  if (hidden.length) await shoreSql(`UPDATE work_orders SET is_deleted=true WHERE wouuid = ANY($1)`, [hidden]);

  const wos: TestWo[] = [];
  for (const j of jobs) {
    const g = await call(SHIP, 'POST', `/jobs/${j.id}/generate-wo`, { reason: 'Planning' }, CE);
    if (g.json?.wouuid) { created.push(g.json.wouuid); wos.push({ id: g.json.id, wouuid: g.json.wouuid, workOrderNo: g.json.workOrderNo, jobId: j.id, juuid: j.juuid, componentId: j.cuuid }); }
  }
  check('six work orders generated on the vessel', wos.length === 6, `generated ${wos.length}`);
  const [W1, W2, W3, W4, W6, W5] = wos; // W1..W4 + W6 same department; W5 another department
  shipQuiet(`UPDATE work_orders SET department='${TAG} Other Department' WHERE wouuid='${W5.wouuid}';`);
  const partB = { startDateTime: new Date().toISOString(), performedBy: 'Third Engineer', noOfPersons: 1, totalTimeHours: 1, manhours: 1, workCarriedOut: `${TAG} work`, consumedSpareParts: [] };
  const submit = (w: TestWo) => call(SHIP, 'PATCH', `/work-orders/${w.id}`, { ...partB, status: 'Pending Approval', approvalAction: 'submitted', completionDateTime: new Date().toISOString(), dateCompleted: new Date().toISOString() }, THIRD);
  await submit(W6);
  check('one of them is waiting for approval (for the refusal test)', shipSql(`SELECT status FROM work_orders WHERE wouuid='${W6.wouuid}'`) === 'Pending Approval');

  const shipLinks = (masterUuid: string) => shipSql(`SELECT inherited_wo_id FROM work_order_links WHERE master_wo_id='${masterUuid}' AND is_deleted=false ORDER BY linked_at`).split('\n').filter(Boolean);
  const shoreLinks = async (masterUuid: string) => (await shoreSql(`SELECT inherited_wo_id u FROM work_order_links WHERE master_wo_id=$1 AND is_deleted=false ORDER BY linked_at`, [masterUuid])).map((r: any) => r.u);
  const planned = (base: string, w: TestWo) => base === SHIP
    ? Promise.resolve(shipSql(`SELECT coalesce(planned_date,'') FROM planner_dates WHERE job_id='${w.juuid}' AND component_id='${w.componentId}'`))
    : shoreSql(`SELECT coalesce(planned_date,'') d FROM planner_dates WHERE job_id=$1 AND component_id=$2`, [w.juuid, w.componentId]).then((r) => r[0]?.d ?? '');
  const setPlanned = (base: string, w: TestWo, date: string | null) => call(base, 'PATCH', '/work-orders/planner/planned-date', { vesselId: V, jobId: w.juuid, componentId: w.componentId, plannedDate: date }, CE);
  const codeOf = (r: any) => r.json?.code ?? r.json?.details?.code;
  const D1 = '2026-12-15', D2 = '2026-12-18', D3 = '2026-12-22';

  // Rights (Access Control): Vessel Admin gets View + Edit on Work Orders, Vessel User gets View only,
  // "Vessel User 4" has no rights at all. Set on the vessel for the test and removed at the end.
  const grant = (role: string, edit: boolean) => shipQuiet(`INSERT INTO adm_role_menu_access (role_ruid, menu_muid, can_view, can_create, can_edit, can_delete, is_deleted)
    SELECT r.ruid, m.muid, true, false, ${edit}, false, false FROM admn_role_master r CROSS JOIN adm_menumaster_ac m
    WHERE r.assigned_role='${role}' AND m.name='pms-work-orders'
    ON CONFLICT (role_ruid, menu_muid) DO UPDATE SET can_view=true, can_edit=${edit}, is_deleted=false;`);
  const rightsBefore = shipSql(`SELECT a.id FROM adm_role_menu_access a JOIN admn_role_master r ON r.ruid=a.role_ruid WHERE r.assigned_role IN ('Vessel Admin','Vessel User','Vessel User 4')`).split('\n').filter(Boolean);
  shipRestore.push(`DELETE FROM adm_role_menu_access WHERE role_ruid IN (SELECT ruid FROM admn_role_master WHERE assigned_role IN ('Vessel Admin','Vessel User','Vessel User 4'))${rightsBefore.length ? ` AND id NOT IN (${rightsBefore.join(',')})` : ''};`);
  shipQuiet(`DELETE FROM adm_role_menu_access WHERE role_ruid IN (SELECT ruid FROM admn_role_master WHERE assigned_role='Vessel User 4');`);
  grant('Vessel Admin', true); grant('Vessel User', false);
  const NORIGHTS = { id: 'wob-x', name: 'WOB No Rights', role: 'Vessel User 4', type: 'Ship', rank: 'Oiler' };

  hr('B0. Who may make or change a batch (checked by the server)');
  const n1 = await call(SHIP, 'POST', '/work-order-batches', { masterId: W1.id, workOrderIds: [W3.id] }, THIRD);
  check('a role with View only cannot make a batch', n1.status === 403 && shipSql(`SELECT count(*) FROM work_order_links WHERE master_wo_id='${W1.wouuid}'`) === '0', n1.text.slice(0, 200));
  const n2 = await call(SHIP, 'POST', '/work-order-batches', { masterId: W1.id, workOrderIds: [W3.id] }, NORIGHTS);
  check('a role with no rights set up cannot make a batch', n2.status === 403 && n2.json?.reason === 'ROLE_UNCONFIGURED', n2.text.slice(0, 200));
  const n3 = await call(SHIP, 'GET', `/work-order-batches/of/${W1.id}`, undefined, NORIGHTS);
  check('a role with no rights set up cannot see a batch', n3.status === 403, n3.text.slice(0, 200));
  const n4 = await call(SHIP, 'GET', `/work-order-batches/of/${W1.id}`, undefined, THIRD);
  check('a role with View can see a batch', n4.status === 200, n4.text.slice(0, 200));
  const n5 = await call(SHIP, 'GET', `/work-order-batches/candidates/${W1.id}`, undefined, THIRD);
  check('a role with View only cannot open the Link WO list', n5.status === 403, n5.text.slice(0, 200));

  hr('B1. A batch made on the vessel');
  await setPlanned(SHIP, W1, D1);
  await setPlanned(SHIP, W2, D2);
  const b1 = await call(SHIP, 'POST', '/work-order-batches', { masterId: W1.id, workOrderIds: [W2.id, W3.id], source: 'planner' }, CE);
  check('batch created: Master with two Inherited work orders', b1.status === 200 && b1.json?.batch?.role === 'master' && b1.json.batch.members?.length === 2 && b1.json.batch.canChange === true, b1.text.slice(0, 250));
  check('vessel: two active links for the Master', shipLinks(W1.wouuid).join() === [W2.wouuid, W3.wouuid].join(), shipLinks(W1.wouuid).join());
  const v1 = (await call(SHIP, 'GET', `/work-order-batches/of/${W2.id}`, undefined, THIRD)).json?.batch;
  check('an Inherited work order shows its Master and the other members', v1?.role === 'inherited' && v1?.master?.wouuid === W1.wouuid && v1?.members?.length === 2, JSON.stringify(v1).slice(0, 250));
  const v0 = (await call(SHIP, 'GET', `/work-order-batches/of/${W4.id}`, undefined, THIRD)).json;
  check('a work order outside any batch shows none', v0?.batch === null, JSON.stringify(v0).slice(0, 120));
  const linkRow = shipSql(`SELECT created_from, coalesce(linked_by_name,''), had_planned_date::text, coalesce(previous_planned_date,'') FROM work_order_links WHERE inherited_wo_id='${W2.wouuid}' AND is_deleted=false`);
  check('the link records where it was made, by whom, and the earlier planned date', linkRow === `planner|${CE.name}|true|${D2}`, linkRow);

  hr('B2. What the server refuses');
  const r1 = await call(SHIP, 'POST', '/work-order-batches', { masterId: W1.id, workOrderIds: [W4.id, W5.id], source: 'planner' }, CE);
  check('another department is refused', r1.status === 400 && codeOf(r1) === 'BATCH_WORK_ORDER_NOT_ALLOWED' && /another department/i.test(r1.text), r1.text.slice(0, 250));
  check('and nothing of that request was linked (the allowed one too)', shipLinks(W1.wouuid).length === 2, shipLinks(W1.wouuid).join());
  const r2 = await call(SHIP, 'POST', '/work-order-batches', { masterId: W1.id, workOrderIds: [W6.id] }, CE);
  check('a work order waiting for approval is refused', r2.status === 400 && /waiting for approval/i.test(r2.text), r2.text.slice(0, 250));
  const r3 = await call(SHIP, 'POST', '/work-order-batches', { masterId: W4.id, workOrderIds: [W2.id] }, CE);
  check('a work order of another batch is refused', r3.status === 400 && /already in another batch/i.test(r3.text), r3.text.slice(0, 250));
  const r4 = await call(SHIP, 'POST', '/work-order-batches', { masterId: W2.id, workOrderIds: [W4.id] }, CE);
  check('an Inherited work order cannot become a Master', r4.status === 400 && codeOf(r4) === 'BATCH_MASTER_IS_INHERITED', r4.text.slice(0, 250));
  const r5 = await call(SHIP, 'POST', '/work-order-batches', { masterId: W1.id, workOrderIds: [W1.id] }, CE);
  check('the Master cannot be linked to itself', r5.status === 400 && /Master work order itself/i.test(r5.text), r5.text.slice(0, 250));
  const r6 = await call(SHIP, 'POST', '/work-order-batches', { masterId: W6.id, workOrderIds: [W4.id] }, CE);
  check('a submitted work order cannot become a Master', r6.status === 400 && codeOf(r6) === 'BATCH_MASTER_NOT_OPEN', r6.text.slice(0, 250));
  const r7 = await call(SHIP, 'POST', '/work-order-batches', { masterId: W1.id, workOrderIds: [W2.id] }, CE);
  check('a work order already in this batch is refused', r7.status === 400 && /already in this batch/i.test(r7.text), r7.text.slice(0, 250));
  // 18 more (made-up) links bring the batch to 20: one more is refused.
  shipQuiet(`INSERT INTO work_order_links (vessel_id, master_wo_id, inherited_wo_id, created_from, linked_by_name) SELECT '${V}', '${W1.wouuid}', 'wob-fill-' || g, 'planner', '${TAG} fill' FROM generate_series(1,18) g;`);
  const r8 = await call(SHIP, 'POST', '/work-order-batches', { masterId: W1.id, workOrderIds: [W4.id] }, CE);
  check('more than 20 Inherited work orders is refused', r8.status === 400 && codeOf(r8) === 'BATCH_TOO_LARGE', r8.text.slice(0, 250));
  shipQuiet(`DELETE FROM work_order_links WHERE inherited_wo_id LIKE 'wob-fill-%';`);
  const cands = (await call(SHIP, 'GET', `/work-order-batches/candidates/${W1.id}`, undefined, CE)).json?.candidates ?? [];
  const cand = (w: TestWo) => cands.find((c: any) => c.wouuid === w.wouuid);
  check('the Link WO list offers the free work order of the same department', cand(W4)?.eligible === true, JSON.stringify(cand(W4)));
  check('the Link WO list leaves out another department and a submitted work order', !cand(W5) && !cand(W6));
  check('the Link WO list shows a member as not available, with the reason', cand(W2)?.eligible === false && /already in this batch/i.test(cand(W2)?.reason ?? ''), JSON.stringify(cand(W2)));

  hr('B3. Planned date');
  check('Inherited work orders took the Master planned date', (await planned(SHIP, W2)) === D1 && (await planned(SHIP, W3)) === D1, `${await planned(SHIP, W2)} / ${await planned(SHIP, W3)}`);
  const p1 = await setPlanned(SHIP, W2, D3);
  check('the planned date of an Inherited work order cannot be changed', p1.status === 400 && codeOf(p1) === 'BATCH_PLANNED_DATE_LOCKED' && (await planned(SHIP, W2)) === D1, p1.text.slice(0, 250));
  const p2 = await setPlanned(SHIP, W1, D3);
  check('a new Master planned date is taken over by the Inherited work orders', p2.status === 200 && (await planned(SHIP, W2)) === D3 && (await planned(SHIP, W3)) === D3, `${await planned(SHIP, W2)} / ${await planned(SHIP, W3)}`);

  hr('B4. The batch reaches the office');
  await sync('B4');
  check('office: the six work orders arrived', (await shoreSql(`SELECT count(*)::int n FROM work_orders WHERE wouuid = ANY($1)`, [created]))[0].n === 6);
  check('office: two active links for the Master', (await shoreLinks(W1.wouuid)).join() === [W2.wouuid, W3.wouuid].join(), (await shoreLinks(W1.wouuid)).join());
  const o1 = (await call(SHORE, 'GET', `/work-order-batches/of/${W3.wouuid}`, undefined, ADMIN)).json?.batch;
  check('office: an Inherited work order shows its Master', o1?.role === 'inherited' && o1?.master?.wouuid === W1.wouuid && o1?.members?.length === 2, JSON.stringify(o1).slice(0, 250));
  check('office: planned dates are the Master date', (await planned(SHORE, W1)) === D3 && (await planned(SHORE, W2)) === D3 && (await planned(SHORE, W3)) === D3,
    `${await planned(SHORE, W1)} / ${await planned(SHORE, W2)} / ${await planned(SHORE, W3)}`);
  const marks = (await call(SHORE, 'GET', `/work-order-batches/marks/${V}`, undefined, ADMIN)).json?.marks ?? {};
  check('office: Master / Inherited marks for the lists', marks[W1.wouuid]?.role === 'master' && marks[W1.wouuid]?.size === 3 && marks[W2.wouuid]?.role === 'inherited' && !marks[W4.wouuid], JSON.stringify({ m: marks[W1.wouuid], i: marks[W2.wouuid] }));

  hr('B5. Removed in the office → leaves the batch on the vessel');
  const rm = await call(SHORE, 'POST', `/work-order-batches/${W1.wouuid}/remove`, { workOrderId: W2.wouuid }, ADMIN);
  check('office: work order removed from the batch', rm.status === 200 && rm.json?.batch?.members?.length === 1, rm.text.slice(0, 250));
  check('office: it has its own planned date back', (await planned(SHORE, W2)) === D2, await planned(SHORE, W2));
  await sync('B5');
  check('vessel: the link is no longer active', shipLinks(W1.wouuid).join() === W3.wouuid, shipLinks(W1.wouuid).join());
  check('vessel: the reason and who removed it arrived', shipSql(`SELECT coalesce(removed_reason,'') || '|' || coalesce(removed_by_name,'') FROM work_order_links WHERE inherited_wo_id='${W2.wouuid}'`) === `removed|${ADMIN.name}`,
    shipSql(`SELECT coalesce(removed_reason,'') || '|' || coalesce(removed_by_name,'') FROM work_order_links WHERE inherited_wo_id='${W2.wouuid}'`));
  check('vessel: it has its own planned date back', (await planned(SHIP, W2)) === D2, await planned(SHIP, W2));
  const free = await setPlanned(SHIP, W2, D1);
  check('vessel: its planned date can be changed again', free.status === 200 && (await planned(SHIP, W2)) === D1, free.text.slice(0, 200));

  hr('B6. Added in the office → reaches the vessel');
  const add = await call(SHORE, 'POST', '/work-order-batches', { masterId: W1.wouuid, workOrderIds: [W4.wouuid], source: 'wo_form' }, ADMIN);
  check('office: work order added from the work order form', add.status === 200 && add.json?.batch?.members?.length === 2, add.text.slice(0, 250));
  await sync('B6');
  check('vessel: the batch now has the added work order', shipLinks(W1.wouuid).sort().join() === [W3.wouuid, W4.wouuid].sort().join(), shipLinks(W1.wouuid).join());
  check('vessel: the added work order took the Master planned date', (await planned(SHIP, W4)) === D3, await planned(SHIP, W4));
  check('vessel: the link says it was made from the work order form', shipSql(`SELECT created_from FROM work_order_links WHERE inherited_wo_id='${W4.wouuid}' AND is_deleted=false`) === 'wo_form');

  hr('B7. Submitted Master locks the batch; cancel releases it');
  // Since stage 2 a Master cannot be submitted on its own (the batch submit is stage 3): the submitted
  // state is set directly for this lock test.
  const alone = await submit(W1);
  check('the Master cannot be submitted on its own', alone.status === 400 && codeOf(alone) === 'BATCH_SUBMIT_AS_BATCH', alone.text.slice(0, 200));
  shipQuiet(`UPDATE work_orders SET status='Pending Approval' WHERE wouuid='${W1.wouuid}';`);
  check('Master in Pending Approval', shipSql(`SELECT status FROM work_orders WHERE wouuid='${W1.wouuid}'`) === 'Pending Approval');
  const n6 = await call(SHIP, 'POST', `/work-order-batches/${W1.id}/remove`, { workOrderId: W3.id }, THIRD);
  const n7 = await call(SHIP, 'POST', `/work-order-batches/${W1.id}/cancel`, {}, THIRD);
  check('a role with View only cannot remove a work order or cancel the batch', n6.status === 403 && n7.status === 403 && shipLinks(W1.wouuid).length === 2, `${n6.status} / ${n7.status}`);
  const l1 = await call(SHIP, 'POST', `/work-order-batches/${W1.id}/remove`, { workOrderId: W3.id }, CE);
  check('a work order cannot be removed once the Master is submitted', l1.status === 400 && codeOf(l1) === 'BATCH_LOCKED', l1.text.slice(0, 250));
  const l2 = await call(SHIP, 'POST', '/work-order-batches', { masterId: W1.id, workOrderIds: [W2.id] }, CE);
  check('a work order cannot be added once the Master is submitted', l2.status === 400 && codeOf(l2) === 'BATCH_MASTER_NOT_OPEN', l2.text.slice(0, 250));
  const l3 = await call(SHIP, 'POST', `/work-order-batches/${W1.id}/cancel`, {}, CE);
  check('the batch cannot be cancelled once the Master is submitted', l3.status === 400 && codeOf(l3) === 'BATCH_LOCKED', l3.text.slice(0, 250));
  const view = (await call(SHIP, 'GET', `/work-order-batches/of/${W1.id}`, undefined, CE)).json?.batch;
  check('the batch says it can no longer be changed, with the reason', view?.canChange === false && /waiting for approval/i.test(view?.cannotChangeReason ?? ''), JSON.stringify({ c: view?.canChange, r: view?.cannotChangeReason }));
  shipQuiet(`UPDATE work_orders SET status='Due', was_rejected=true WHERE wouuid='${W1.wouuid}';`); // back to open, as after a rejection
  const c1 = await call(SHIP, 'POST', `/work-order-batches/${W1.id}/cancel`, {}, CE);
  check('after rejection the batch can be cancelled: both work orders released', c1.status === 200 && c1.json?.released === 2 && shipLinks(W1.wouuid).length === 0, c1.text.slice(0, 250));
  check('released work orders have no planned date again (they had none before)', (await planned(SHIP, W3)) === '' && (await planned(SHIP, W4)) === '', `${await planned(SHIP, W3)} / ${await planned(SHIP, W4)}`);
  check('the Master keeps its own planned date', (await planned(SHIP, W1)) === D3, await planned(SHIP, W1));
  await sync('B7');
  check('office: no active link is left', (await shoreLinks(W1.wouuid)).length === 0, (await shoreLinks(W1.wouuid)).join());
  const conflicts = await shoreSql(`SELECT count(*)::int n FROM sync_conflicts WHERE row_uuid IN (SELECT woluuid FROM work_order_links WHERE master_wo_id = $1)`, [W1.wouuid]).catch(() => [{ n: -1 }]);
  check('no sync conflicts on the links', conflicts[0].n <= 0, `conflicts=${conflicts[0].n}`);

  hr('B8. Migration 202 on a database that already has it');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const before = (await client.query(`SELECT count(*)::int n FROM work_order_links`)).rows[0].n;
    await client.query(readFileSync('migrations/202_work_order_links.sql', 'utf8'));
    await client.query(readFileSync('migrations/202_work_order_links.sql', 'utf8'));
    const after = (await client.query(`SELECT count(*)::int n FROM work_order_links`)).rows[0].n;
    check('running it twice more changes nothing and gives no error', before === after);
  } catch (e: any) { check('running it twice more changes nothing and gives no error', false, e.message); }
  finally { await client.query('ROLLBACK'); client.release(); }

  await cleanup();
  await sync('cleanup');
  console.log(`\n${fails === 0 ? 'ALL PASS' : 'FAILURES'} — ${passes} passed, ${fails} failed`);
  await pool.end();
  process.exit(fails === 0 ? 0 : 1);
})().catch(async (e) => { console.error(e); await cleanup(); await pool.end(); process.exit(1); });
