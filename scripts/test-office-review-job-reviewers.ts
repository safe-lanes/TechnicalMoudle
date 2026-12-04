/**
 * Regression harness — "Job's Office Reviewers" (18-Nov-2026).
 * WO Office Review through the approval engine, with the approvers and the Any one (OR) / All
 * (AND) rule taken from the work order's Job:
 *   1. the special approver is offered only for WO Office Review
 *   2. OR  : one box per Job role; one approval completes the WO (reviewer approve logic ran)
 *   3. AND : every role must approve (different people); then the WO completes
 *   4. AND reject → WO Reopened
 *   5. the request keeps the roles it started with when the Job changes afterwards
 *   6. a Job with no Office Reviewer roles → submit refused (400), nothing created
 *
 * Runs against a THROWAWAY shore (default :5077) on a THROWAWAY database (default pms_ae_test);
 * refuses any database whose name does not end in _test. Cleans up what it creates and restores
 * the Job it borrows.
 *   npx tsx scripts/test-office-review-job-reviewers.ts
 */
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

const BASE = process.env.AE_TEST_BASE || 'http://localhost:5077/technical/api';
const DB = process.env.AE_TEST_DB || 'pms_ae_test';
if (!DB.endsWith('_test')) { console.error(`refusing: database '${DB}' is not a *_test database`); process.exit(2); }
const pool = new Pool({ connectionString: `postgres://postgres:admin123@localhost:5432/${DB}` });
const sql = async (q: string, p: any[] = []) => (await pool.query(q, p)).rows;

const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86'; // WK Frontier Pilot
const TAG = 'JOR';
const SCREEN = 'pms-wo-office-review';
const SPECIAL = 'job:office-reviewers';
const AE = '/approval-engine';
const scope = { moduleId: 'technical', screenId: SCREEN, actionId: '' };
const ADMIN = { id: 'jor-admin', name: 'JOR Admin', role: 'Sail Admin', type: 'Office', rank: 'Technical Superintendent' };

