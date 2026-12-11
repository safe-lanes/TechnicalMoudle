/**
 * Regression harness — Work Order Batching, Stage 5: lists, planner export, history and reports (9-Dec-2026).
 * Runs on the vessel of the test pair only (AE_TEST_SHIP_BASE, default :5177; container AE_TEST_SHIP). Nothing it
 * does is sent to the office: the sync entries it produces are removed at the end.
 *
 *   L1  Work Orders list: every work order of a batch carries its mark (Master / Inherited, the Master's number,
 *       the size); the Batch filter shows only batch work orders, or only the others.
 *   L2  Work Order Planner: the rows carry the mark; the Excel export has the Batch / Master WO column.
 *   L3  Pending Approval: the Inherited work orders are listed directly under their Master.
 *   L4  After approval: the maintenance history of an Inherited work order says with which Master it was
 *       completed; the Completed Jobs report shows 0 manhours for the Inherited work orders, as entered, and the
 *       Master's own manhours.
 *   npx tsx scripts/test-wo-batch-records.ts
 */
import { execFileSync } from 'child_process';
import ExcelJS from 'exceljs';

const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const CONTAINER = process.env.AE_TEST_SHIP || 'pms-ship-wb6';
const shipSql = (q: string): string =>
  execFileSync('docker', ['exec', '-i', CONTAINER, 'su', 'postgres', '-c', "psql -d pms_arch_ship -tA -F '|'"], { encoding: 'utf8', input: q + '\n' }).trim();
const quiet = (q: string) => shipSql(`SET sync.bypass_trigger='true'; ${q}`);

