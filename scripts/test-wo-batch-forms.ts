/**
 * Regression harness — Work Order Batching, Stage 4: forms in a batch (9-Dec-2026).
 * Needs the office + vessel pair built from this tree (single-tenant test pair):
 *   office AE_TEST_BASE (default :5077, DB pms_ae_test, file scanner configured) · vessel AE_TEST_SHIP_BASE (default :5177), container AE_TEST_SHIP
 *
 *   G1  The Master lists every form of the batch once, with "Required by"; a form the Master's own Job does not
 *       need gets a row on the Master (Optional for the Master); the newest revision is used.
 *   G2  Recording the work on the Master waits for the forms of every work order; an Inherited work order's own
 *       forms cannot be filled on that work order.
 *   G3  Filled once on the Master: each work order that has the form gets its own copy; a copy follows its own
 *       Job's setting (only the copy whose Job asks for office approval goes to the office).
 *   G4  One Master (captain) override covers the waiting approvals of the batch. Submitting waits for the
 *       before-submit forms of every work order, and the answer names the work order and the form.
 *   G5  Other work orders can be ticked for a form (Optional copy) and unticked; a required one cannot.
 *   G6  The Master's form completed again: copies that are not approved are updated.
 *   G7  Office: the copy is rejected, that work order leaves the batch and is reworked on its own.
 *   G8  Office approves the waiting copies of the batch in one action; an approved copy is never changed.
 *   G9  Yes / No / NA answers with an upload: linked work orders get the answer and their own copy of the file,
 *       the others get NA. The batch is submitted.
 * Refuses an office DB not ending in _test. Restores what it changes on both sides.
 *   npx tsx scripts/test-wo-batch-forms.ts
 */
import { Pool } from 'pg';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { wordLike } from '../server/modules/form-library/__tests__/zipFixture';

const SHORE = process.env.AE_TEST_BASE || 'http://localhost:5077/technical/api';
const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const CONTAINER = process.env.AE_TEST_SHIP || 'pms-ship-wb6';
const DB = process.env.AE_TEST_DB || 'pms_ae_test';
if (!DB.endsWith('_test')) { console.error(`refusing: database '${DB}' is not a *_test database`); process.exit(2); }
const pool = new Pool({ connectionString: `postgres://postgres:admin123@localhost:5432/${DB}` });
const shoreSql = async (q: string, p: any[] = []) => (await pool.query(q, p)).rows;
const shipSql = (q: string): string =>
  execFileSync('docker', ['exec', '-i', CONTAINER, 'su', 'postgres', '-c', 'psql -d pms_arch_ship -tA'], { encoding: 'utf8', input: q + '\n' }).trim();
const shipQuiet = (q: string) => shipSql(`SET sync.bypass_trigger='true'; ${q}`);

