/**
 * Regression harness — Work Order Batching: notifications and the batch document (10-Dec-2026).
 * Runs on the vessel of the test pair only (AE_TEST_SHIP_BASE, default :5177; container AE_TEST_SHIP).
 *
 *   N1  Submit: ONE notice per batch, addressed to the approver rank of the vessel; the approver sees it in
 *       the bell list, the person who submitted does not.
 *   N2  Decision: the person who submitted gets ONE notice with the result; the approver's notice can be
 *       marked as read.
 *   N3  The batch document: the full record of the Master and of every Inherited work order.
 *   npx tsx scripts/test-wo-batch-notify.ts
 */
import { execFileSync } from 'child_process';

const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const CONTAINER = process.env.AE_TEST_SHIP || 'pms-ship-wb6';
const shipSql = (q: string): string =>
  execFileSync('docker', ['exec', '-i', CONTAINER, 'su', 'postgres', '-c', "psql -d pms_arch_ship -tA -F '|'"], { encoding: 'utf8', input: q + '\n' }).trim();
const quiet = (q: string) => shipSql(`SET sync.bypass_trigger='true'; ${q}`);

const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86';
const TAG = 'WBN';
const CE = { id: 'wbn-ce', name: 'WBN Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
const THIRD = { id: 'wbn-3e', name: 'WBN Third Engineer', role: 'Vessel User', type: 'Ship', rank: 'Third Engineer' };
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
        DELETE FROM approval_notifications WHERE subject_ref IN (${u});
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
    ORDER BY j.id DESC LIMIT 3`).split(NL).filter(Boolean).map((l) => { const [id, juuid, last, next] = l.split('|'); return { id, juuid, last, next }; });
  check('three Calendar Jobs found', jobs.length === 3, jobs.length);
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
  check('three work orders generated', wos.length === 3, wos.length);
  const [M, I1, I2] = wos;
  check('batch made', (await call('POST', '/work-order-batches', { masterId: M.id, workOrderIds: [I1.id, I2.id], source: 'planner' }, CE)).status === 200);
  const notices = (kind: string) => shipSql(`SELECT user_uuid||'|'||title FROM approval_notifications WHERE subject_ref='${M.wouuid}' AND kind='${kind}' ORDER BY id`).split(NL).filter(Boolean);
  const waitFor = async (fn: () => boolean) => { for (let i = 0; i < 20; i++) { if (fn()) return true; await sleep(1500); } return false; };
  const inbox = async (who: any) => ((await call('GET', '/approvals/notifications', undefined, who)).json ?? []) as any[];

  hr('N1. Submit: one notice for the approver');
  const now = () => new Date().toISOString();
  const partB = { startDateTime: now(), completionDateTime: now(), dateCompleted: now(), performedBy: 'Third Engineer', executionAssignedTo: 'Third Engineer', noOfPersons: '2', totalTimeHours: '3', manhours: '6',
    workCarriedOut: `${TAG} work carried out on the batch`, consumedSpareParts: [] };
  const sub = await call('POST', `/work-order-batches/${M.id}/submit`, { master: partB }, THIRD);
  check('batch submitted', sub.status === 200 && sub.json?.submitted?.length === 3, sub.text.slice(0, 200));
  await waitFor(() => notices('pending-approval').length > 0);
  const n1 = notices('pending-approval');
  const approver = shipSql(`SELECT lower(coalesce(approver,'')) FROM work_orders WHERE wouuid='${M.wouuid}'`);
  check('ONE notice for the whole batch, addressed to the approver rank of this vessel', n1.length === 1 && n1[0].startsWith(`rank:${V}:${approver}|`), n1);
  check('it names the Master and the number of work orders', n1[0].includes(M.no) && /3 work orders/.test(n1[0]), n1[0]);
  const ceBox = await inbox({ ...CE, rank: approver.replace(/\b\w/g, (c) => c.toUpperCase()) });
  const mineCe = ceBox.find((r) => r.subjectRef === M.wouuid);
  check('the approver sees it in the notification list', !!mineCe && mineCe.kind === 'pending-approval' && mineCe.screenId === 'pms-wo-batch' && !mineCe.readAt, ceBox.slice(0, 2));
  check('the person who submitted does not', !(await inbox(THIRD)).some((r) => r.subjectRef === M.wouuid));
  const read = await call('PATCH', `/approvals/notifications/${mineCe?.anuuid}/read`, {}, { ...CE, rank: approver.replace(/\b\w/g, (c) => c.toUpperCase()) });
  check('the approver can mark it as read', read.status === 200 && read.json?.updated === 1 && shipSql(`SELECT count(*) FROM approval_notifications WHERE subject_ref='${M.wouuid}' AND read_at IS NOT NULL`) === '1', read.text.slice(0, 160));

  hr('N2. Decision: one notice for the person who submitted');
  const ok = { ceApprovalRemarks: `${TAG} chief engineer remarks long enough`, skippedCyclesJustification: `${TAG} justification text of more than thirty characters` };
  const dec = await call('POST', `/work-order-batches/${M.id}/decide`, { decisions: { [M.id]: { action: 'approve', ...ok }, [I1.id]: { action: 'approve', ...ok }, [I2.id]: { action: 'reject', rejectionComments: `${TAG} photos missing` } } }, CE);
  check('batch decided: two approved, one rejected', dec.status === 200 && (dec.json?.results ?? []).filter((r: any) => r.ok).length === 3, dec.text.slice(0, 200));
  await waitFor(() => notices('returned').length > 0);
  const n2 = notices('returned');
  check('ONE notice with the result, addressed to the person who submitted', n2.length === 1 && n2[0].startsWith(`${THIRD.id}|`) && /2 approved, 1 rejected/.test(n2[0]) && n2[0].includes(M.no), n2);
  check('that person sees it in the notification list', (await inbox(THIRD)).some((r) => r.subjectRef === M.wouuid && r.kind === 'returned'));
  check('a notification never held up the work orders', shipSql(`SELECT string_agg(status, '/' ORDER BY work_order_no) FROM work_orders WHERE wouuid IN (${inList([M.wouuid, I1.wouuid])})`) === 'Completed/Completed');

  hr('N3. The batch document');
  const d = (await call('GET', `/work-order-batches/document/${I1.wouuid}`, undefined, THIRD)).json?.document;
  check('asked from an Inherited work order: the Master and the Inherited work order still in the batch, with their full records', d?.master?.workOrder?.wouuid === M.wouuid && d?.members?.length === 1 && d.members[0].workOrder.wouuid === I1.wouuid
    && d.master.workOrder.workCarriedOut === partB.workCarriedOut && String(d.members[0].workOrder.noOfPersons) === '0' && Array.isArray(d.master.forms) && Array.isArray(d.master.documents), d && { m: d.master?.workOrder?.workOrderNo, n: d.members?.length });
  const none = (await call('GET', `/work-order-batches/document/${I2.wouuid}`, undefined, THIRD)).json;
  check('a work order that has left the batch has no batch document', none?.document === null, none);

  cleanup();
  console.log(`${NL}${fails === 0 ? 'ALL PASS' : 'FAILURES'} — ${passes} passed, ${fails} failed`);
  process.exit(fails === 0 ? 0 : 1);
})().catch((e) => { console.error(e); cleanup(); process.exit(1); });