const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86';
const TAG = 'WBR';
const CE = { id: 'wbr-ce', name: 'WBR Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
const THIRD = { id: 'wbr-3e', name: 'WBR Third Engineer', role: 'Vessel User', type: 'Ship', rank: 'Third Engineer' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NL = String.fromCharCode(10);
const headersOf = (who: any) => ({ 'x-user-id': who.id, 'x-user-name': encodeURIComponent(who.name), 'x-user-role': encodeURIComponent(who.role), 'x-user-type': who.type, 'x-rank': who.rank });

async function call(method: string, path: string, body: any, who: any) {
  let r: Response | null = null;
  for (let attempt = 0; ; attempt++) {
    try { r = await fetch(`${SHIP}${path}`, { method, headers: { 'Content-Type': 'application/json', ...headersOf(who) }, body: body === undefined ? undefined : JSON.stringify(body) }); break; }
    catch (e) { if (attempt >= 3) throw e; await sleep(4000); }
  }
  const buffer = Buffer.from(await r.arrayBuffer());
  const text = buffer.toString('utf8'); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  console.log(`   → ${method} ${path.slice(0, 110)} as ${who.name} ← ${r.status} ${json ? text.slice(0, 110).replace(/\s+/g, ' ') : `(${buffer.length} bytes)`}`);
  return { status: r.status, json, text, buffer };
}
let fails = 0; let passes = 0;
const check = (label: string, ok: boolean, detail: unknown = '') => { console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail !== '' ? '  — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 420) : ''}`); ok ? passes++ : fails++; };
const hr = (t: string) => console.log(`${NL}── ${t}`);
const inList = (u: string[]) => u.map((x) => `'${x}'`).join(',');

const created: string[] = []; const hidden: string[] = []; const restore: string[] = []; const testJobs: string[] = [];
let startedAt = '';
function cleanup() {
  try {
    if (testJobs.length && startedAt) {
      const extra = shipSql(`SELECT wouuid FROM work_orders WHERE job_id IN (${inList(testJobs)}) AND created_at >= '${startedAt}'`).split(NL).map((s) => s.trim()).filter((s) => /^[0-9a-f-]{36}$/i.test(s));
      for (const u of extra) if (!created.includes(u)) created.push(u);
    }
    if (startedAt) quiet(`DELETE FROM sync_field_log WHERE created_at >= '${startedAt}' AND coalesce(is_synced,false)=false;`);
    if (created.length) {
      const u = inList(created);
      quiet(`DELETE FROM sync_field_log WHERE row_uuid IN (${u}) OR row_uuid IN (SELECT woluuid FROM work_order_links WHERE master_wo_id IN (${u}) OR inherited_wo_id IN (${u}));
        DELETE FROM work_order_links WHERE master_wo_id IN (${u}) OR inherited_wo_id IN (${u});
        DELETE FROM approval_history WHERE subject_ref IN (${u});
        DELETE FROM work_orders WHERE wouuid IN (${u});`);
    }
    if (hidden.length) quiet(`UPDATE work_orders SET is_deleted=false WHERE wouuid IN (${inList(hidden)});`);
    for (const q of restore) quiet(q);
  } catch (e) { console.error('cleanup problem:', e); }
}

(async () => {
  hr('0. set-up: a batch of three Calendar work orders on the vessel');
  startedAt = shipSql(`SELECT now()::text`);
  const jobs = shipSql(`SELECT j.id, j.juuid, coalesce(j.last_done_date::text,''), coalesce(j.next_due_date::text,'') FROM jobs j JOIN components c ON c.cuuid = j.component_id
    WHERE j.vessel_id='${V}' AND coalesce(j.is_deleted,false)=false AND coalesce(j.is_active,true)=true
      AND (j.criticality IS NULL OR j.criticality <> 'Yes') AND (c.critical IS NOT TRUE) AND j.level2_reviewer_rank_id IS NULL
      AND coalesce(jsonb_array_length(j.office_reviewer_role_ruids),0)=0 AND j.maintenance_basis='Calendar' AND j.department='Engine'
      AND j.frequency_value IS NOT NULL AND j.frequency_unit IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM job_form_requirements r WHERE r.job_id=j.juuid AND r.is_deleted=false)
      AND NOT EXISTS (SELECT 1 FROM job_component_links l WHERE l.job_id = j.juuid AND l.component_id <> j.component_id)
    ORDER BY j.id DESC LIMIT 4`).split(NL).filter(Boolean).map((l) => { const [id, juuid, last, next] = l.split('|'); return { id, juuid, last, next }; });
  check('four Calendar Jobs found', jobs.length === 4, jobs.length);
  testJobs.push(...jobs.map((j) => j.id), ...jobs.map((j) => j.juuid));
  for (const j of jobs) restore.push(`UPDATE jobs SET last_done_date=${j.last ? `'${j.last}'` : 'NULL'}, next_due_date=${j.next ? `'${j.next}'` : 'NULL'} WHERE juuid='${j.juuid}';`);
  quiet(`UPDATE jobs SET last_done_date='2026-10-01', next_due_date='25-Dec-2026' WHERE juuid IN (${inList(jobs.map((j) => j.juuid))});`);
  const hide = shipSql(`SET sync.bypass_trigger='true'; UPDATE work_orders SET is_deleted=true WHERE job_id IN (${inList(testJobs)}) AND coalesce(is_deleted,false)=false AND status NOT IN ('Completed','Cancelled') RETURNING wouuid`);
  hidden.push(...hide.split(NL).map((s) => s.trim()).filter((s) => /^[0-9a-f-]{36}$/i.test(s)));
  const rightsBefore = shipSql(`SELECT a.id FROM adm_role_menu_access a JOIN admn_role_master r ON r.ruid=a.role_ruid WHERE r.assigned_role IN ('Vessel Admin','Vessel User')`).split(NL).filter(Boolean);
  restore.push(`DELETE FROM adm_role_menu_access WHERE role_ruid IN (SELECT ruid FROM admn_role_master WHERE assigned_role IN ('Vessel Admin','Vessel User'))${rightsBefore.length ? ` AND id NOT IN (${rightsBefore.join(',')})` : ''};`);
  for (const r of ['Vessel Admin', 'Vessel User']) quiet(`INSERT INTO adm_role_menu_access (role_ruid, menu_muid, can_view, can_create, can_edit, can_delete, is_deleted)
    SELECT r.ruid, m.muid, true, false, true, false, false FROM admn_role_master r CROSS JOIN adm_menumaster_ac m WHERE r.assigned_role='${r}' AND m.name='pms-work-orders'
    ON CONFLICT (role_ruid, menu_muid) DO UPDATE SET can_view=true, can_edit=true, is_deleted=false;`);
  const wos: Array<{ id: string; wouuid: string; no: string }> = [];
  for (const j of jobs) {
    const g = await call('POST', `/jobs/${j.id}/generate-wo`, { reason: 'Planning' }, CE);
    if (g.json?.wouuid) { created.push(g.json.wouuid); wos.push({ id: g.json.id, wouuid: g.json.wouuid, no: g.json.workOrderNo }); }
  }
  check('four work orders generated', wos.length === 4, wos.length);
  const [M, I1, I2, FREE] = wos;
  const mk = await call('POST', '/work-order-batches', { masterId: M.id, workOrderIds: [I1.id, I2.id], source: 'planner' }, CE);
  check('batch made: Master + two Inherited work orders; one work order stays single', mk.status === 200 && mk.json?.batch?.members?.length === 2);

  const listPage = async (status: string, batch = '') => {
    const p = new URLSearchParams({ vesselId: V, status, timeZone: 'UTC', page: '1', pageSize: '200', ...(batch ? { batch } : {}) });
    const page = (await call('GET', `/work-orders/list-page?${p.toString()}`, undefined, CE)).json;
    return (page?.data?.items ?? page?.items ?? []) as any[];
  };
  const allTabs = async (batch = '') => { const out: any[] = []; for (const t of ['Planned', 'Due', 'Overdue']) out.push(...await listPage(t, batch)); return out; };
  const row = (rows: any[], w: { wouuid: string }) => rows.find((r) => r.wouuid === w.wouuid);

  hr('L1. Work Orders list');
  const open = await allTabs();
  check('the Master carries its mark and the size of the batch', row(open, M)?.batchRole === 'master' && row(open, M)?.batchSize === 3, row(open, M) && { r: row(open, M).batchRole, s: row(open, M).batchSize });
  check("each Inherited work order carries its mark and the Master's number", [I1, I2].every((w) => row(open, w)?.batchRole === 'inherited' && row(open, w)?.batchMasterNo === M.no && row(open, w)?.batchMasterId === M.id), row(open, I1) && { r: row(open, I1).batchRole, m: row(open, I1).batchMasterNo });
  check('a work order outside a batch has no mark', !!row(open, FREE) && !row(open, FREE).batchRole);
  const batched = await allTabs('batched');
  check('Batch filter "In a batch": only batch work orders', [M, I1, I2].every((w) => !!row(batched, w)) && !row(batched, FREE) && batched.every((r) => !!r.batchRole), batched.length);
  const single = await allTabs('not_batched');
  check('Batch filter "Not in a batch": none of them', !!row(single, FREE) && [M, I1, I2].every((w) => !row(single, w)) && single.every((r) => !r.batchRole), single.length);
  const bad = await call('GET', `/work-orders/list-page?vesselId=${V}&status=Due&timeZone=UTC&batch=anything`, undefined, CE);
  check('an unknown filter value is refused', bad.status === 400, bad.text.slice(0, 160));

  hr('L2. Work Order Planner and its export');
  const planner = (await call('GET', `/work-orders/planner?vesselId=${V}&days=90`, undefined, CE)).json?.items ?? [];
  const pm = planner.find((p: any) => p.wouuid === M.wouuid); const pi = planner.find((p: any) => p.wouuid === I1.wouuid);
  check('planner rows carry the mark', pm?.batchRole === 'master' && pi?.batchRole === 'inherited' && pi?.batchMasterNo === M.no, { pm: pm?.batchRole, pi: pi?.batchRole });
  const xl = await call('POST', '/work-orders/planner/export', { items: [pm, pi, planner.find((p: any) => p.wouuid === FREE.wouuid)].filter(Boolean) }, CE);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(xl.buffer);
  const ws = wb.worksheets[0];
  const header = (ws.getRow(1).values as unknown[]).map((v) => String(v ?? ''));
  const col = header.indexOf('Batch / Master WO');
  const cell = (r: number) => String(ws.getRow(r).getCell(col).value ?? '');
  check('the Excel export has the Batch / Master WO column', xl.status === 200 && col > 0, header);
  check('it shows MASTER, the Master of an Inherited work order, and nothing for a single work order', /^MASTER/.test(cell(2)) && cell(3) === `INHERITED of ${M.no}` && cell(4) === '', [cell(2), cell(3), cell(4)]);

  hr('L2b. Every tab: a batch is listed together, the Master first (11-Dec-2026)');
  let openTab = '';
  for (const t of ['Planned', 'Due', 'Overdue']) {
    const rows = await listPage(t);
    if (!row(rows, M)) continue;
    openTab = t;
    const i = (w: { wouuid: string }) => rows.findIndex((r) => r.wouuid === w.wouuid);
    check(`tab ${t}: the Inherited work orders are directly under their Master`, [i(I1), i(I2)].sort((x, y) => x - y).join() === [i(M) + 1, i(M) + 2].join(), [i(M), i(I1), i(I2), i(FREE)]);
    const only = await listPage(t, 'batched');
    const j = (w: { wouuid: string }) => only.findIndex((r) => r.wouuid === w.wouuid);
    check(`tab ${t} with the Batch filter: same order`, j(M) >= 0 && [j(I1), j(I2)].sort((x, y) => x - y).join() === [j(M) + 1, j(M) + 2].join(), [j(M), j(I1), j(I2)]);
  }
  check('the Master was found in one of the open tabs', openTab !== '', openTab);

  hr("L2c. The Master's postponement is approved: the Inherited work orders are shown as postponed with it (11-Dec-2026)");
  const stored = (w: { wouuid: string }) => shipSql(`SELECT status || '|' || coalesce(postponement_end_date,'') FROM work_orders WHERE wouuid='${w.wouuid}'`);
  const before = { m: stored(M), i1: stored(I1), i2: stored(I2) };
  quiet(`UPDATE work_orders SET status='Postponement Approved', postponement_end_date='2027-02-15', postponement_reason='Awaiting Spares' WHERE wouuid='${M.wouuid}';`);
  const pp = await listPage('Postponed');
  const k = (w: { wouuid: string }) => pp.findIndex((r) => r.wouuid === w.wouuid);
  check('the Postponed tab shows the Master and both Inherited work orders', k(M) >= 0 && k(I1) >= 0 && k(I2) >= 0 && k(FREE) < 0, [k(M), k(I1), k(I2), k(FREE)]);
  check('directly under the Master', [k(I1), k(I2)].sort((x, y) => x - y).join() === [k(M) + 1, k(M) + 2].join(), [k(M), k(I1), k(I2)]);
  check("each Inherited work order shows Postponement Approved and the Master's date and reason",
    [I1, I2].every((w) => row(pp, w)?.computedStatus === 'Postponement Approved' && row(pp, w)?.postponementEndDate === '2027-02-15' && row(pp, w)?.postponementReason === 'Awaiting Spares' && row(pp, w)?.postponedWithMaster === true && row(pp, w)?.postponedWithMasterNo === M.no),
    row(pp, I1) && { s: row(pp, I1).computedStatus, d: row(pp, I1).postponementEndDate, r: row(pp, I1).postponementReason, w: row(pp, I1).postponedWithMaster });
  const stillOpen = await allTabs();
  check('they are no longer in Planned / Due / Overdue; the single work order still is', [M, I1, I2].every((w) => !row(stillOpen, w)) && !!row(stillOpen, FREE));
  check('nothing is stored on the Inherited work orders', stored(I1) === before.i1 && stored(I2) === before.i2, [stored(I1), stored(I2)]);
  const oneWo = (await call('GET', `/work-orders/${I1.id}`, undefined, CE)).json;
  const oneRow = oneWo?.workOrder ?? oneWo?.data ?? oneWo;
  check('the work order itself, when opened, shows the same', oneRow?.computedStatus === 'Postponement Approved' && oneRow?.postponementEndDate === '2027-02-15', oneRow && { s: oneRow.computedStatus, d: oneRow.postponementEndDate });
  const rePp = await call('POST', `/work-orders/${I1.id}/re-postpone-request`, { nextDueDate: '2027-03-20', reason: `${TAG} re-postpone`, postponementReason: 'Awaiting Spares' }, CE);
  check('an Inherited work order still cannot be postponed on its own', rePp.status >= 400 && stored(I1) === before.i1, rePp.text.slice(0, 200));
  const out = await call('POST', `/work-order-batches/${M.id}/remove`, { workOrderId: I2.id }, CE);
  check('an Inherited work order can leave the batch while the Master is postponed', out.status === 200, out.text.slice(0, 200));
  const afterOpen = await allTabs(); const afterPp = await listPage('Postponed');
  check('after leaving it shows its own status again, without the postponement date', !!row(afterOpen, I2) && !row(afterPp, I2) && row(afterOpen, I2)?.computedStatus !== 'Postponement Approved' && !row(afterOpen, I2)?.postponementEndDate && !row(afterOpen, I2)?.postponedWithMaster,
    row(afterOpen, I2) && { s: row(afterOpen, I2).computedStatus, d: row(afterOpen, I2).postponementEndDate });
  check('the other Inherited work order stays postponed with the Master', row(afterPp, I1)?.computedStatus === 'Postponement Approved');
  quiet(`UPDATE work_orders SET status='${before.m.split('|')[0]}', postponement_end_date=NULL, postponement_reason=NULL WHERE wouuid='${M.wouuid}';`);
  const backOpen = await allTabs();
  check('when the Master is no longer postponed the Inherited work order shows its own status again', !!row(backOpen, I1) && row(backOpen, I1)?.computedStatus !== 'Postponement Approved' && !row(backOpen, I1)?.postponedWithMaster, row(backOpen, I1)?.computedStatus);
  const again = await call('POST', '/work-order-batches', { masterId: M.id, workOrderIds: [I2.id], source: 'planner' }, CE);
  check('the work order that left is added to the batch again for the next part', again.status === 200 && again.json?.batch?.members?.length === 2, again.text.slice(0, 200));

  hr('L3. Pending Approval: the batch is listed together');
  const now = () => new Date().toISOString();
  const partB = { startDateTime: now(), completionDateTime: now(), dateCompleted: now(), performedBy: 'Third Engineer', executionAssignedTo: 'Third Engineer', noOfPersons: '2', totalTimeHours: '3', manhours: '6',
    workCarriedOut: `${TAG} work carried out on the batch`, consumedSpareParts: [] };
  const solo = await call('PATCH', `/work-orders/${FREE.id}`, { ...partB, noOfPersons: '1', totalTimeHours: '2', manhours: '2', status: 'Pending Approval' }, THIRD);
  const sub = await call('POST', `/work-order-batches/${M.id}/submit`, { master: partB }, THIRD);
  check('the batch and the single work order are submitted', sub.status === 200 && sub.json?.submitted?.length === 3 && solo.status < 300, [sub.text.slice(0, 160), solo.text.slice(0, 120)]);
  const pending = await listPage('Pending Approval');
  const at = (w: { wouuid: string }) => pending.findIndex((r) => r.wouuid === w.wouuid);
  check('the Inherited work orders are directly under their Master', at(M) >= 0 && [at(I1), at(I2)].sort().join() === [at(M) + 1, at(M) + 2].join(), [at(M), at(I1), at(I2), at(FREE)]);

  hr('L4. After approval: history and report');
  const ok = { ceApprovalRemarks: `${TAG} chief engineer remarks long enough`, skippedCyclesJustification: `${TAG} justification text of more than thirty characters` };
  const dec = await call('POST', `/work-order-batches/${M.id}/decide`, { decisions: { [M.id]: { action: 'approve', ...ok }, [I1.id]: { action: 'approve', ...ok }, [I2.id]: { action: 'approve', ...ok } } }, CE);
  await call('PATCH', `/work-orders/${FREE.id}`, { status: 'Completed', approvalAction: 'approved', ...ok }, CE);
  const st = (w: { wouuid: string }) => shipSql(`SELECT status FROM work_orders WHERE wouuid='${w.wouuid}'`);
  check('all four are completed', dec.status === 200 && [M, I1, I2, FREE].every((w) => st(w) === 'Completed'), [M, I1, I2, FREE].map(st));
  const hist = (w: { wouuid: string }) => shipSql(`SELECT coalesce(remarks,'') FROM component_maintenance_history WHERE work_order_id='${w.wouuid}'`);
  check('the history of an Inherited work order says with which Master it was completed', [I1, I2].every((w) => hist(w).startsWith(`Completed together with Master ${M.no}`)), hist(I1));
  check('the history of the Master and of a single work order is as before', !/Completed together/.test(hist(M)) && !/Completed together/.test(hist(FREE)) && hist(M) !== '', [hist(M), hist(FREE)]);
  const today = now().slice(0, 10);
  const from = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10); const to = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const rep = (await call('GET', `/reports/completed-jobs/preview?vesselId=${V}&dateFrom=${from}&dateTo=${to}`, undefined, CE)).json;
  const line = (w: { wouuid: string; no: string }) => (rep?.data ?? []).find((r: any) => r.workOrderId === w.wouuid || r.workOrderNo === w.no);
  check('Completed Jobs report: the Inherited work orders show 0 manhours, as entered', [I1, I2].every((w) => !!line(w) && Number(line(w).manHours) === 0 && String(line(w).manHours) !== '—'), [line(I1)?.manHours, line(I2)?.manHours, today]);
  check('the Master shows its own manhours; a single work order is unchanged', Number(line(M)?.manHours) === 6 && Number(line(FREE)?.manHours) === 2, [line(M)?.manHours, line(FREE)?.manHours]);
  const done = await listPage('Completed', 'batched');
  check('the Completed tab still shows who was Master and who Inherited', row(done, M)?.batchRole === 'master' && row(done, I1)?.batchRole === 'inherited', done.length);

  cleanup();
  console.log(`${NL}${fails === 0 ? 'ALL PASS' : 'FAILURES'} — ${passes} passed, ${fails} failed`);
  process.exit(fails === 0 ? 0 : 1);
})().catch((e) => { console.error(e); cleanup(); process.exit(1); });