async function call(method: string, path: string, body: any, who: any) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json',
    'x-user-id': who.id, 'x-user-name': encodeURIComponent(who.name), 'x-user-role': encodeURIComponent(who.role), 'x-user-type': who.type, 'x-rank': who.rank };
  const r = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  console.log(`   → ${method} ${path} as ${who.id} ← ${r.status} ${text.slice(0, 140).replace(/\s+/g, ' ')}`);
  return { status: r.status, json, text };
}
let fails = 0; let passes = 0;
const check = (label: string, ok: boolean) => { console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${label}`); ok ? passes++ : fails++; };
const hr = (t: string) => console.log(`\n── ${t}`);

const created = { woUuids: [] as string[] };
let jobBackup: { juuid: string; roles: any; rule: string } | null = null;

async function cleanup() {
  const u = created.woUuids;
  if (u.length) {
    await sql(`DELETE FROM audit_log WHERE entity_type='approval_request' AND entity_id IN (SELECT requuid FROM apprv_requests WHERE subject_ref = ANY($1))`, [u]).catch(() => {});
    await sql(`DELETE FROM approval_notifications WHERE subject_ref = ANY($1)`, [u]).catch(() => {});
    await sql(`DELETE FROM apprv_request_slots WHERE requuid IN (SELECT requuid FROM apprv_requests WHERE subject_ref = ANY($1))`, [u]);
    await sql(`DELETE FROM apprv_requests WHERE subject_ref = ANY($1)`, [u]);
    await sql(`DELETE FROM sync_field_log WHERE row_uuid = ANY($1)`, [u]);
    for (const t of ['maintenance_history', 'wo_approval_events', 'skipped_cycles']) {
      const has = await sql(`SELECT column_name FROM information_schema.columns WHERE table_name=$1 AND column_name IN ('work_order_id','wo_uuid','wouuid')`, [t]);
      for (const c of has) await sql(`DELETE FROM ${t} WHERE ${c.column_name} = ANY($1)`, [u]).catch(() => {});
    }
    await sql(`DELETE FROM audit_log WHERE entity_id = ANY($1)`, [u]).catch(() => {});
    await sql(`DELETE FROM approval_history WHERE subject_ref = ANY($1)`, [u]).catch(() => {});
    await sql(`DELETE FROM work_orders WHERE wouuid = ANY($1)`, [u]);
  }
  await sql(`DELETE FROM apprv_workflows WHERE label = $1`, [`${TAG} chain`]);
  await sql(`DELETE FROM apprv_scope_settings WHERE module_id='technical' AND screen_id=$1`, [SCREEN]);
  await sql(`DELETE FROM master_user_vessels WHERE user_uuid LIKE 'jor-%'`);
  await sql(`DELETE FROM master_users WHERE id LIKE 'jor-%'`);
  if (jobBackup) await sql(`UPDATE jobs SET office_reviewer_role_ruids=$2, office_reviewer_rule=$3 WHERE juuid=$1`, [jobBackup.juuid, JSON.stringify(jobBackup.roles ?? []), jobBackup.rule]);
}

(async () => {
  hr('0. set-up (throwaway DB)');
  const roles = await sql(`SELECT ruid, assigned_role FROM admn_role_master WHERE is_active=true AND is_deleted=false AND roletype <> 'Ship' ORDER BY assigned_role LIMIT 2`);
  check('two office roles found', roles.length === 2);
  const [R1, R2] = roles;
  const USER_A = { id: 'jor-a', name: 'JOR Role-1 User', role: R1.assigned_role, type: 'Office', rank: 'Technical Superintendent' };
  const USER_A2 = { id: 'jor-a2', name: 'JOR Role-1 User 2', role: R1.assigned_role, type: 'Office', rank: 'Technical Superintendent' };
  const USER_B = { id: 'jor-b', name: 'JOR Role-2 User', role: R2.assigned_role, type: 'Office', rank: 'Technical Superintendent' };
  const PMS_ADMIN = { id: 'jor-pmsadmin', name: 'JOR PMS Admin', role: 'PMS Admin', type: 'Office', rank: 'Technical Superintendent' };
  const STRANGER = { id: 'jor-x', name: 'JOR Stranger', role: 'Vessel User', type: 'Ship', rank: 'Third Engineer' };
  for (const u of [ADMIN, PMS_ADMIN, USER_A, USER_A2, USER_B, STRANGER]) {
    await sql(`INSERT INTO master_users (id, full_name, role, user_type, is_deleted) VALUES ($1,$2,$3,$4,false)
      ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, full_name=EXCLUDED.full_name, is_deleted=false`, [u.id, u.name, u.role, u.type]);
  }
  for (const u of [USER_A, USER_A2, USER_B]) {
    await sql(`INSERT INTO master_user_vessels (user_uuid, vessel_id, is_active, map_status) VALUES ($1,$2,true,'unmapped')
      ON CONFLICT (user_uuid, vessel_id) DO UPDATE SET is_active=true`, [u.id, V]);
  }
  const src = (await sql(`SELECT w.wouuid, w.job_id FROM work_orders w JOIN jobs j ON j.juuid = w.job_id
    WHERE w.vessel_id=$1 AND coalesce(w.is_deleted,false)=false ORDER BY w.wouuid LIMIT 1`, [V]))[0];
  check('found a work order with a Job on the pilot vessel', !!src);
  const job = (await sql(`SELECT juuid, office_reviewer_role_ruids roles, office_reviewer_rule rule FROM jobs WHERE juuid=$1`, [src.job_id]))[0];
  jobBackup = { juuid: job.juuid, roles: job.roles, rule: job.rule };
  const setJob = (roleIds: string[], rule: 'any' | 'all') =>
    sql(`UPDATE jobs SET office_reviewer_role_ruids=$2, office_reviewer_rule=$3 WHERE juuid=$1`, [job.juuid, JSON.stringify(roleIds), rule]);
  // A fixture WO "generated now": it takes its own copy of the Job's roles + rule as they are at
  // this moment (what storage.createWorkOrder does). copy=false = a WO generated before migration 197.
  const newWo = async (copy = true) => {
    const wouuid = randomUUID();
    const id = `${TAG}-${wouuid.slice(0, 8)}`;
    const j = (await sql(`SELECT office_reviewer_role_ruids roles, office_reviewer_rule rule FROM jobs WHERE juuid=$1`, [job.juuid]))[0];
    const cfg = copy && Array.isArray(j.roles) && j.roles.length ? { roles: [...j.roles].sort(), rule: j.rule === 'all' ? 'all' : 'any' } : null;
    await sql(`INSERT INTO work_orders SELECT (jsonb_populate_record(NULL::work_orders,
        to_jsonb(w) || jsonb_build_object('id', $2::text, 'wouuid', $3::text, 'work_order_no', $2::text, 'status', 'Pending Office Review', 'date_completed', to_char(now(), 'YYYY-MM-DD'),
          'superintendent_acknowledged', true, 'approval_tier', null, 'office_review_config', $4::jsonb))).* FROM work_orders w WHERE w.wouuid = $1`, [src.wouuid, id, wouuid, JSON.stringify(cfg)]);
    created.woUuids.push(wouuid);
    return wouuid;
  };
  const submit = (wouuid: string) => call('POST', `${AE}/requests`, { scope, subjectRef: wouuid, subject: { kind: 'wo', workOrderId: wouuid }, vesselId: V }, ADMIN);
  const slots = async (requuid: string) => sql(`SELECT role_id, status FROM apprv_request_slots WHERE requuid=$1 ORDER BY slot_ordinal`, [requuid]);
  const woStatus = async (wouuid: string) => (await sql(`SELECT status FROM work_orders WHERE wouuid=$1`, [wouuid]))[0]?.status;
  const decide = (requuid: string, who: any, decision: 'approve' | 'reject', remarks?: string) =>
    call('POST', `${AE}/requests/${requuid}/decide`, { decision, remarks }, who);

  hr('1. the special approver is offered only for WO Office Review');
  const rolesHere = await call('GET', `${AE}/roles?moduleId=technical&screenId=${SCREEN}&actionId=`, undefined, ADMIN);
  check("WO Office Review offers \"Job's Office Reviewers\"", Array.isArray(rolesHere.json) && rolesHere.json.some((r: any) => r.roleId === SPECIAL));
  const rolesCr = await call('GET', `${AE}/roles?moduleId=technical&screenId=pms-spares-cr&actionId=`, undefined, ADMIN);
  check('a change-request chain does not offer it', Array.isArray(rolesCr.json) && !rolesCr.json.some((r: any) => r.roleId === SPECIAL));
  const chain = {
    scope, classification: 'Office Review', mode: 'simple', label: `${TAG} chain`,
    nodes: [
      { key: 'step-1', type: 'approval-step', label: 'Office review', ordinal: 0, quorum: { rule: 'all' }, slots: [{ roleId: SPECIAL, roleLabel: "Job's Office Reviewers" }] },
      { key: 'end', type: 'end', label: 'End', ordinal: 1 },
    ],
    edges: [{ from: 'step-1', to: 'end' }],
  };
  check('admin saves the chain (one step: Job\'s Office Reviewers)', (await call('POST', `${AE}/workflows`, chain, ADMIN)).status === 201);

  hr('2. OR: one box per Job role, one approval completes the WO');
  await setJob([R1.ruid, R2.ruid], 'any');
  const wo1 = await newWo();
  const s1 = await submit(wo1);
  check('submit → STARTED', s1.json?.outcome === 'STARTED');
  const sl1 = await slots(s1.json.requuid);
  check('two boxes, the Job roles', sl1.length === 2 && sl1.map((r: any) => r.role_id).sort().join() === [R1.ruid, R2.ruid].sort().join());
  check('a stranger is refused (403)', (await decide(s1.json.requuid, STRANGER, 'approve')).status === 403);
  const d1 = await decide(s1.json.requuid, USER_B, 'approve', `${TAG} OR ok`);
  check('one approval (role 2) → request approved', d1.json?.requestStatus === 'approved');
  check('WO completed by the reviewer-approve logic', (await woStatus(wo1)) === 'Completed');

  hr('3. AND: each Job role must approve (different people)');
  await setJob([R1.ruid, R2.ruid], 'all');
  const wo2 = await newWo();
  const s2 = await submit(wo2);
  const a1 = await decide(s2.json.requuid, USER_A, 'approve');
  check('role 1 approves → still pending', a1.json?.requestStatus === 'pending' && a1.json?.nodeSatisfied === false);
  check('WO still Pending Office Review', (await woStatus(wo2)) === 'Pending Office Review');
  check('the same person cannot fill the second box (403)', (await decide(s2.json.requuid, USER_A, 'approve')).status === 403);
  check('another holder of role 1 cannot fill role 2\'s box (403)', (await decide(s2.json.requuid, USER_A2, 'approve')).status === 403);
  const a2 = await decide(s2.json.requuid, USER_B, 'approve');
  check('role 2 approves → approved', a2.json?.requestStatus === 'approved');
  check('WO completed', (await woStatus(wo2)) === 'Completed');

  hr('4. AND reject → WO reopened');
  const wo3 = await newWo();
  const s3 = await submit(wo3);
  const r3 = await decide(s3.json.requuid, USER_B, 'reject', `${TAG} please redo`);
  check('reject → returned', r3.json?.requestStatus === 'returned');
  check('WO Reopened', (await woStatus(wo3)) === 'Reopened');

  hr('5. the WO keeps the roles it got when it was generated');
  await setJob([R1.ruid, R2.ruid], 'all');
  const wo4 = await newWo();
  await setJob([R1.ruid], 'any'); // Job edited AFTER the WO was generated, BEFORE the review starts
  const s4 = await submit(wo4);
  const sl4 = await slots(s4.json.requuid);
  check("two boxes (the WO's copy), not the Job's one role", sl4.length === 2);
  const b4 = await decide(s4.json.requuid, USER_A, 'approve');
  check("still AND (the WO's copy): one approval leaves it pending", b4.json?.requestStatus === 'pending');
  await setJob([R2.ruid], 'any'); // Job edited again while the review runs
  check('still two boxes while the review runs', (await slots(s4.json.requuid)).length === 2);
  const wo4b = await newWo(); // the NEXT WO takes the Job's current configuration
  const s4b = await submit(wo4b);
  const sl4b = await slots(s4b.json.requuid);
  check("the next WO gets the Job's current roles (one box, role 2)", sl4b.length === 1 && sl4b[0].role_id === R2.ruid);

  hr('5b. a WO generated before this change (no copy) has no office review configuration');
  await setJob([R1.ruid, R2.ruid], 'all'); // the Job HAS roles now
  const wo4c = await newWo(false);
  const s4c = await submit(wo4c);
  check('submit → 400 EMPTY_SLOT_EXPANSION although the Job has roles', s4c.status === 400 && s4c.json?.code === 'EMPTY_SLOT_EXPANSION');

  hr('5c. a WO created through the system takes its copy from the Job; the caller cannot choose it');
  await setJob([R1.ruid, R2.ruid], 'all');
  const tmpl = (await sql(`SELECT component, component_code, job_title, assigned_to, vessel_id, job_id FROM work_orders WHERE wouuid=$1`, [src.wouuid]))[0];
  const forged = { roles: ['forged-role'], rule: 'any' };
  const cr = await call('POST', '/work-orders', { component: tmpl.component, componentCode: tmpl.component_code, jobTitle: tmpl.job_title, assignedTo: tmpl.assigned_to,
    vesselId: tmpl.vessel_id, jobId: tmpl.job_id, workOrderType: 'Unplanned', status: 'Active', officeReviewConfig: forged }, ADMIN);
  const crUuid = cr.json?.wouuid ?? cr.json?.workOrder?.wouuid ?? cr.json?.data?.wouuid;
  check('work order created (2xx)', cr.status >= 200 && cr.status < 300 && !!crUuid);
  if (crUuid) {
    created.woUuids.push(crUuid);
    const cfgOf = async () => (await sql(`SELECT office_review_config c FROM work_orders WHERE wouuid=$1`, [crUuid]))[0]?.c;
    const c1 = await cfgOf();
    check("copy = the Job's roles + rule (All), not the value sent", !!c1 && c1.rule === 'all' && [...c1.roles].sort().join() === [R1.ruid, R2.ruid].sort().join());
    await call('PATCH', `/work-orders/${crUuid}`, { officeReviewConfig: forged, vesselId: tmpl.vessel_id }, ADMIN);
    const c2 = await cfgOf();
    check('an update cannot change the copy', JSON.stringify(c2) === JSON.stringify(c1));
  }

  hr('5d. Sail Admin completes the review in place of the assigned roles (Jeevan C1)');
  await setJob([R1.ruid, R2.ruid], 'all');
  const wo4d = await newWo();
  const s4d = await submit(wo4d);
  await decide(s4d.json.requuid, USER_A, 'approve');
  check('PMS Admin (not Sail Admin) is refused (403)', (await decide(s4d.json.requuid, PMS_ADMIN, 'approve')).status === 403);
  const d4d = await decide(s4d.json.requuid, ADMIN, 'approve', `${TAG} role 2 not available`);
  check('Sail Admin approves → request approved although role 2 never acted', d4d.json?.requestStatus === 'approved');
  check('WO completed', (await woStatus(wo4d)) === 'Completed');
  const sl4d = await sql(`SELECT role_id, status, decided_by, remarks FROM apprv_request_slots WHERE requuid=$1 ORDER BY slot_ordinal`, [s4d.json.requuid]);
  check('recorded as an admin override by the Sail Admin', sl4d.some((r: any) => r.decided_by === ADMIN.id && /^\[ADMIN OVERRIDE/.test(r.remarks ?? '')));
  check("role 1's own approval is kept", sl4d.some((r: any) => r.decided_by === USER_A.id && r.status === 'approved'));
  const wo4e = await newWo();
  const s4e = await submit(wo4e);
  const d4e = await decide(s4e.json.requuid, ADMIN, 'reject', `${TAG} admin sends back`);
  check('Sail Admin can also send it back → WO Reopened', d4e.json?.requestStatus === 'returned' && (await woStatus(wo4e)) === 'Reopened');

  hr('6. a Job with no Office Reviewer roles → refused');
  await setJob([], 'any');
  const wo5 = await newWo();
  const s5 = await submit(wo5);
  check('submit → 400 EMPTY_SLOT_EXPANSION', s5.status === 400 && s5.json?.code === 'EMPTY_SLOT_EXPANSION');
  check('no engine request created', (await sql(`SELECT count(*) c FROM apprv_requests WHERE subject_ref=$1`, [wo5]))[0].c === '0');

  hr('6b. a payload naming a different WO is refused (no approver substitution)');
  await setJob([R1.ruid, R2.ruid], 'any');
  const wo6 = await newWo();
  const s6 = await call('POST', `${AE}/requests`, { scope, subjectRef: wo6, subject: { kind: 'wo', workOrderId: wo1 }, vesselId: V }, ADMIN);
  check('subject/subjectRef mismatch → 400 SUBJECT_MISMATCH', s6.status === 400 && s6.json?.code === 'SUBJECT_MISMATCH');
  check('no engine request created for it', (await sql(`SELECT count(*) c FROM apprv_requests WHERE subject_ref=$1`, [wo6]))[0].c === '0');

  hr('8. the WO screen routes (Approve / Reject buttons) go through the workflow');
  const review = (wouuid: string, who: any, action: 'approve' | 'reopen', reviewerComments?: string) =>
    call('POST', `/work-orders/${wouuid}/reviewer-${action}`, { reviewerComments }, who);
  const hist = async (wouuid: string) => sql(`SELECT event_type, step_label, remarks FROM approval_history WHERE subject_ref=$1 AND subject_type='wo-completion' ORDER BY occurred_at, id`, [wouuid]);
  await setJob([R1.ruid, R2.ruid], 'all');
  const wo8 = await newWo(); // no request yet: as if it arrived from the vessel
  const v1 = await review(wo8, USER_A, 'approve', `${TAG} role 1 ok`);
  check('first click starts the review and records role 1 only', v1.status === 200 && v1.json?.viaWorkflow === true && v1.json?.reviewComplete === false);
  check('WO still Pending Office Review', (await woStatus(wo8)) === 'Pending Office Review');
  check('same person again → 403', (await review(wo8, USER_A, 'approve')).status === 403);
  const v2 = await review(wo8, USER_B, 'approve', `${TAG} role 2 ok`);
  check('role 2 approves → review complete, WO Completed', v2.json?.reviewComplete === true && (await woStatus(wo8)) === 'Completed');
  const h8 = await hist(wo8);
  check('history: one line per role + Completed', h8.filter((e: any) => e.event_type === 'approved' && /^Office review — /.test(e.step_label ?? '')).length === 2
    && h8.some((e: any) => e.event_type === 'completed' && e.step_label === 'Office review'));

  const wo9 = await newWo();
  check('reject without remarks → 400', (await review(wo9, USER_B, 'reopen')).status === 400);
  check('WO still Pending Office Review after the refused reject', (await woStatus(wo9)) === 'Pending Office Review');
  const v9 = await review(wo9, USER_B, 'reopen', `${TAG} redo the alignment`);
  check('reject with remarks → WO Reopened', v9.status === 200 && (await woStatus(wo9)) === 'Reopened');
  const h9 = await hist(wo9);
  check('history: rejected by the role, once, with remarks', h9.filter((e: any) => e.event_type === 'rejected').length === 1 && /redo the alignment/.test(h9.find((e: any) => e.event_type === 'rejected')?.remarks ?? ''));
  // round 2: the vessel reworks and the WO comes back to Pending Office Review
  await sql(`UPDATE work_orders SET status='Pending Office Review' WHERE wouuid=$1`, [wo9]);
  const v9b = await review(wo9, USER_A, 'approve', `${TAG} round 2`);
  check('round 2: a new review starts, every role waiting again', v9b.json?.viaWorkflow === true && v9b.json?.reviewComplete === false);
  check('round 2 is a second request; round 1 kept', (await sql(`SELECT count(*) c FROM apprv_requests WHERE subject_ref=$1`, [wo9]))[0].c === '2');

  hr('8b. Superintendent lock: the completing approval is refused BEFORE it is recorded');
  await setJob([R1.ruid, R2.ruid], 'any');
  const wo10 = await newWo();
  const lockBackup = (await sql(`SELECT superintendent_lock_enabled v FROM pms_vessel_settings WHERE vessel_id=$1`, [V]))[0];
  if (!lockBackup) await sql(`INSERT INTO pms_vessel_settings (vessel_id, superintendent_lock_enabled, updated_by) VALUES ($1, true, 'jor-admin')`, [V]);
  await sql(`UPDATE pms_vessel_settings SET superintendent_lock_enabled=true WHERE vessel_id=$1`, [V]);
  await sql(`UPDATE work_orders SET approval_tier='superintendent_locked', superintendent_acknowledged=false WHERE wouuid=$1`, [wo10]);
  const v10 = await review(wo10, USER_A, 'approve');
  check('refused with the Superintendent lock message (400)', v10.status === 400 && /Superintendent/.test(v10.text));
  const sl10 = await sql(`SELECT s.status FROM apprv_request_slots s JOIN apprv_requests r ON r.requuid=s.requuid WHERE r.subject_ref=$1`, [wo10]);
  check('nothing recorded: every box still waiting', sl10.length === 2 && sl10.every((r: any) => r.status === 'active'));
  await sql(`UPDATE work_orders SET superintendent_acknowledged=true WHERE wouuid=$1`, [wo10]);
  check('after acknowledgement the same approval completes the WO', (await review(wo10, USER_A, 'approve')).json?.reviewComplete === true && (await woStatus(wo10)) === 'Completed');
  if (lockBackup) await sql(`UPDATE pms_vessel_settings SET superintendent_lock_enabled=$2 WHERE vessel_id=$1`, [V, lockBackup.v]);
  else await sql(`DELETE FROM pms_vessel_settings WHERE vessel_id=$1`, [V]);

  hr('8c. a WO without its own roles keeps the one-click review');
  await setJob([R1.ruid, R2.ruid], 'all');
  const wo11 = await newWo(false);
  const v11 = await review(wo11, USER_B, 'approve', `${TAG} one click`);
  check('one click completes it, not through the workflow', v11.status === 200 && v11.json?.viaWorkflow === false && (await woStatus(wo11)) === 'Completed');
  check('no approval request was created', (await sql(`SELECT count(*) c FROM apprv_requests WHERE subject_ref=$1`, [wo11]))[0].c === '0');

  hr('9. Job form saves: Approval rule + shore roles only (PATCH /jobs/:id)');
  const shipRole = (await sql(`SELECT ruid, assigned_role FROM admn_role_master WHERE is_active=true AND coalesce(is_deleted,false)=false AND roletype='Ship' ORDER BY assigned_role LIMIT 1`))[0];
  const jobRow = async () => (await sql(`SELECT office_reviewer_role_ruids roles, office_reviewer_rule rule FROM jobs WHERE juuid=$1`, [job.juuid]))[0];
  const patchJob = (body: any) => call('PATCH', `/jobs/${job.juuid}`, body, ADMIN);
  await setJob([], 'any');
  const j1 = await patchJob({ officeReviewerRoleRuids: [R1.ruid, R2.ruid], officeReviewerRule: 'all' });
  check('two shore roles + rule All saved', j1.status === 200 && (await jobRow()).rule === 'all' && (await jobRow()).roles.length === 2);
  const j2 = await patchJob({ officeReviewerRule: 'any' });
  check('rule alone can be changed back to Any one', j2.status === 200 && (await jobRow()).rule === 'any');
  const j3 = await patchJob({ officeReviewerRule: 'both' });
  check('unknown rule refused (400), rule unchanged', j3.status === 400 && (await jobRow()).rule === 'any');
  check('found a vessel role to test with', !!shipRole);
  if (shipRole) {
    const j4 = await patchJob({ officeReviewerRoleRuids: [R1.ruid, shipRole.ruid] });
    check('adding a vessel role refused (400) with the shore-roles message', j4.status === 400 && /shore \(office\) roles only/.test(j4.text));
    check('Job roles unchanged after the refusal', JSON.stringify((await jobRow()).roles.slice().sort()) === JSON.stringify([R1.ruid, R2.ruid].sort()));
    // C4: a Job that already holds a vessel role (old data) cannot be saved with it
    await setJob([R1.ruid, shipRole.ruid], 'any');
    const j5 = await patchJob({ officeReviewerRoleRuids: [R1.ruid, shipRole.ruid] });
    check('C4: re-saving a vessel role that is already on the Job refused (400)', j5.status === 400 && /shore \(office\) roles only/.test(j5.text));
    const j6 = await patchJob({ officeReviewerRoleRuids: [R1.ruid, R2.ruid] });
    check('C4: replacing it with a shore role saves', j6.status === 200 && !(await jobRow()).roles.includes(shipRole.ruid));
    await setJob([R1.ruid, shipRole.ruid], 'any');
    const j7 = await patchJob({ jobPriority: 'High' });
    console.log(`   (info) a save that does not touch Office Reviewer on a Job holding a vessel role → ${j7.status}`);
  }

  hr('10. WO screen: progress per role + who can act (GET /work-orders/:id/office-review)');
  const viewOf = async (wouuid: string, who: any) => (await call('GET', `/work-orders/${wouuid}/office-review`, undefined, who)).json;
  const stateOf = (v: any, ruid: string) => (v?.roles ?? []).find((r: any) => r.roleId === ruid)?.state;
  await setJob([R1.ruid, R2.ruid], 'all');
  const wo12 = await newWo();
  const p0 = await viewOf(wo12, USER_A);
  check('before any decision: required, rule All, both roles waiting, shown by name', p0?.required === true && p0?.rule === 'all' && p0?.reviewStatus === 'waiting'
    && stateOf(p0, R1.ruid) === 'waiting' && stateOf(p0, R2.ruid) === 'waiting' && p0.roles.some((r: any) => r.roleName === R1.assigned_role));
  check('before any decision: goes through the workflow, the user can act', p0?.mode === 'workflow' && p0?.canAct === true);
  await review(wo12, USER_A, 'approve', `${TAG} view role 1`);
  const pA = await viewOf(wo12, USER_A);
  check('role 1 approved (who + when + remarks), role 2 still waiting', stateOf(pA, R1.ruid) === 'approved' && stateOf(pA, R2.ruid) === 'waiting'
    && pA.roles.find((r: any) => r.roleId === R1.ruid)?.byName === USER_A.name && !!pA.roles.find((r: any) => r.roleId === R1.ruid)?.at
    && /view role 1/.test(pA.roles.find((r: any) => r.roleId === R1.ruid)?.remarks ?? ''));
  check('the user who approved cannot act again, and is told why', pA?.canAct === false && /Your approval is recorded/.test(pA?.cannotActReason ?? ''));
  const pB = await viewOf(wo12, USER_B);
  check('a user of the waiting role can act (as that role)', pB?.canAct === true && pB?.actingAsAdmin === false);
  const pP = await viewOf(wo12, PMS_ADMIN);
  check('PMS Admin without a reviewer role cannot act, and is told why', pP?.canAct === false && /do not hold one of the waiting reviewer roles/.test(pP?.cannotActReason ?? ''));
  const pS = await viewOf(wo12, ADMIN);
  check('Sail Admin can act, marked as acting in place of the roles', pS?.canAct === true && pS?.actingAsAdmin === true);
  check('the screen answer matches the server: PMS Admin approve → 403', (await review(wo12, PMS_ADMIN, 'approve')).status === 403);
  await review(wo12, USER_B, 'approve', `${TAG} view role 2`);
  const pDone = await viewOf(wo12, USER_B);
  check('after the last role: review completed, both approved, nobody can act', pDone?.reviewStatus === 'approved' && stateOf(pDone, R1.ruid) === 'approved'
    && stateOf(pDone, R2.ruid) === 'approved' && pDone?.canAct === false);

  await setJob([R1.ruid, R2.ruid], 'any');
  const wo13 = await newWo();
  await review(wo13, USER_B, 'approve', `${TAG} any one`);
  const pAny = await viewOf(wo13, USER_A);
  check('Any one: the approving role Approved, the other Not required', pAny?.rule === 'any' && stateOf(pAny, R2.ruid) === 'approved' && stateOf(pAny, R1.ruid) === 'not-required');

  const wo14 = await newWo();
  await review(wo14, USER_A, 'reopen', `${TAG} view reject`);
  const pRej = await viewOf(wo14, USER_A);
  check('rejected: review shown as rejected by that role with the remarks', pRej?.reviewStatus === 'returned' && stateOf(pRej, R1.ruid) === 'rejected'
    && /view reject/.test(pRej.roles.find((r: any) => r.roleId === R1.ruid)?.remarks ?? ''));
  await sql(`UPDATE work_orders SET status='Pending Office Review' WHERE wouuid=$1`, [wo14]);
  const pR2 = await viewOf(wo14, USER_A);
  check('back in Pending Office Review (round 2): every role waiting again', pR2?.reviewStatus === 'waiting' && stateOf(pR2, R1.ruid) === 'waiting' && stateOf(pR2, R2.ruid) === 'waiting' && pR2?.canAct === true);

  const wo15 = await newWo(false);
  const pOld = await viewOf(wo15, USER_B);
  check('a WO without its own roles: not required, one-click review, can act as today', pOld?.required === false && pOld?.mode === 'one-click' && pOld?.roles.length === 0 && pOld?.canAct === true);

  hr('11. Operation Dashboard: running office reviews and who can act (GET /office-reviews/running)');
  const runningFor = async (who: any) => ((await call('GET', `/office-reviews/running`, undefined, who)).json ?? []) as any[];
  const rowFor = (rows: any[], wouuid: string) => rows.find((r) => r.workOrderId === wouuid);
  await setJob([R1.ruid, R2.ruid], 'all');
  const wo16 = await newWo();
  check('a review that has not started is not in the list (listed as today)', !rowFor(await runningFor(USER_A), wo16));
  await review(wo16, USER_A, 'approve', `${TAG} dash role 1`);
  const dA = rowFor(await runningFor(USER_A), wo16);
  check('the user who already approved: in the list but cannot act (dashboard hides it)', !!dA && dA.canAct === false);
  const dB = rowFor(await runningFor(USER_B), wo16);
  check('a user of the waiting role: can act, with the time the review started', dB?.canAct === true && dB?.actingAsAdmin === false && !Number.isNaN(Date.parse(dB?.waitingSince ?? '')));
  check('PMS Admin without a reviewer role: cannot act', rowFor(await runningFor(PMS_ADMIN), wo16)?.canAct === false);
  const dS = rowFor(await runningFor(ADMIN), wo16);
  check('Sail Admin: can act, marked as acting in place of the roles', dS?.canAct === true && dS?.actingAsAdmin === true);
  await review(wo16, USER_B, 'approve', `${TAG} dash role 2`);
  check('after the review completes it leaves the list', !rowFor(await runningFor(USER_B), wo16));
  const wo17 = await newWo(false);
  check('a one-click WO (no own roles) is never in the list', !rowFor(await runningFor(USER_B), wo17));

  hr('12. reminders: after 24 h, every 24 h, at most 3, only to the roles still waiting');
  // Needs the server started with the hourly approval check sped up:
  //   APPROVAL_EMAIL_RETRY_BOOT_DELAY_MS=15000 APPROVAL_EMAIL_RETRY_INTERVAL_MS=15000
  // and this script told so: AE_TEST_REMINDER_TICK_MS=15000. Skipped otherwise.
  const tickMs = parseInt(process.env.AE_TEST_REMINDER_TICK_MS || '', 10);
  if (!tickMs) {
    console.log('   (skipped: AE_TEST_REMINDER_TICK_MS not set)');
  } else {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await setJob([R1.ruid, R2.ruid], 'all');
    const wo18 = await newWo();
    await review(wo18, USER_A, 'approve', `${TAG} reminder role 1`); // role 1 approved, role 2 still waiting
    const req18 = (await sql(`SELECT requuid FROM apprv_requests WHERE subject_ref=$1 AND status='pending'`, [wo18]))[0].requuid;
    const reminders = async () => sql(`SELECT user_uuid, title, message, email_status FROM approval_notifications WHERE requuid=$1 AND kind='approval-reminder' ORDER BY created_at, id`, [req18]);
    const waitFor = async (n: number) => { for (let i = 0; i < 8 && (await reminders()).length < n; i++) await sleep(tickMs / 2); return reminders(); };
    await sleep(tickMs * 2 + 2000);
    check('no reminder while the review is younger than 24 h', (await reminders()).length === 0);
    await sql(`UPDATE apprv_requests SET submitted_at = submitted_at - interval '25 hours' WHERE requuid=$1`, [req18]);
    const r1 = await waitFor(1);
    check('after 24 h: reminder 1 of 3, only to the user of the waiting role', r1.length === 1 && r1[0].user_uuid === USER_B.id && /^Reminder 1 of 3: Work Order Office Review/.test(r1[0].title));
    check('the reminder names the role still waiting and the hours waited', r1.length === 1 && r1[0].message.includes(R2.assigned_role) && /waiting for 25 hours/.test(r1[0].message));
    check('the user who already approved got no reminder', !r1.some((r: any) => r.user_uuid === USER_A.id));
    check('the reminder is logged in the audit log', (await sql(`SELECT count(*) c FROM audit_log WHERE entity_id=$1 AND action_type='approval_reminder_sent'`, [req18]))[0].c === '1');
    await sleep(tickMs * 2 + 2000);
    check('no second reminder within 24 h of the first', (await reminders()).length === 1);
    await sql(`UPDATE approval_notifications SET created_at = created_at - interval '25 hours' WHERE requuid=$1 AND kind='approval-reminder'`, [req18]);
    const r2 = await waitFor(2);
    check('24 h later: reminder 2 of 3', r2.length === 2 && /^Reminder 2 of 3/.test(r2[1].title));
    await sql(`UPDATE approval_notifications SET created_at = created_at - interval '25 hours' WHERE requuid=$1 AND kind='approval-reminder'`, [req18]);
    const r3 = await waitFor(3);
    check('24 h later: reminder 3 of 3', r3.length === 3 && /^Reminder 3 of 3/.test(r3[2].title));
    await sql(`UPDATE approval_notifications SET created_at = created_at - interval '25 hours' WHERE requuid=$1 AND kind='approval-reminder'`, [req18]);
    await sleep(tickMs * 2 + 2000);
    check('after the third: no more reminders', (await reminders()).length === 3);
    check('the review is still waiting, nothing else changed', (await woStatus(wo18)) === 'Pending Office Review');
    const start18 = await sql(`SELECT user_uuid FROM approval_notifications WHERE requuid=$1 AND kind='pending-approval'`, [req18]);
    check('when the review started, the users of both reviewer roles were notified', [USER_A.id, USER_A2.id, USER_B.id].every((id) => start18.some((r: any) => r.user_uuid === id)));
    console.log(`   (info) email status of the reminders on this server: ${Array.from(new Set(r3.map((r: any) => r.email_status))).join(', ')}`);
  }

  hr('7. admin panel lookup for the special approver');
  const look = await call('GET', `/approvals/role-approvers?roleId=${encodeURIComponent(SPECIAL)}`, undefined, ADMIN);
  check('panel says it is set on each Job', look.status === 200 && /Set on each Job/.test(JSON.stringify(look.json)));
})()
  .catch((e) => { console.error('ERROR', e); fails++; })
  .finally(async () => {
    await cleanup().catch((e) => console.error('cleanup failed', e));
    console.log(`\n${passes} passed, ${fails} failed`);
    await pool.end();
    process.exit(fails ? 1 : 0);
  });
