/**
 * Regression harness — approval of Work Order forms (Stage 5): "Office Approval Before Starting Work".
 * Needs the office + vessel pair built from this tree (office :5077 / pms_ae_test, vessel :5177 container AE_TEST_SHIP).
 *
 *   1  the level can be chosen on a Job only when WO Form Approval is set up and the Job has an Office Reviewer
 *   2  vessel: completing the form sends it for approval; the work stays locked; approval is done in the office
 *   3  Master override: Master only, reason mandatory; unlocks the work; the vessel approver cannot approve the
 *      work order until the office has approved the form
 *   4  office: the request starts by itself after the sync; rule All; one decision per role; reject needs remarks
 *   5  rejected: the vessel corrects and completes again; a second round; approved; the form is locked on the vessel
 *   6  revoke approval: only an Office Reviewer of the work order or Sail Admin, with a reason, not after submission;
 *      the vessel can correct again and the work is locked again
 *   7  reopening on the vessel withdraws the waiting request; Sail Admin can approve in place of the roles
 *   8  Operation Dashboard list
 * Refuses an office DB not ending in _test.   npx tsx scripts/test-work-order-form-approval.ts
 */
import { Pool } from 'pg';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { wordLike } from '../server/modules/form-library/__tests__/zipFixture';

const SHORE = process.env.AE_TEST_BASE || 'http://localhost:5077/technical/api';
const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const CONTAINER = process.env.AE_TEST_SHIP || 'pms-ship-or6';
const DB = process.env.AE_TEST_DB || 'pms_ae_test';
if (!DB.endsWith('_test')) { console.error(`refusing: database '${DB}' is not a *_test database`); process.exit(2); }
const pool = new Pool({ connectionString: `postgres://postgres:admin123@localhost:5432/${DB}` });
const shoreSql = async (q: string, p: any[] = []) => (await pool.query(q, p)).rows;
const shipSql = (q: string): string =>
  execFileSync('docker', ['exec', '-i', CONTAINER, 'su', 'postgres', '-c', 'psql -d pms_arch_ship -tA'], { encoding: 'utf8', input: q + '\n' }).trim();