const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86';
const TAG = `BFT${Date.now().toString(36).toUpperCase()}`;
const SCREEN = 'pms-wo-form-approval';
const SPECIAL = 'job:office-reviewers';
type Who = { id: string; name: string; role: string; type: string; rank: string };
const ADMIN: Who = { id: 'bft-admin', name: 'BFT Admin', role: 'Sail Admin', type: 'Office', rank: 'Technical Superintendent' };
const CE: Who = { id: 'bft-ce', name: 'BFT Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
const THIRD: Who = { id: 'bft-3e', name: 'BFT Third Engineer', role: 'Vessel User', type: 'Ship', rank: 'Third Engineer' };
const MASTER: Who = { id: 'bft-master', name: 'BFT Master', role: 'Vessel Admin', type: 'Ship', rank: 'Master' };
const headersOf = (who: Who) => ({ 'x-user-id': who.id, 'x-user-name': encodeURIComponent(who.name), 'x-user-role': encodeURIComponent(who.role), 'x-user-type': who.type, 'x-rank': who.rank });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NL = String.fromCharCode(10);

let passes = 0; let fails = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : `  → ${JSON.stringify(detail)?.slice(0, 480)}`}`);
  ok ? passes++ : fails++;
};
const hr = (t: string) => console.log(`${NL}── ${t}`);
async function call(base: string, method: string, p: string, body: unknown, who: Who) {
  let r: Response | null = null;
  for (let attempt = 0; ; attempt++) {
    try { r = await fetch(`${base}${p}`, { method, headers: { ...headersOf(who), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }); break; }
    catch (e) { if (attempt >= 3) throw e; await sleep(4000); }
  }
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
async function upload(base: string, p: string, file: { name: string; buffer: Buffer; type?: string }, who: Who, fields: Record<string, string> = {}) {
  const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('file', new Blob([file.buffer], file.type ? { type: file.type } : undefined), file.name);
  const r = await fetch(`${base}${p}`, { method: 'POST', headers: headersOf(who), body: fd });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
async function bytes(base: string, p: string, who: Who) {
  const r = await fetch(`${base}${p}`, { headers: headersOf(who) });
  return { status: r.status, buffer: Buffer.from(await r.arrayBuffer()) };
}
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const codeOf = (r: { json: any }) => r.json?.details?.code ?? r.json?.code ?? null;
const syncShip = async () => { for (let i = 0; i < 8; i++) { const r = await call(SHIP, 'POST', '/sync/trigger', { vesselId: V }, ADMIN);
  if (r.json?.success && !r.json.remainingPush && !r.json.remainingPull && !r.json.remainingFilePull) { await sleep(2500); return r.json; } await sleep(3000); } return null; };
async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, ms = 60000): Promise<T | undefined> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v as T; if (Date.now() > end) return undefined; await sleep(2500); }
}
const formsOf = async (base: string, wo: string, who: Who) => (await call(base, 'GET', `/work-orders/${wo}/forms`, undefined, who)).json;
const byId = (list: any, formId: string) => [...(list?.safety ?? []), ...(list?.operational ?? [])].find((f: any) => f.formId === formId && f.copyNo === 1);
const pendingReq = async (wof: string) => (await shoreSql(`SELECT requuid FROM apprv_requests WHERE subject_ref=$1 AND screen_id=$2 AND status='pending'`, [wof, SCREEN]))[0];
const inList = (u: string[]) => u.map((x) => `'${x}'`).join(',');

interface Job { juuid: string; id: string; job_no: string; roles: unknown; rule: string | null }
let jobs: Job[] = []; let hidden: string[] = []; const created: string[] = []; const shipRestore: string[] = []; const shoreRestore: Array<() => Promise<void>> = [];

async function cleanup() {
  try {
    const j = jobs.map((x) => x.juuid);
    if (created.length) {
      await shoreSql(`DELETE FROM audit_log WHERE entity_type='approval_request' AND entity_id IN (SELECT requuid FROM apprv_requests WHERE subject_ref IN (SELECT wofuuid FROM work_order_forms WHERE work_order_id = ANY($1)))`, [created]).catch(() => {});
      await shoreSql(`DELETE FROM approval_notifications WHERE subject_ref IN (SELECT wofuuid FROM work_order_forms WHERE work_order_id = ANY($1))`, [created]).catch(() => {});
      await shoreSql(`DELETE FROM apprv_request_slots WHERE requuid IN (SELECT requuid FROM apprv_requests WHERE subject_ref IN (SELECT wofuuid FROM work_order_forms WHERE work_order_id = ANY($1)))`, [created]).catch(() => {});
      await shoreSql(`DELETE FROM apprv_requests WHERE subject_ref IN (SELECT wofuuid FROM work_order_forms WHERE work_order_id = ANY($1))`, [created]).catch(() => {});
      await shoreSql(`DELETE FROM work_order_links WHERE master_wo_id = ANY($1) OR inherited_wo_id = ANY($1)`, [created]);
      await shoreSql(`UPDATE work_orders SET is_deleted=true WHERE wouuid = ANY($1)`, [created]);
      try { shipQuiet(`DELETE FROM work_order_links WHERE master_wo_id IN (${inList(created)}) OR inherited_wo_id IN (${inList(created)}); UPDATE work_orders SET is_deleted=true WHERE wouuid IN (${inList(created)});`); } catch (e) { console.error('vessel clean-up failed', e); }
    }
    await shoreSql(`DELETE FROM apprv_workflows WHERE label LIKE 'BFT%'`);
    await shoreSql(`DELETE FROM apprv_scope_settings WHERE module_id='technical' AND screen_id=$1`, [SCREEN]);
    await shoreSql(`DELETE FROM master_user_vessels WHERE user_uuid LIKE 'bft-%'`);
    await shoreSql(`DELETE FROM master_users WHERE id LIKE 'bft-%'`);
    if (j.length) {
      for (const job of jobs) await shoreSql(`UPDATE jobs SET office_reviewer_role_ruids=$2::jsonb, office_reviewer_rule=$3 WHERE juuid=$1`, [job.juuid, JSON.stringify(job.roles ?? []), job.rule ?? 'any']);
      const forms = (await shoreSql(`SELECT fluuid FROM pms_form_library WHERE form_id ILIKE $1`, [`${TAG}%`])).map((x: any) => x.fluuid);
      if (forms.length) {
        await shoreSql(`DELETE FROM sync_file_queue WHERE table_name='job_form_requirements' AND row_uuid IN (SELECT jfruuid FROM job_form_requirements WHERE form_uuid = ANY($1::text[]))`, [forms]);
        await shoreSql(`DELETE FROM job_form_requirements WHERE form_uuid = ANY($1::text[])`, [forms]);
        await shoreSql(`UPDATE pms_form_library SET is_deleted=true WHERE fluuid = ANY($1::text[])`, [forms]);
      }
      try { shipQuiet(`DELETE FROM job_form_requirements WHERE job_id IN (${inList(j)});`); } catch { /* vessel */ }
    }
    if (hidden.length) {
      await shoreSql(`UPDATE work_orders SET is_deleted=false WHERE wouuid = ANY($1)`, [hidden]);
      try { shipQuiet(`UPDATE work_orders SET is_deleted=false WHERE wouuid IN (${inList(hidden)});`); } catch { /* vessel */ }
    }
    for (const q of shipRestore) { try { shipQuiet(q); } catch (e) { console.error('vessel restore failed', e); } }
    for (const f of shoreRestore) await f();
    console.log(`${NL}   restored`);
  } catch (e) { console.error('CLEANUP FAILED', e); fails++; }
}

(async () => {
  hr('0. set-up: three Jobs with forms, a batch on the vessel');
  await shoreSql(`DELETE FROM apprv_workflows WHERE label LIKE 'BFT%'`);
  const role = (await shoreSql(`SELECT ruid, assigned_role FROM admn_role_master r WHERE is_active=true AND is_deleted=false AND roletype <> 'Ship'
    AND assigned_role NOT IN ('Sail Admin','PMS Admin') ORDER BY assigned_role LIMIT 1`))[0];
  const USER_A: Who = { id: 'bft-a', name: 'BFT Reviewer', role: role.assigned_role, type: 'Office', rank: 'Technical Superintendent' };
  for (const u of [ADMIN, USER_A, CE, THIRD, MASTER]) {
    await shoreSql(`INSERT INTO master_users (id, full_name, role, user_type, is_deleted) VALUES ($1,$2,$3,$4,false)
      ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, full_name=EXCLUDED.full_name, is_deleted=false`, [u.id, u.name, u.role, u.type]);
  }
  await shoreSql(`INSERT INTO master_user_vessels (user_uuid, vessel_id, is_active, map_status) VALUES ($1,$2,true,'unmapped') ON CONFLICT (user_uuid, vessel_id) DO UPDATE SET is_active=true`, [USER_A.id, V]);
  // The office reviewer's role can see work orders (Access Control), as any office user who reviews forms.
  const officeRight = await shoreSql(`SELECT a.id, a.can_view, a.is_deleted FROM adm_role_menu_access a JOIN adm_menumaster_ac m ON m.muid=a.menu_muid WHERE a.role_ruid=$1 AND m.name='pms-work-orders'`, [role.ruid]);
  await shoreSql(`INSERT INTO adm_role_menu_access (role_ruid, menu_muid, can_view, can_create, can_edit, can_delete, is_deleted)
    SELECT $1, m.muid, true, false, false, false, false FROM adm_menumaster_ac m WHERE m.name='pms-work-orders'
    ON CONFLICT (role_ruid, menu_muid) DO UPDATE SET can_view=true, is_deleted=false`, [role.ruid]);
  shoreRestore.push(async () => {
    if (officeRight.length) await shoreSql(`UPDATE adm_role_menu_access SET can_view=$2, is_deleted=$3 WHERE id=$1`, [officeRight[0].id, officeRight[0].can_view, officeRight[0].is_deleted]);
    else await shoreSql(`DELETE FROM adm_role_menu_access WHERE role_ruid=$1 AND menu_muid IN (SELECT muid FROM adm_menumaster_ac WHERE name='pms-work-orders')`, [role.ruid]);
  });
  jobs = await shoreSql(`SELECT j.juuid, j.id, j.job_no, j.office_reviewer_role_ruids roles, j.office_reviewer_rule rule FROM jobs j JOIN components c ON c.cuuid = j.component_id
    WHERE j.vessel_id=$1 AND coalesce(j.is_deleted,false)=false AND coalesce(j.is_active,true)=true AND coalesce(j.data_scope,'vessel')='vessel'
      AND j.maintenance_basis='Calendar' AND j.job_no IS NOT NULL AND j.department='Engine' AND (j.criticality IS NULL OR j.criticality <> 'Yes') AND (c.critical IS NOT TRUE)
      AND j.level2_reviewer_rank_id IS NULL AND coalesce(jsonb_array_length(j.office_reviewer_role_ruids),0)=0
      AND j.frequency_value IS NOT NULL AND j.frequency_unit IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM job_form_requirements r WHERE r.job_id=j.juuid AND r.is_deleted=false)
      AND NOT EXISTS (SELECT 1 FROM job_component_links l WHERE l.job_id = j.juuid AND l.component_id <> j.component_id)
    ORDER BY j.juuid DESC LIMIT 3`, [V]) as Job[];
  check('three Calendar Jobs without forms found', jobs.length === 3, jobs.length);
  if (jobs.length !== 3) return;
  const [JM, J1, J2] = jobs;
  const juuids = jobs.map((j) => j.juuid);
  try { shipQuiet(`DELETE FROM job_form_requirements WHERE job_id IN (${inList(juuids)});`); } catch { /* fresh vessel */ }
  hidden = (await shoreSql(`SELECT wouuid FROM work_orders WHERE job_id = ANY($1) AND coalesce(is_deleted,false)=false AND status NOT IN ('Completed','Cancelled')`, [juuids])).map((r: any) => r.wouuid);
  if (hidden.length) { await shoreSql(`UPDATE work_orders SET is_deleted=true WHERE wouuid = ANY($1)`, [hidden]); shipQuiet(`UPDATE work_orders SET is_deleted=true WHERE wouuid IN (${inList(hidden)});`); }
  const dates = shipSql(`SELECT juuid||'|'||coalesce(last_done_date::text,'')||'|'||coalesce(next_due_date::text,'') FROM jobs WHERE juuid IN (${inList(juuids)})`).split(NL).filter(Boolean);
  for (const d of dates) { const [u, last, next] = d.split('|'); shipRestore.push(`UPDATE jobs SET last_done_date=${last ? `'${last}'` : 'NULL'}, next_due_date=${next ? `'${next}'` : 'NULL'} WHERE juuid='${u}';`); }
  shipQuiet(`UPDATE jobs SET last_done_date='2026-10-01', next_due_date='25-Dec-2026' WHERE juuid IN (${inList(juuids)});`);
  const rightsBefore = shipSql(`SELECT a.id FROM adm_role_menu_access a JOIN admn_role_master r ON r.ruid=a.role_ruid WHERE r.assigned_role IN ('Vessel Admin','Vessel User')`).split(NL).filter(Boolean);
  shipRestore.push(`DELETE FROM adm_role_menu_access WHERE role_ruid IN (SELECT ruid FROM admn_role_master WHERE assigned_role IN ('Vessel Admin','Vessel User'))${rightsBefore.length ? ` AND id NOT IN (${rightsBefore.join(',')})` : ''};`);
  for (const r of ['Vessel Admin', 'Vessel User']) shipQuiet(`INSERT INTO adm_role_menu_access (role_ruid, menu_muid, can_view, can_create, can_edit, can_delete, is_deleted)
    SELECT r.ruid, m.muid, true, false, true, false, false FROM admn_role_master r CROSS JOIN adm_menumaster_ac m WHERE r.assigned_role='${r}' AND m.name='pms-work-orders'
    ON CONFLICT (role_ruid, menu_muid) DO UPDATE SET can_view=true, can_edit=true, is_deleted=false;`);

  // WO Form Approval workflow, and Office Reviewer role on the third Job (its form needs office approval).
  await shoreSql(`UPDATE jobs SET office_reviewer_role_ruids=$2::jsonb, office_reviewer_rule='any' WHERE juuid=$1`, [J2.juuid, JSON.stringify([role.ruid])]);
  const chain = { scope: { moduleId: 'technical', screenId: SCREEN, actionId: '' }, classification: 'Form Approval', mode: 'simple', label: `BFT ${TAG} chain`,
    nodes: [{ key: 'step-1', type: 'approval-step', label: 'Form approval', ordinal: 0, quorum: { rule: 'all' }, slots: [{ roleId: SPECIAL, roleLabel: "Job's Office Reviewers" }] }, { key: 'end', type: 'end', label: 'End', ordinal: 1 }],
    edges: [{ from: 'step-1', to: 'end' }] };
  const saved = await call(SHORE, 'POST', '/approval-engine/workflows', chain, ADMIN);
  check('office: WO Form Approval workflow saved', saved.status === 201, saved.json ?? saved.text.slice(0, 300));

  const v0 = wordLike(`${TAG} permit blank`); const c0 = wordLike(`${TAG} checklist blank`);
  const mk = async (id: string, name: string, category: string, buffer: Buffer) =>
    (await upload(SHORE, '/form-library/forms', { name: `${id}.docx`, buffer }, ADMIN, { formId: `${TAG}-${id}`, formName: `${TAG} ${name}`, category })).json;
  const fPermit = await mk('PERMIT', 'Work Permit', 'safety', v0);
  const fCheck = await mk('CHECK', 'Completion Checklist', 'operational', c0);
  const P = `${TAG}-PERMIT`; const C = `${TAG}-CHECK`;
  const add = (job: Job, items: unknown[]) => call(SHORE, 'POST', `/jobs/${job.juuid}/form-requirements`, { items }, ADMIN);
  const a0 = await add(JM, [{ formUuid: fPermit.fluuid, whenNeeded: 'attach_before_submit' }]);
  const a1 = await add(J1, [{ formUuid: fPermit.fluuid, whenNeeded: 'attach_before_start' }, { formUuid: fCheck.fluuid, whenNeeded: 'attach_before_submit' }]);
  const a2 = await add(J2, [{ formUuid: fPermit.fluuid, whenNeeded: 'office_approval' }]);
  check('forms set on the three Jobs (the same permit at three different levels; a checklist on one Job)', a0.status === 201 && a1.status === 201 && a2.status === 201, [a0.text.slice(0, 160), a1.text.slice(0, 160), a2.text.slice(0, 160)]);
  check('synced to the vessel', !!(await syncShip()));
  // The second Job holds a newer revision of the permit than the other two.
  shipQuiet(`UPDATE job_form_requirements SET source_revision_no = source_revision_no + 1 WHERE job_id='${J1.juuid}' AND form_id='${P}';`);
  const newestJfr = shipSql(`SELECT jfruuid||'|'||source_revision_no FROM job_form_requirements WHERE job_id='${J1.juuid}' AND form_id='${P}'`).split('|');

  const wos: Array<{ id: string; wouuid: string; no: string }> = [];
  for (const j of jobs) {
    const g = await call(SHIP, 'POST', `/jobs/${j.id}/generate-wo`, { reason: 'Planning' }, CE);
    if (g.json?.wouuid) { created.push(g.json.wouuid); wos.push({ id: g.json.id, wouuid: g.json.wouuid, no: g.json.workOrderNo }); }
  }
  check('three work orders generated on the vessel', wos.length === 3, wos.length);
  if (wos.length !== 3) return;
  const [M, W1, W2] = wos;
  const mk1 = await call(SHIP, 'POST', '/work-order-batches', { masterId: M.id, workOrderIds: [W1.id, W2.id], source: 'planner' }, CE);
  check('batch made: Master + two Inherited work orders', mk1.status === 200 && mk1.json?.batch?.members?.length === 2, mk1.text.slice(0, 200));
  const batchForms = async (base: string, who: Who) => (await call(base, 'GET', `/work-order-batches/forms/${M.wouuid}`, undefined, who)).json?.forms;
  const group = (v: any, formId: string) => (v?.groups ?? []).find((g: any) => g.formId === formId);
  const copyOf = (g: any, w: { wouuid: string }) => (g?.copies ?? []).find((c: any) => c.wouuid === w.wouuid);
  const wofOf = (w: { wouuid: string }, formId: string) => shipSql(`SELECT wofuuid FROM work_order_forms WHERE work_order_id='${w.wouuid}' AND form_id='${formId}' AND copy_no=1 AND is_deleted=false`);
  const formCol = (w: { wouuid: string }, formId: string, col: string) => shipSql(`SELECT coalesce((${col})::text,'') FROM work_order_forms WHERE work_order_id='${w.wouuid}' AND form_id='${formId}' AND copy_no=1 AND is_deleted=false`);
  const woStatus = (w: { wouuid: string }) => shipSql(`SELECT status FROM work_orders WHERE wouuid='${w.wouuid}'`);

  hr('G1. One list on the Master');
  let v = await batchForms(SHIP, CE);
  const gp = group(v, P); const gc = group(v, C);
  check('the permit is listed once, required by all three work orders, with the strictest setting of the batch', !!gp && gp.requiredBy.length === 3 && gp.strictestLevel === 'office_approval' && gp.copies.length === 2, gp);
  check('each copy keeps its own Job setting', copyOf(gp, W1)?.whenNeeded === 'attach_before_start' && copyOf(gp, W2)?.whenNeeded === 'office_approval' && copyOf(gp, W1)?.neededByJob === true, gp?.copies);
  check('the checklist is required by one work order only, and can be linked to the other', !!gc && gc.requiredBy.length === 1 && gc.requiredBy[0] === W1.no && gc.canLink.length === 1 && gc.canLink[0].wouuid === W2.wouuid, gc);
  check("the Master got a row for the checklist (its own Job does not ask for it): Optional for the Master", !!gc?.lead && gc.lead.neededByMasterJob === false && formCol(M, C, 'when_needed') === 'optional', gc?.lead);
  check('the Jobs hold different revisions of the permit: the newest is used on the Master', gp.revisionsDiffer === true && String(gp.newestRevisionNo) === newestJfr[1] && formCol(M, P, 'job_form_uuid') === newestJfr[0], [gp.newestRevisionNo, newestJfr, formCol(M, P, 'job_form_uuid')]);
  const mList = await formsOf(SHIP, M.wouuid, CE);
  check("the Master's own form list shows both forms", !!byId(mList, P) && !!byId(mList, C), [mList?.safety?.length, mList?.operational?.length]);
  // 11-Dec-2026 (QA round 1): the Master's own row shows the setting of the batch, not "Optional".
  check("the Master's checklist row is Optional for the Master itself but carries the setting of the batch", byId(mList, C)?.whenNeeded === 'optional' && byId(mList, C)?.batch?.level === gc.strictestLevel && gc.strictestLevel !== 'optional' && byId(mList, C)?.batch?.requiredBy?.[0] === W1.no,
    { own: byId(mList, C)?.whenNeeded, batch: byId(mList, C)?.batch });
  check("the Master's permit row carries the strictest setting of the batch", byId(mList, P)?.batch?.level === 'office_approval' && byId(mList, P)?.batch?.masterId === M.id, byId(mList, P)?.batch);
  check('a work order that can be linked is listed with its name and component (for the link window)', typeof gc.canLink[0]?.jobTitle === 'string' && gc.canLink[0].jobTitle.length > 0 && 'component' in gc.canLink[0], gc.canLink[0]);

  hr('G2. The lock covers the whole batch');
  check('recording the work on the Master is locked, and the reason names an Inherited work order', mList?.gate?.workAllowed === false && (mList.gate.workLockReason ?? '').includes(W1.no) , mList?.gate);
  const d0 = await call(SHIP, 'PATCH', `/work-orders/${M.id}`, { draftExecutionData: { workCarriedOut: `${TAG} too early` } }, THIRD);
  check('the server refuses to record work on the Master until the forms are done', d0.status === 400 && codeOf(d0) === 'WO_FORMS_BEFORE_WORK', d0.text.slice(0, 220));
  const direct = await upload(SHIP, `/work-order-forms/${wofOf(W1, P)}/upload`, { name: 'p.docx', buffer: wordLike(`${TAG} direct`) }, THIRD);
  check("an Inherited work order's own form cannot be filled on that work order", direct.status === 409 && codeOf(direct) === 'WO_FORM_FILLED_ON_MASTER' && formCol(W1, P, 'state') === 'blank', direct.text.slice(0, 220));
  const w1List = await formsOf(SHIP, W1.wouuid, CE);
  check('the Inherited work order shows why its forms are read-only', /filled on the Master work order/.test(byId(w1List, P)?.lockedReason ?? '') && byId(w1List, P)?.can?.upload === false, byId(w1List, P)?.lockedReason);

  hr('G3. Filled once on the Master, one copy per work order');
  const v1 = wordLike(`${TAG} permit filled 1`);
  const up1 = await upload(SHIP, `/work-order-forms/${wofOf(M, P)}/upload`, { name: 'p.docx', buffer: v1 }, THIRD);
  const done1 = await call(SHIP, 'POST', `/work-order-forms/${wofOf(M, P)}/complete`, {}, THIRD);
  check('permit filled and completed on the Master', up1.status < 300 && done1.status === 200 && formCol(M, P, 'state') === 'completed', [up1.text.slice(0, 160), done1.text.slice(0, 160)]);
  check('both Inherited work orders have their own completed copy with the same content', formCol(W1, P, 'state') === 'completed' && formCol(W2, P, 'state') === 'completed'
    && formCol(W1, P, 'sha256') === sha(v1) && formCol(W2, P, 'sha256') === sha(v1), [formCol(W1, P, 'state'), formCol(W2, P, 'state')]);
  check('each copy is its own file, named after its own work order', formCol(W1, P, 'file_key') !== formCol(M, P, 'file_key') && formCol(W1, P, 'file_key') !== formCol(W2, P, 'file_key')
    && formCol(W1, P, 'file_name').includes(P) && formCol(W1, P, 'file_name') !== formCol(W2, P, 'file_name'), [formCol(W1, P, 'file_name'), formCol(W2, P, 'file_name')]);
  check('each copy has its own completed version and history', ['1', '1'].join() === [W1, W2].map((w) => shipSql(`SELECT count(*) FROM work_order_form_versions WHERE work_order_form_uuid='${wofOf(w, P)}'`)).join()
    && shipSql(`SELECT count(*) FROM work_order_form_events WHERE work_order_form_uuid='${wofOf(W1, P)}' AND event='completed'`) === '1');
  check('only the copy whose Job asks for it waits for office approval', formCol(W2, P, 'approval_status') === 'awaiting' && formCol(W1, P, 'approval_status') === 'none' && formCol(M, P, 'approval_status') === 'none',
    [formCol(M, P, 'approval_status'), formCol(W1, P, 'approval_status'), formCol(W2, P, 'approval_status')]);
  check('the copies hold the revision that was filled (the newest)', formCol(W2, P, 'source_revision_no') === newestJfr[1] && formCol(M, P, 'source_revision_no') === newestJfr[1], [formCol(W2, P, 'source_revision_no'), newestJfr[1]]);
  const g3 = (await formsOf(SHIP, M.wouuid, CE))?.gate;
  check('the Master stays locked while one copy waits for the office, and says so', g3?.workAllowed === false && (g3.workLockReason ?? '').includes(W2.no) && /approval is pending/i.test(g3.workLockReason ?? ''), g3);

  hr('G4. Master override for the batch · submit waits for every work order');
  const o1 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/forms-override`, { reason: 'Vessel sailing at 0600' }, CE);
  check('only the Master (captain) can override', o1.status === 403 && codeOf(o1) === 'FORM_OVERRIDE_MASTER_ONLY', o1.text.slice(0, 200));
  const o2 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/forms-override`, { reason: '' }, MASTER);
  check('a reason is mandatory', o2.status === 400, o2.text.slice(0, 200));
  const o3 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/forms-override`, { reason: 'Vessel sailing at 0600; work must start now' }, MASTER);
  check('one override is recorded on the waiting form of the batch', o3.status === 200 && o3.json?.results?.length === 1 && formCol(W2, P, 'override_at') !== '' && /sailing/.test(formCol(W2, P, 'override_reason')), o3.text.slice(0, 260));
  const g4 = (await formsOf(SHIP, M.wouuid, CE))?.gate;
  check('recording the work on the Master is now open', g4?.workAllowed === true, g4);
  check('submitting still waits for the checklist of the Inherited work order', g4?.submitAllowed === false && g4.submitBlockReasons.some((r: string) => r.includes(W1.no) && r.includes('Checklist')), g4?.submitBlockReasons);
  const now = () => new Date().toISOString();
  const masterBody = (extra: Record<string, unknown> = {}) => ({ startDateTime: now(), completionDateTime: now(), dateCompleted: now(), performedBy: 'Third Engineer', executionAssignedTo: 'Third Engineer',
    noOfPersons: '2', totalTimeHours: '3', manhours: '6', workCarriedOut: `${TAG} work carried out on the whole batch`, consumedSpareParts: [], ...extra });
  const s0 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/submit`, { master: masterBody() }, THIRD);
  check('the batch submit is refused and names the work order and the form', s0.status === 400 && codeOf(s0) === 'BATCH_SUBMIT_CHECK_FAILED' && s0.text.includes(W1.no) && /Checklist/.test(s0.text) && woStatus(M) !== 'Pending Approval', s0.text.slice(0, 300));

  hr('G5. Linking a form to other work orders');
  const l1 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/forms-link`, { key: gc.key, workOrderIds: [W2.id] }, CE);
  check('the checklist is linked to the other work order as an Optional copy', l1.status === 200 && formCol(W2, C, 'when_needed') === 'optional' && formCol(W2, C, 'state') === 'blank', l1.text.slice(0, 220));
  const c1 = wordLike(`${TAG} checklist filled 1`);
  await upload(SHIP, `/work-order-forms/${wofOf(M, C)}/upload`, { name: 'c.docx', buffer: c1 }, THIRD);
  const cd = await call(SHIP, 'POST', `/work-order-forms/${wofOf(M, C)}/complete`, {}, THIRD);
  check('checklist completed on the Master: both work orders got their copy; the Optional one needs no approval', cd.status === 200 && formCol(W1, C, 'sha256') === sha(c1) && formCol(W2, C, 'sha256') === sha(c1) && formCol(W2, C, 'approval_status') === 'none',
    [formCol(W1, C, 'state'), formCol(W2, C, 'state'), formCol(W2, C, 'approval_status')]);
  const u1 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/forms-unlink`, { key: gc.key, workOrderId: W1.id }, CE);
  check('a form the Job asks for cannot be unlinked', u1.status === 400 && codeOf(u1) === 'BATCH_FORM_REQUIRED' && formCol(W1, C, 'state') === 'completed', u1.text.slice(0, 200));
  const u2 = await call(SHIP, 'POST', `/work-order-batches/${M.id}/forms-unlink`, { key: gc.key, workOrderId: W2.id }, CE);
  check('the Optional copy can be unlinked again', u2.status === 200 && u2.json?.removed === true && wofOf(W2, C) === '', u2.text.slice(0, 200));
  const g5 = (await formsOf(SHIP, M.wouuid, CE))?.gate;
  check('every form of the batch is done: the batch can be submitted', g5?.workAllowed === true && g5?.submitAllowed === true, g5);

  hr("G6. The Master's form completed again");
  const v2 = wordLike(`${TAG} permit filled 2`);
  await call(SHIP, 'POST', `/work-order-forms/${wofOf(M, P)}/reopen`, {}, THIRD);
  await upload(SHIP, `/work-order-forms/${wofOf(M, P)}/upload`, { name: 'p.docx', buffer: v2 }, THIRD);
  const done2 = await call(SHIP, 'POST', `/work-order-forms/${wofOf(M, P)}/complete`, {}, THIRD);
  check('the copies that are not approved are updated', done2.status === 200 && formCol(W1, P, 'sha256') === sha(v2) && formCol(W2, P, 'sha256') === sha(v2) && formCol(W2, P, 'approval_status') === 'awaiting',
    [formCol(W1, P, 'sha256') === sha(v2), formCol(W2, P, 'sha256') === sha(v2), formCol(W2, P, 'approval_status')]);
  check('the updated copy that needs approval starts a new approval round', formCol(W2, P, 'approval_round') === '2' && formCol(W2, P, 'completed_version_no') === '2', [formCol(W2, P, 'approval_round'), formCol(W2, P, 'completed_version_no')]);

  hr('G7. Office rejects a copy: that work order leaves the batch');
  const w2Permit = wofOf(W2, P);
  const req1 = await waitFor(async () => { await syncShip(); return pendingReq(w2Permit); });
  check('office: the completed copy arrived and its approval request is running', !!req1, req1);
  const running = ((await call(SHORE, 'GET', '/form-approvals/running', undefined, USER_A)).json ?? []) as any[];
  const mineRow = running.find((r) => r.wofuuid === w2Permit);
  check('office dashboard list: the form approval carries its batch (Inherited, the Master number)', mineRow?.batchRole === 'inherited' && mineRow?.batchMasterNo === M.no && mineRow?.batchMasterId === M.id, mineRow);
  const ov = await batchForms(SHORE, USER_A);
  check('office: the reviewer sees the copies of the batch in one place, one waiting', ov?.awaitingApproval === 1 && copyOf(group(ov, P), W2)?.canDecide === true && copyOf(group(ov, P), W2)?.overridden === true && ov?.canChange === false, [ov?.awaitingApproval, copyOf(group(ov, P), W2)]);
  // 11-Dec-2026 (QA round 1): the office decides from the Review button of the Master's form row.
  const officeMaster = await formsOf(SHORE, M.wouuid, USER_A);
  check("office: the Master's permit row offers the waiting copy for review", byId(officeMaster, P)?.batch?.awaiting === 1 && byId(officeMaster, P)?.batch?.decidable?.length === 1 && byId(officeMaster, P)?.batch?.decidable?.[0]?.wofuuid === w2Permit && byId(officeMaster, P)?.batch?.decidable?.[0]?.workOrderNo === W2.no,
    byId(officeMaster, P)?.batch);
  const crewMaster = await formsOf(SHIP, M.wouuid, CE);
  check('vessel: the crew is not offered the office decision', (byId(crewMaster, P)?.batch?.decidable?.length ?? 0) === 0, byId(crewMaster, P)?.batch);
  const officeBytes = await bytes(SHORE, `/work-order-forms/${w2Permit}/download`, USER_A);
  check("office: the copy's file is the form filled on the Master, byte for byte", officeBytes.status === 200 && sha(officeBytes.buffer) === sha(v2));
  const rj0 = await call(SHORE, 'POST', `/work-order-batches/${M.wouuid}/forms-decide`, { decision: 'reject', remarks: '' }, USER_A);
  check('office: rejecting needs remarks', (rj0.json?.results ?? []).every((r: any) => r.ok === false) && (await shoreSql(`SELECT approval_status s FROM work_order_forms WHERE wofuuid=$1`, [w2Permit]))[0].s === 'awaiting', rj0.text.slice(0, 220));
  const rj = await call(SHORE, 'POST', `/work-order-batches/${M.wouuid}/forms-decide`, { decision: 'reject', remarks: `${TAG} gas readings missing` }, USER_A);
  check('office: the copy is rejected', rj.status === 200 && rj.json?.results?.[0]?.ok === true && (await shoreSql(`SELECT approval_status s FROM work_order_forms WHERE wofuuid=$1`, [w2Permit]))[0].s === 'rejected', rj.text.slice(0, 220));
  check('office: that work order has left the batch; the other stays', (await shoreSql(`SELECT count(*)::int n FROM work_order_links WHERE inherited_wo_id=$1 AND is_deleted=false`, [W2.wouuid]))[0].n === 0
    && (await shoreSql(`SELECT count(*)::int n FROM work_order_links WHERE inherited_wo_id=$1 AND is_deleted=false`, [W1.wouuid]))[0].n === 1);
  await syncShip();
  check('vessel: the rejection and the removal from the batch arrived', formCol(W2, P, 'approval_status') === 'rejected' && shipSql(`SELECT count(*) FROM work_order_links WHERE inherited_wo_id='${W2.wouuid}' AND is_deleted=false`) === '0', formCol(W2, P, 'approval_status'));
  const alone = await call(SHIP, 'POST', `/work-order-forms/${w2Permit}/reopen`, {}, THIRD);
  check('vessel: the work order is now worked on its own; its form can be reopened there', alone.status === 200 && formCol(W2, P, 'state') === 'draft', alone.text.slice(0, 200));

  hr('G8. Office approves the copies of a batch together; an approved copy stays');
  const back = await call(SHIP, 'POST', '/work-order-batches', { masterId: M.id, workOrderIds: [W2.id], source: 'wo_form' }, CE);
  check('the work order with a rejected form can be linked again; the form keeps its status', back.status === 200 && back.json?.batch?.members?.length === 2 && formCol(W2, P, 'approval_status') === 'rejected', back.text.slice(0, 200));
  const v3 = wordLike(`${TAG} permit filled 3`);
  await call(SHIP, 'POST', `/work-order-forms/${wofOf(M, P)}/reopen`, {}, THIRD);
  await upload(SHIP, `/work-order-forms/${wofOf(M, P)}/upload`, { name: 'p.docx', buffer: v3 }, THIRD);
  await call(SHIP, 'POST', `/work-order-forms/${wofOf(M, P)}/complete`, {}, THIRD);
  check('the corrected form on the Master is copied again and waits for the office', formCol(W2, P, 'sha256') === sha(v3) && formCol(W2, P, 'approval_status') === 'awaiting' && formCol(W1, P, 'sha256') === sha(v3), [formCol(W2, P, 'state'), formCol(W2, P, 'approval_status')]);
  const req2 = await waitFor(async () => { await syncShip(); return pendingReq(w2Permit); });
  check('office: a new approval request is running for the corrected copy', !!req2 && req2.requuid !== req1?.requuid, req2);
  const ap = await call(SHORE, 'POST', `/work-order-batches/${M.wouuid}/forms-decide`, { decision: 'approve' }, USER_A);
  check('office: all waiting copies of the batch approved in one action, result per work order', ap.status === 200 && ap.json?.results?.length === 1 && ap.json.results[0].ok === true && ap.json.results[0].workOrderNo === W2.no
    && (await shoreSql(`SELECT approval_status s FROM work_order_forms WHERE wofuuid=$1`, [w2Permit]))[0].s === 'approved', ap.text.slice(0, 260));
  const none = await call(SHORE, 'POST', `/work-order-batches/${M.wouuid}/forms-decide`, { decision: 'approve' }, USER_A);
  check('office: nothing left to approve', none.status === 400 && codeOf(none) === 'BATCH_NOTHING_TO_DECIDE', none.text.slice(0, 160));
  await syncShip();
  check('vessel: the approval arrived; the lock is open', formCol(W2, P, 'approval_status') === 'approved' && (await formsOf(SHIP, M.wouuid, CE))?.gate?.workAllowed === true, formCol(W2, P, 'approval_status'));
  const v4 = wordLike(`${TAG} permit filled 4`);
  await call(SHIP, 'POST', `/work-order-forms/${wofOf(M, P)}/reopen`, {}, THIRD);
  await upload(SHIP, `/work-order-forms/${wofOf(M, P)}/upload`, { name: 'p.docx', buffer: v4 }, THIRD);
  await call(SHIP, 'POST', `/work-order-forms/${wofOf(M, P)}/complete`, {}, THIRD);
  check('the Master form completed again: the approved copy is kept as approved, the other copy is updated', formCol(W2, P, 'sha256') === sha(v3) && formCol(W2, P, 'approval_status') === 'approved' && formCol(W1, P, 'sha256') === sha(v4),
    [formCol(W2, P, 'sha256') === sha(v3), formCol(W2, P, 'approval_status'), formCol(W1, P, 'sha256') === sha(v4)]);

  hr('G9. Yes / No / NA answers linked to work orders · submit');
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
  const doc = await upload(SHIP, `/work-orders/${M.id}/documents`, { name: `${TAG}-risk.pdf`, buffer: pdf, type: 'application/pdf' }, THIRD, { documentType: 'riskAssessment', vesselId: V });
  check('a risk assessment file uploaded on the Master', doc.status < 300, doc.text.slice(0, 200));
  const sub = await call(SHIP, 'POST', `/work-order-batches/${M.id}/submit`, { master: masterBody({ riskAssessmentStatus: 'Yes', safetyChecklistsStatus: 'NA', operationalFormsStatus: 'NA',
    batchB1Links: { riskAssessment: [W1.wouuid], safetyChecklists: [], operationalForms: [] } }) }, THIRD);
  check('the batch is submitted: three work orders in Pending Approval', sub.status === 200 && sub.json?.submitted?.length === 3 && [M, W1, W2].every((w) => woStatus(w) === 'Pending Approval'), sub.text.slice(0, 300));
  const b1 = (w: { wouuid: string }) => shipSql(`SELECT coalesce(risk_assessment_status,'') FROM work_orders WHERE wouuid='${w.wouuid}'`);
  const docs = (w: { wouuid: string }) => shipSql(`SELECT count(*) FROM work_order_documents WHERE work_order_id='${w.wouuid}' AND document_type='riskAssessment' AND coalesce(is_deleted,false)=false`);
  check('the linked work order has the same answer and its own copy of the file', b1(W1) === 'Yes' && docs(W1) === '1'
    && shipSql(`SELECT file_key FROM work_order_documents WHERE work_order_id='${W1.wouuid}' AND document_type='riskAssessment'`) !== shipSql(`SELECT file_key FROM work_order_documents WHERE work_order_id='${M.wouuid}' AND document_type='riskAssessment'`), [b1(W1), docs(W1), sub.json?.warnings]);
  check('the work order that is not linked shows NA and has no file', b1(W2) === 'NA' && docs(W2) === '0' && b1(M) === 'Yes', [b1(W2), docs(W2)]);
  const locked = await call(SHIP, 'POST', `/work-order-forms/${wofOf(M, P)}/reopen`, {}, THIRD);
  check('after the submit the forms of the batch are locked', locked.status === 409 && codeOf(locked) === 'WO_FORM_WORK_ORDER_SUBMITTED', locked.text.slice(0, 160));
  const conflicts = await shoreSql(`SELECT count(*)::int n FROM sync_conflicts WHERE row_uuid = ANY($1)`, [created]).catch(() => [{ n: -1 }]);
  check('no sync conflicts on the test work orders', conflicts[0].n <= 0, `conflicts=${conflicts[0].n}`);
})().catch((e) => { console.error(e); fails++; }).finally(async () => {
  await cleanup();
  await syncShip().catch(() => null);
  console.log(`${NL}${fails === 0 ? 'ALL PASS — ' : 'FAILURES — '}${passes} passed, ${fails} failed`);
  await pool.end();
  process.exit(fails ? 1 : 0);
});