const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86';
const TAG = `FAT${Date.now().toString(36).toUpperCase()}`;
const SCREEN = 'pms-wo-form-approval';
const SPECIAL = 'job:office-reviewers';
type Who = { id: string; name: string; role: string; type: string; rank: string };
const ADMIN: Who = { id: 'fat-admin', name: 'FAT Admin', role: 'Sail Admin', type: 'Office', rank: 'Technical Superintendent' };
const OTHER: Who = { id: 'fat-other', name: 'FAT Other Office User', role: 'PMS Admin', type: 'Office', rank: 'Purchaser' };
const CE: Who = { id: 'fat-ce', name: 'FAT Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
const THIRD: Who = { id: 'fat-3e', name: 'FAT Third Engineer', role: 'Vessel User', type: 'Ship', rank: 'Third Engineer' };
const MASTER: Who = { id: 'fat-master', name: 'FAT Master', role: 'Vessel Admin', type: 'Ship', rank: 'Master' };
const headersOf = (who: Who) => ({ 'x-user-id': who.id, 'x-user-name': encodeURIComponent(who.name), 'x-user-role': encodeURIComponent(who.role), 'x-user-type': who.type, 'x-rank': who.rank });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passes = 0; let fails = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : `  → ${JSON.stringify(detail)?.slice(0, 420)}`}`);
  ok ? passes++ : fails++;
};
const hr = (t: string) => console.log(`\n── ${t}`);
async function call(base: string, method: string, p: string, body: unknown, who: Who) {
  const r = await fetch(`${base}${p}`, { method, headers: { ...headersOf(who), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
async function upload(base: string, p: string, file: { name: string; buffer: Buffer }, who: Who, fields: Record<string, string> = {}) {
  const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('file', new Blob([file.buffer]), file.name);
  const r = await fetch(`${base}${p}`, { method: 'POST', headers: headersOf(who), body: fd });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const codeOf = (r: { json: any }) => r.json?.details?.code ?? r.json?.code ?? null;
const syncShip = async () => { for (let i = 0; i < 6; i++) { const r = await call(SHIP, 'POST', '/sync/trigger', { vesselId: V }, ADMIN);
  if (r.json?.success && !r.json.remainingPush && !r.json.remainingPull && !r.json.remainingFilePull) { await sleep(2500); return r.json; } await sleep(2000); } return null; };
async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, ms = 45000): Promise<T | undefined> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v as T; if (Date.now() > end) return undefined; await sleep(2000); }
}
const formOn = async (base: string, wo: string, who: Who) => (await call(base, 'GET', `/work-orders/${wo}/forms`, undefined, who)).json?.safety?.[0];
const pendingReq = async (wof: string) => (await shoreSql(`SELECT requuid FROM apprv_requests WHERE subject_ref=$1 AND screen_id=$2 AND status='pending'`, [wof, SCREEN]))[0];
const requestCount = async (wof: string) => (await shoreSql(`SELECT count(*)::int n FROM apprv_requests WHERE subject_ref=$1 AND screen_id=$2`, [wof, SCREEN]))[0].n;
/** Sync until the office row shows what the vessel has, then until the request exists (the office starts it after a sync). */
const syncUntilRequest = async (wof: string) => waitFor(async () => { await syncShip(); return pendingReq(wof); });

let job: any = null; let hidden: string[] = []; let jobBackup: any = null; let wof = ''; let WO = '';

async function cleanupApproval() {
  const subjects = wof ? [wof] : [];
  if (subjects.length) {
    await shoreSql(`DELETE FROM audit_log WHERE entity_type='approval_request' AND entity_id IN (SELECT requuid FROM apprv_requests WHERE subject_ref = ANY($1))`, [subjects]).catch(() => {});
    await shoreSql(`DELETE FROM approval_notifications WHERE subject_ref = ANY($1)`, [subjects]).catch(() => {});
    await shoreSql(`DELETE FROM apprv_request_slots WHERE requuid IN (SELECT requuid FROM apprv_requests WHERE subject_ref = ANY($1))`, [subjects]);
    await shoreSql(`DELETE FROM apprv_requests WHERE subject_ref = ANY($1)`, [subjects]);
  }
  await shoreSql(`DELETE FROM apprv_workflows WHERE label LIKE 'FAT%'`);
  await shoreSql(`DELETE FROM apprv_scope_settings WHERE module_id='technical' AND screen_id=$1`, [SCREEN]);
  await shoreSql(`DELETE FROM master_user_vessels WHERE user_uuid LIKE 'fat-%'`);
  await shoreSql(`DELETE FROM master_users WHERE id LIKE 'fat-%'`);
}

(async () => {
  hr('0. set-up');
  await cleanupApproval();
  const roles = await shoreSql(`SELECT ruid, assigned_role FROM admn_role_master r WHERE is_active=true AND is_deleted=false AND roletype <> 'Ship'
    AND assigned_role NOT IN ('Sail Admin','PMS Admin') ORDER BY assigned_role LIMIT 2`);
  check('two office roles found', roles.length === 2, roles);
  const [R1, R2] = roles;
  const USER_A: Who = { id: 'fat-a', name: 'FAT Role-1 User', role: R1.assigned_role, type: 'Office', rank: 'Technical Superintendent' };
  const USER_B: Who = { id: 'fat-b', name: 'FAT Role-2 User', role: R2.assigned_role, type: 'Office', rank: 'Technical Superintendent' };
  for (const u of [ADMIN, OTHER, USER_A, USER_B, CE, THIRD, MASTER]) {
    await shoreSql(`INSERT INTO master_users (id, full_name, role, user_type, is_deleted) VALUES ($1,$2,$3,$4,false)
      ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, full_name=EXCLUDED.full_name, is_deleted=false`, [u.id, u.name, u.role, u.type]);
  }
  for (const u of [USER_A, USER_B, OTHER]) {
    await shoreSql(`INSERT INTO master_user_vessels (user_uuid, vessel_id, is_active, map_status) VALUES ($1,$2,true,'unmapped')
      ON CONFLICT (user_uuid, vessel_id) DO UPDATE SET is_active=true`, [u.id, V]);
  }
  job = (await shoreSql(`SELECT j.juuid, j.job_no, j.office_reviewer_role_ruids roles, j.office_reviewer_rule rule FROM jobs j JOIN components c ON c.cuuid = j.component_id
    WHERE j.vessel_id=$1 AND coalesce(j.is_deleted,false)=false AND coalesce(j.is_active,true)=true AND coalesce(j.data_scope,'vessel')='vessel'
      AND j.maintenance_basis='Calendar' AND j.job_no IS NOT NULL AND (j.criticality IS NULL OR j.criticality <> 'Yes') AND (c.critical IS NOT TRUE)
      AND NOT EXISTS (SELECT 1 FROM job_form_requirements r WHERE r.job_id=j.juuid AND r.is_deleted=false)
    ORDER BY j.juuid DESC LIMIT 1`, [V]))[0];
  check('found a Calendar vessel Job without forms', !!job);
  if (!job) return;
  jobBackup = { roles: job.roles, rule: job.rule };
  try { shipSql(`DELETE FROM job_form_requirements WHERE job_id='${job.juuid}'`); } catch { /* fresh vessel */ }
  hidden = (await shoreSql(`SELECT wouuid FROM work_orders WHERE job_id=$1 AND coalesce(is_deleted,false)=false`, [job.juuid])).map((r: any) => r.wouuid);
  await shoreSql(`UPDATE work_orders SET is_deleted=true WHERE job_id=$1 AND coalesce(is_deleted,false)=false`, [job.juuid]);
  shipSql(`UPDATE work_orders SET is_deleted=true WHERE job_id='${job.juuid}' AND coalesce(is_deleted,false)=false`);
  const blank = wordLike(`${TAG} blank permit`);
  const lib = (await upload(SHORE, '/form-library/forms', { name: 'permit.docx', buffer: blank }, ADMIN, { formId: `${TAG}-P`, formName: `${TAG} Permit`, category: 'safety' })).json;
  const J = `/jobs/${job.juuid}/form-requirements`;

  hr('1. when the level can be chosen on a Job');
  await shoreSql(`UPDATE jobs SET office_reviewer_role_ruids=$2::jsonb, office_reviewer_rule='all' WHERE juuid=$1`, [job.juuid, JSON.stringify([R1.ruid, R2.ruid])]);
  const notSetUp = await call(SHORE, 'POST', J, { items: [{ formUuid: lib.fluuid, whenNeeded: 'office_approval' }] }, ADMIN);
  const l0 = await call(SHORE, 'GET', J, undefined, ADMIN);
  check('refused while WO Form Approval is not set up, with the reason', notSetUp.status === 400 && codeOf(notSetUp) === 'FORM_APPROVAL_NOT_SET_UP' && /WO Form Approval/.test(l0.json?.officeApprovalBlockedReason ?? ''), [notSetUp.json, l0.json?.officeApprovalBlockedReason]);
  const chain = {
    scope: { moduleId: 'technical', screenId: SCREEN, actionId: '' }, classification: 'Form Approval', mode: 'simple', label: `FAT ${TAG} chain`,
    nodes: [
      { key: 'step-1', type: 'approval-step', label: 'Form approval', ordinal: 0, quorum: { rule: 'all' }, slots: [{ roleId: SPECIAL, roleLabel: "Job's Office Reviewers" }] },
      { key: 'end', type: 'end', label: 'End', ordinal: 1 },
    ],
    edges: [{ from: 'step-1', to: 'end' }],
  };
  const saved = await call(SHORE, 'POST', '/approval-engine/workflows', chain, ADMIN);
  check("admin: WO Form Approval workflow saved (one step: Job's Office Reviewers)", saved.status === 201, saved.json ?? saved.text.slice(0, 300));
  const addOk = await call(SHORE, 'POST', J, { items: [{ formUuid: lib.fluuid, whenNeeded: 'office_approval' }] }, ADMIN);
  check('with the workflow set up and reviewers on the Job, the level is accepted', addOk.status === 201 && addOk.json?.officeApprovalBlockedReason === null, addOk.json ?? addOk.text.slice(0, 300));
  check('synced to the vessel', !!(await syncShip()));
  await call(SHIP, 'POST', `/jobs/${job.juuid}/generate-wo`, { reason: 'Planning' }, CE);
  WO = shipSql(`SELECT wouuid FROM work_orders WHERE job_id='${job.juuid}' AND coalesce(is_deleted,false)=false ORDER BY created_at DESC LIMIT 1`);
  let f = await formOn(SHIP, WO, CE);
  wof = f?.wofuuid ?? '';
  check('work order generated on the vessel with the form and its own reviewer roles (rule All)', !!wof && f.whenNeeded === 'office_approval'
    && /"rule":\s*"all"/.test(shipSql(`SELECT office_review_config::text FROM work_orders WHERE wouuid='${WO}'`)), f);
  if (!wof) return;
  const W = `/work-order-forms/${wof}`;

  hr('2. vessel: completing the form sends it for approval');
  const v1 = wordLike(`${TAG} permit filled 1`);
  await upload(SHIP, `${W}/upload`, { name: 'p.docx', buffer: v1 }, THIRD);
  const early = await call(SHIP, 'POST', `${W}/override`, { reason: 'too early' }, MASTER);
  check('the Master cannot override a form that is not completed yet', early.status === 409 && codeOf(early) === 'FORM_OVERRIDE_NOT_WAITING', early.json);
  const done1 = await call(SHIP, 'POST', `${W}/complete`, {}, THIRD);
  f = done1.json?.safety?.[0];
  check('completed: the form is awaiting office approval; the work stays locked', done1.status === 200 && f?.approvalStatus === 'awaiting' && /awaiting office approval/i.test(f.statusLine)
    && done1.json.gate.workAllowed === false, [f?.statusLine, done1.json?.gate]);
  check('the lock reason tells the crew to wait for office approval (not to complete a form)', /^Form approval is pending \(.+\)\. Please wait for office approval/.test(done1.json.gate.workLockReason ?? ''), done1.json?.gate?.workLockReason);
  check('the vessel shows that approval happens in the office', f?.approval?.mode === 'office' && /office/i.test(f.approval.note ?? '') && f.approval.canDecide === false, f?.approval);
  const shipApprove = await call(SHIP, 'POST', `${W}/approve`, {}, CE);
  check('nobody can approve on the vessel (403)', shipApprove.status === 403 && codeOf(shipApprove) === 'FORM_APPROVAL_OFFICE_ONLY', shipApprove.json);

  hr('3. Master override');
  const notMaster = await call(SHIP, 'POST', `${W}/override`, { reason: 'urgent work' }, CE);
  check('only the Master can override (Chief Engineer refused)', notMaster.status === 403 && codeOf(notMaster) === 'FORM_OVERRIDE_MASTER_ONLY', notMaster.json);
  const noReason = await call(SHIP, 'POST', `${W}/override`, { reason: '' }, MASTER);
  check('a reason is mandatory', noReason.status === 400);
  check('the Master sees the override offered; the Third Engineer does not', (await formOn(SHIP, WO, MASTER))?.approval?.canOverride === true && (await formOn(SHIP, WO, THIRD))?.approval?.canOverride === false);
  const ov = await call(SHIP, 'POST', `${W}/override`, { reason: 'Vessel sailing at 0600; work must start now' }, MASTER);
  f = ov.json?.safety?.[0];
  check('override recorded with name and reason; recording the work is unlocked', ov.status === 200 && f?.override?.byName === MASTER.name && /sailing/.test(f.override.reason)
    && ov.json.gate.workAllowed === true && ov.json.gate.overrideWarnings.length === 1, [f?.override, ov.json?.gate]);
  check('the form is still awaiting approval and shows the override in its history', f?.approvalStatus === 'awaiting' && f.history.some((h: any) => h.event === 'overridden' && h.actorName === MASTER.name));
  const twice = await call(SHIP, 'POST', `${W}/override`, { reason: 'again' }, MASTER);
  check('a second override is refused', twice.status === 409, twice.json);
  shipSql(`UPDATE work_orders SET status='Pending Approval' WHERE wouuid='${WO}'`);
  const hod = await call(SHIP, 'PATCH', `/work-orders/${WO}`, { approvalAction: 'approved', status: 'Completed' }, CE);
  shipSql(`UPDATE work_orders SET status='Due' WHERE wouuid='${WO}'`);
  check('the approver on the vessel cannot approve the work order while the office has not approved the form', hod.status === 400
    && (hod.json?.details?.code ?? hod.json?.code) === 'WO_FORMS_OFFICE_APPROVAL_PENDING' && /Master override/.test(hod.json?.error ?? ''), hod.json ?? hod.text.slice(0, 300));
  check('the work order was not approved', shipSql(`SELECT status FROM work_orders WHERE wouuid='${WO}'`) === 'Due');

  hr('4. office: the request starts by itself; rule All');
  const req1 = await syncUntilRequest(wof);
  check('after the sync the office started the approval request by itself', !!req1, req1);
  let o = await formOn(SHORE, WO, USER_A);
  check('the office sees the form completed, overridden, with two waiting roles (all)', o?.state === 'completed' && !!o?.override && o?.approval?.mode === 'workflow' && o.approval.rule === 'all'
    && o.approval.roles.length === 2 && o.approval.roles.every((r: any) => r.state === 'waiting'), o?.approval);
  const officeFile = await fetch(`${SHORE}${W}/download`, { headers: headersOf(USER_A) });
  check('the office has the completed version, byte for byte', officeFile.status === 200 && sha(Buffer.from(await officeFile.arrayBuffer())) === sha(v1));
  check('a holder of a waiting role can decide; another office user cannot', o.approval.canDecide === true && (await formOn(SHORE, WO, OTHER))?.approval?.canDecide === false);
  const run = await call(SHORE, 'GET', '/form-approvals/running', undefined, USER_A);
  const mine = (run.json ?? []).find((x: any) => x.wofuuid === wof);
  check('Operation Dashboard list: the form approval, marked Overridden, actionable by the role holder', !!mine && mine.canAct === true && mine.overridden === true && !!mine.waitingSince, mine);
  const stranger = await call(SHORE, 'POST', `${W}/approve`, {}, OTHER);
  check('an office user without a reviewer role is refused', stranger.status === 403, stranger.json);
  const a1 = await call(SHORE, 'POST', `${W}/approve`, {}, USER_A);
  check('role 1 approves: recorded, still waiting for the other role', a1.status === 200 && a1.json?.complete === false && a1.json.forms.safety[0].approvalStatus === 'awaiting'
    && a1.json.forms.safety[0].approval.roles.filter((r: any) => r.state === 'approved').length === 1, a1.json?.forms?.safety?.[0]?.approval);
  const a1again = await call(SHORE, 'POST', `${W}/approve`, {}, USER_A);
  check('the same person cannot approve twice', a1again.status === 403 || a1again.status === 409, a1again.status);
  const rejNoRemarks = await call(SHORE, 'POST', `${W}/reject`, { remarks: ' ' }, USER_B);
  check('reject without remarks is refused', rejNoRemarks.status === 400 && codeOf(rejNoRemarks) === 'REMARKS_REQUIRED', rejNoRemarks.json);
  const rej = await call(SHORE, 'POST', `${W}/reject`, { remarks: 'Gas test reading is missing' }, USER_B);
  o = rej.json?.forms?.safety?.[0];
  check('role 2 rejects with remarks: with All, one rejection rejects the form', rej.status === 200 && rej.json.complete === true && o?.approvalStatus === 'rejected', o);
  check('sync to the vessel', !!(await syncShip()));
  f = await formOn(SHIP, WO, CE);
  const list = (await call(SHIP, 'GET', `/work-orders/${WO}/forms`, undefined, CE)).json;
  check('the vessel shows Rejected with the warning about the override; recorded work stays allowed', f?.approvalStatus === 'rejected' && /Rejected/.test(f.statusLine)
    && list.gate.overrideWarnings.some((w: string) => /rejected by the office after the Master override/.test(w)) && list.gate.workAllowed === true, [f?.statusLine, list?.gate]);
  check('the history on the vessel has the reviewer decisions with remarks', f.history.some((h: any) => h.event === 'rejected' && /Gas test/.test(h.remarks ?? '')), f?.history);

  hr('5. second round: corrected, approved, locked');
  const re = await call(SHIP, 'POST', `${W}/reopen`, {}, THIRD);
  check('the vessel reopens the rejected form', re.status === 200 && re.json.safety[0].state === 'draft', re.json?.safety?.[0]);
  const v2 = wordLike(`${TAG} permit corrected 2`);
  await upload(SHIP, `${W}/upload`, { name: 'p.docx', buffer: v2 }, THIRD);
  const done2 = await call(SHIP, 'POST', `${W}/complete`, {}, THIRD);
  check('completed again: awaiting, round 2', done2.status === 200 && done2.json.safety[0].approvalStatus === 'awaiting'
    && shipSql(`SELECT approval_round||':'||approval_version_no FROM work_order_forms WHERE wofuuid='${wof}'`) === '2:2');
  const req2 = await syncUntilRequest(wof);
  check('a new request started for the second round, every role waiting again', !!req2 && req2.requuid !== (req1 as any)?.requuid
    && (await formOn(SHORE, WO, USER_A)).approval.roles.every((r: any) => r.state === 'waiting'));
  const b1 = await call(SHORE, 'POST', `${W}/approve`, {}, USER_A);
  const b2 = await call(SHORE, 'POST', `${W}/approve`, { remarks: 'Checked' }, USER_B);
  check('both roles approve: the form is approved', b1.status === 200 && b2.status === 200 && b2.json.complete === true && b2.json.forms.safety[0].approvalStatus === 'approved', b2.json?.forms?.safety?.[0]?.statusLine);
  check('sync to the vessel', !!(await syncShip()));
  const listA = (await call(SHIP, 'GET', `/work-orders/${WO}/forms`, undefined, CE)).json;
  f = listA.safety[0];
  check('the vessel shows "Approved - form is locked"; no warning left', f.approvalStatus === 'approved' && f.statusLine === 'Approved - form is locked' && listA.gate.overrideWarnings.length === 0 && listA.gate.submitAllowed === true, [f.statusLine, listA.gate]);
  const lockedUp = await upload(SHIP, `${W}/upload`, { name: 'p.docx', buffer: wordLike('late') }, THIRD);
  const lockedRe = await call(SHIP, 'POST', `${W}/reopen`, {}, CE);
  check('an approved form cannot be changed or reopened on the vessel', lockedUp.status === 409 && lockedRe.status === 409 && codeOf(lockedRe) === 'WO_FORM_APPROVED', [lockedUp.status, lockedRe.status]);

  hr('6. revoke approval');
  const rvShip = await call(SHIP, 'POST', `${W}/revoke`, { reason: 'mistake found' }, CE);
  check('revoke is not possible on the vessel', rvShip.status === 403, rvShip.json);
  const rvOther = await call(SHORE, 'POST', `${W}/revoke`, { reason: 'mistake found' }, OTHER);
  check('an office user without a reviewer role of this work order cannot revoke', rvOther.status === 403 && codeOf(rvOther) === 'FORM_REVOKE_NOT_ALLOWED', rvOther.json);
  const rvNoReason = await call(SHORE, 'POST', `${W}/revoke`, { reason: '' }, USER_A);
  check('a reason is mandatory', rvNoReason.status === 400);
  await shoreSql(`UPDATE work_orders SET status='Pending Approval' WHERE wouuid=$1`, [WO]);
  const rvSubmitted = await call(SHORE, 'POST', `${W}/revoke`, { reason: 'mistake found' }, USER_A);
  await shoreSql(`UPDATE work_orders SET status='Due' WHERE wouuid=$1`, [WO]);
  check('not after the work order is submitted: the office is told to send it back for correction', rvSubmitted.status === 409 && codeOf(rvSubmitted) === 'FORM_REVOKE_AFTER_SUBMISSION' && /back for correction/.test(rvSubmitted.json?.error ?? ''), rvSubmitted.json);
  check('the office offers Revoke to a reviewer of the work order and to Sail Admin, not to others',
    (await formOn(SHORE, WO, USER_A)).approval.canRevoke === true && (await formOn(SHORE, WO, ADMIN)).approval.canRevoke === true && (await formOn(SHORE, WO, OTHER)).approval.canRevoke === false);
  const rv = await call(SHORE, 'POST', `${W}/revoke`, { reason: 'Wrong tank number on the permit' }, USER_A);
  o = rv.json?.safety?.[0];
  check('revoked with a reason: the form is a draft again, marked revoked', rv.status === 200 && o?.approvalStatus === 'revoked' && o?.state === 'draft' && o.history.some((h: any) => h.event === 'revoked' && /tank number/.test(h.remarks ?? '')), o);
  check('sync to the vessel', !!(await syncShip()));
  const listR = (await call(SHIP, 'GET', `/work-orders/${WO}/forms`, undefined, CE)).json;
  f = listR.safety[0];
  check('on the vessel the form can be corrected again and recording the work is locked again', f.state === 'draft' && /revoked/i.test(f.statusLine) && f.can.upload === true && listR.gate.workAllowed === false, [f.statusLine, listR.gate]);
  check('work recorded before the revoke is kept', shipSql(`SELECT count(*) FROM work_orders WHERE wouuid='${WO}'`) === '1');

  hr('7. reopen withdraws; Sail Admin approves in place of the roles');
  const v3 = wordLike(`${TAG} permit corrected 3`);
  await upload(SHIP, `${W}/upload`, { name: 'p.docx', buffer: v3 }, THIRD);
  await call(SHIP, 'POST', `${W}/complete`, {}, THIRD);
  const req3 = await syncUntilRequest(wof);
  check('third round requested', !!req3);
  await call(SHIP, 'POST', `${W}/reopen`, {}, THIRD);
  const closed = await waitFor(async () => { await syncShip(); return !(await pendingReq(wof)); });
  check('reopening on the vessel closes the waiting request in the office', closed === true && (await formOn(SHORE, WO, USER_A)).approvalStatus === 'none', await pendingReq(wof));
  await upload(SHIP, `${W}/upload`, { name: 'p.docx', buffer: v3 }, THIRD);
  await call(SHIP, 'POST', `${W}/complete`, {}, THIRD);
  const req4 = await syncUntilRequest(wof);
  const adm = await call(SHORE, 'POST', `${W}/approve`, { remarks: 'Reviewers on leave' }, ADMIN);
  const shownAsAdmin = await waitFor(async () => (await formOn(SHORE, WO, ADMIN)).history.some((h: any) => /Sail Admin/.test(h.actorPosition ?? '')), 15000);
  check('Sail Admin approves in place of the roles; shown as that in the history', !!req4 && adm.status === 200 && adm.json.complete === true
    && adm.json.forms.safety[0].approvalStatus === 'approved' && shownAsAdmin === true, adm.json?.forms?.safety?.[0]?.history?.slice(-3));
  check('sync; the vessel has the approved form with the last content', !!(await syncShip()) && (await formOn(SHIP, WO, CE)).approvalStatus === 'approved'
    && sha(Buffer.from(await (await fetch(`${SHIP}${W}/download`, { headers: headersOf(CE) })).arrayBuffer())) === sha(v3));
  check('requests of this form: four rounds, none pending', (await requestCount(wof)) === 4 && !(await pendingReq(wof)), await requestCount(wof));
  check('no sync conflicts on the form tables', shipSql(`SELECT count(*) FROM sync_conflicts WHERE table_name LIKE 'work_order_form%'`) === '0');
})()
  .catch((e) => { console.error('ERROR', e); fails++; })
  .finally(async () => {
    try {
      if (job) {
        await cleanupApproval();
        const mine = (await shoreSql(`SELECT wouuid FROM work_orders WHERE job_id=$1 AND coalesce(is_deleted,false)=false`, [job.juuid])).map((r: any) => r.wouuid);
        try { shipSql(`UPDATE work_orders SET is_deleted=true WHERE job_id='${job.juuid}' AND coalesce(is_deleted,false)=false; ` +
          (hidden.length ? `UPDATE work_orders SET is_deleted=false WHERE wouuid IN (${hidden.map((h) => `'${h}'`).join(',')});` : '') +
          `DELETE FROM job_form_requirements WHERE job_id='${job.juuid}';`); } catch (e) { console.error('vessel restore failed', e); }
        if (mine.length) await shoreSql(`UPDATE work_orders SET is_deleted=true WHERE wouuid = ANY($1::text[])`, [mine]);
        if (hidden.length) await shoreSql(`UPDATE work_orders SET is_deleted=false WHERE wouuid = ANY($1::text[])`, [hidden]);
        if (jobBackup) await shoreSql(`UPDATE jobs SET office_reviewer_role_ruids=$2::jsonb, office_reviewer_rule=$3 WHERE juuid=$1`, [job.juuid, JSON.stringify(jobBackup.roles ?? []), jobBackup.rule ?? 'any']);
        const forms = (await shoreSql(`SELECT fluuid FROM pms_form_library WHERE form_id ILIKE $1`, [`${TAG}%`])).map((x: any) => x.fluuid);
        if (forms.length) {
          await shoreSql(`DELETE FROM sync_file_queue WHERE table_name='job_form_requirements' AND row_uuid IN (SELECT jfruuid FROM job_form_requirements WHERE form_uuid = ANY($1::text[]))`, [forms]);
          await shoreSql(`DELETE FROM job_form_requirements WHERE form_uuid = ANY($1::text[])`, [forms]);
          await shoreSql(`UPDATE pms_form_library SET is_deleted=true WHERE fluuid = ANY($1::text[])`, [forms]);
        }
        console.log('\n   restored');
      }
    } catch (e) { console.error('CLEANUP FAILED', e); fails++; }
    console.log(`\n${fails === 0 ? 'ALL PASS — ' : ''}${passes} passed, ${fails} failed`);
    await pool.end();
    process.exit(fails ? 1 : 0);
  });
