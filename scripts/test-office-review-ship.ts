/**
 * Regression harness — Work Order Office Review across office + vessel (20-Nov-2026).
 * Needs the office + vessel pair built from this tree:
 *   office AE_TEST_BASE (default :5077, DB pms_ae_test) · vessel AE_TEST_SHIP_BASE (default :5177, container pms-ship-or)
 *
 *   S1  Office Reviewer roles + rule set on a Job in the office reach the vessel by sync.
 *   S2  A work order generated ON THE VESSEL (the scanner's own function) takes its own copy of the
 *       Job's roles + rule. The vessel shows the review read-only ("done in the office").
 *   S3  Completion approved on the vessel → Pending Office Review; after sync the office has the WO
 *       with the same copy and starts the review by itself (one box per role, users notified).
 *   S4  All rule: role 1 approves → still waiting; role 2 approves → Completed; the vessel gets
 *       Completed and the office review events after sync.
 *   S5  The Job is changed in the office after generation: the vessel's WO keeps its own copy.
 *   S6  Reject in the office → Reopened on the vessel after sync; resubmitted on the vessel →
 *       a second review round in the office → Completed.
 *   S7  A work order generated on the vessel from a Job with no roles: no copy, completes on the
 *       vessel with no office review.
 * Refuses an office DB not ending in _test. Cleans up the office rows it creates; the vessel is a
 * throwaway container.
 *   npx tsx scripts/test-office-review-ship.ts
 */
import { Pool } from 'pg';
import { execSync } from 'child_process';

const SHORE = process.env.AE_TEST_BASE || 'http://localhost:5077/technical/api';
const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const DB = process.env.AE_TEST_DB || 'pms_ae_test';
const CONTAINER = process.env.AE_TEST_SHIP || 'pms-ship-or';
if (!DB.endsWith('_test')) { console.error(`refusing: database '${DB}' is not a *_test database`); process.exit(2); }
const pool = new Pool({ connectionString: `postgres://postgres:admin123@localhost:5432/${DB}` });
const shoreSql = async (q: string, p: any[] = []) => (await pool.query(q, p)).rows;
const shipSql = (q: string): string =>
  execSync(`docker exec -i ${CONTAINER} su postgres -c "psql -d pms_arch_ship -tA"`, { encoding: 'utf8', input: q + '\n' }).trim();

const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86'; // WK Frontier Pilot
const TAG = 'ORS';
const SCREEN = 'pms-wo-office-review';
const SPECIAL = 'job:office-reviewers';
const ADMIN = { id: 'ors-admin', name: 'ORS Admin', role: 'Sail Admin', type: 'Office', rank: 'Technical Superintendent' };
const CE = { id: 'ors-ce', name: 'ORS Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
const THIRD = { id: 'ors-3e', name: 'ORS Third Engineer', role: 'Vessel User', type: 'Ship', rank: 'Third Engineer' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(base: string, method: string, path: string, body: any, who: any) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json',
    'x-user-id': who.id, 'x-user-name': encodeURIComponent(who.name), 'x-user-role': encodeURIComponent(who.role), 'x-user-type': who.type, 'x-rank': who.rank };
  const r = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  console.log(`   → ${base === SHIP ? 'VESSEL' : 'OFFICE'} ${method} ${path} as ${who.name} ← ${r.status} ${text.slice(0, 130).replace(/\s+/g, ' ')}`);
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
const norm = (v: unknown) => { const c: any = typeof v === 'string' ? JSON.parse(v || 'null') : v; return c ? JSON.stringify({ roles: [...(c.roles ?? [])].sort(), rule: c.rule }) : 'null'; };
const shipWoCfg = (wouuid: string) => norm(shipSql(`SELECT coalesce(office_review_config::text,'null') FROM work_orders WHERE wouuid='${wouuid}'`));
const shipWoStatus = (wouuid: string) => shipSql(`SELECT status FROM work_orders WHERE wouuid='${wouuid}'`);
const shoreWo = async (wouuid: string) => (await shoreSql(`SELECT id, status, office_review_config cfg FROM work_orders WHERE wouuid=$1`, [wouuid]))[0];
const pendingReq = async (wouuid: string) => (await shoreSql(`SELECT requuid FROM apprv_requests WHERE subject_ref=$1 AND screen_id=$2 AND status='pending'`, [wouuid, SCREEN]))[0];
async function waitFor<T>(fn: () => Promise<T | undefined>, ms = 40000): Promise<T | undefined> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(2000); }
}

const woUuids: string[] = [];
const hidden: string[] = [];
const inList = (u: string[]) => u.map((x) => `'${x}'`).join(',');
const jobBackups: Array<{ juuid: string; roles: any; rule: string }> = [];
async function cleanupShore() {
  if (woUuids.length) {
    const u = woUuids;
    await shoreSql(`DELETE FROM audit_log WHERE entity_type='approval_request' AND entity_id IN (SELECT requuid FROM apprv_requests WHERE subject_ref = ANY($1))`, [u]).catch(() => {});
    await shoreSql(`DELETE FROM approval_notifications WHERE subject_ref = ANY($1)`, [u]).catch(() => {});
    await shoreSql(`DELETE FROM apprv_request_slots WHERE requuid IN (SELECT requuid FROM apprv_requests WHERE subject_ref = ANY($1))`, [u]);
    await shoreSql(`DELETE FROM apprv_requests WHERE subject_ref = ANY($1)`, [u]);
    await shoreSql(`DELETE FROM approval_history WHERE subject_ref = ANY($1)`, [u]).catch(() => {});
    await shoreSql(`DELETE FROM sync_field_log WHERE row_uuid = ANY($1)`, [u]).catch(() => {});
    await shoreSql(`DELETE FROM work_orders WHERE wouuid = ANY($1)`, [u]);
    // The vessel is a throwaway container: remove the test work orders there too, so a re-run finds the Jobs free.
    try { shipSql(`DELETE FROM sync_field_log WHERE row_uuid IN (${u.map((x) => `'${x}'`).join(',')}); DELETE FROM work_orders WHERE wouuid IN (${u.map((x) => `'${x}'`).join(',')});`); } catch { /* vessel not reachable */ }
  }
  if (hidden.length) {
    await shoreSql(`UPDATE work_orders SET is_deleted=false WHERE wouuid = ANY($1)`, [hidden]);
    try { shipSql(`UPDATE work_orders SET is_deleted=false WHERE wouuid IN (${inList(hidden)});`); } catch { /* vessel not reachable */ }
  }
  await shoreSql(`DELETE FROM apprv_workflows WHERE label = $1`, [`${TAG} chain`]);
  await shoreSql(`DELETE FROM apprv_scope_settings WHERE module_id='technical' AND screen_id=$1`, [SCREEN]);
  await shoreSql(`DELETE FROM master_user_vessels WHERE user_uuid LIKE 'ors-%'`);
  await shoreSql(`DELETE FROM master_users WHERE id LIKE 'ors-%'`);
  for (const b of jobBackups) await shoreSql(`UPDATE jobs SET office_reviewer_role_ruids=$2, office_reviewer_rule=$3 WHERE juuid=$1`, [b.juuid, JSON.stringify(b.roles ?? []), b.rule]);
}

(async () => {
  hr('0. set-up');
  await cleanupShore();
  const roles = await shoreSql(`SELECT ruid, assigned_role FROM admn_role_master WHERE is_active=true AND is_deleted=false AND roletype <> 'Ship' ORDER BY assigned_role LIMIT 2`);
  check('two office roles found', roles.length === 2);
  const [R1, R2] = roles;
  const both = JSON.stringify({ roles: [R1.ruid, R2.ruid].sort(), rule: 'all' });
  const USER_A = { id: 'ors-a', name: 'ORS Role-1 User', role: R1.assigned_role, type: 'Office', rank: 'Technical Superintendent' };
  const USER_B = { id: 'ors-b', name: 'ORS Role-2 User', role: R2.assigned_role, type: 'Office', rank: 'Technical Superintendent' };
  for (const u of [ADMIN, USER_A, USER_B, CE, THIRD]) {
    await shoreSql(`INSERT INTO master_users (id, full_name, role, user_type, is_deleted) VALUES ($1,$2,$3,$4,false)
      ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, full_name=EXCLUDED.full_name, is_deleted=false`, [u.id, u.name, u.role, u.type]);
  }
  for (const u of [USER_A, USER_B]) {
    await shoreSql(`INSERT INTO master_user_vessels (user_uuid, vessel_id, is_active, map_status) VALUES ($1,$2,true,'unmapped')
      ON CONFLICT (user_uuid, vessel_id) DO UPDATE SET is_active=true`, [u.id, V]);
  }
  const scope = { moduleId: 'technical', screenId: SCREEN, actionId: '' };
  const chain = {
    scope, classification: 'Office Review', mode: 'simple', label: `${TAG} chain`,
    nodes: [
      { key: 'step-1', type: 'approval-step', label: 'Office review', ordinal: 0, quorum: { rule: 'all' }, slots: [{ roleId: SPECIAL, roleLabel: "Job's Office Reviewers" }] },
      { key: 'end', type: 'end', label: 'End', ordinal: 1 },
    ],
    edges: [{ from: 'step-1', to: 'end' }],
  };
  check("office: workflow saved (one step: Job's Office Reviewers)", (await call(SHORE, 'POST', '/approval-engine/workflows', chain, ADMIN)).status === 201);
  check('vessel has the new work order field (migration 197)', shipSql(`SELECT count(*) FROM information_schema.columns WHERE table_name='work_orders' AND column_name='office_review_config'`) === '1');
  check('baseline sync', (await sync('baseline')).success === true);

  // Two Jobs with no open work order: one gets reviewer roles, one stays without.
  const jobs = await shoreSql(`SELECT j.id, j.juuid, j.office_reviewer_role_ruids roles, j.office_reviewer_rule rule FROM jobs j JOIN components c ON c.cuuid = j.component_id
    WHERE j.vessel_id=$1 AND coalesce(j.is_deleted,false)=false AND coalesce(j.is_active,true)=true
      AND (j.criticality IS NULL OR j.criticality <> 'Yes') AND (c.critical IS NOT TRUE) AND j.level2_reviewer_rank_id IS NULL
      AND coalesce(jsonb_array_length(j.office_reviewer_role_ruids),0)=0
      AND j.maintenance_basis = 'Calendar'
    ORDER BY j.id LIMIT 3`, [V]);
  check('three Calendar Jobs without reviewer roles exist on the pilot vessel', jobs.length === 3, `found ${jobs.length}`);
  // Every Calendar Job on the pilot already has an open work order, which blocks a new one. For the
  // test only, hide those work orders on both sides (not synced); cleanup shows them again.
  const hide = await shoreSql(`UPDATE work_orders SET is_deleted=true WHERE job_id = ANY($1) AND coalesce(is_deleted,false)=false AND status NOT IN ('Completed','Cancelled') RETURNING wouuid`,
    [jobs.flatMap((j: any) => [j.id, j.juuid])]);
  hidden.push(...hide.map((h: any) => h.wouuid));
  if (hidden.length) shipSql(`UPDATE work_orders SET is_deleted=true WHERE wouuid IN (${inList(hidden)});`);
  console.log(`   ${hidden.length} existing open work order(s) of the three Jobs hidden for the test`);

  hr('S1. Office Reviewer roles set on the Job in the office reach the vessel');
  // job: S1–S4 · job2: S5–S6 (one work order per Job cycle, so the second round needs its own Job) · plain: S7
  const [job, job2, plain] = jobs;
  let saved = 0;
  for (const j of [job, job2]) {
    jobBackups.push({ juuid: j.juuid, roles: j.roles, rule: j.rule });
    if ((await call(SHORE, 'PATCH', `/jobs/${j.id}`, { officeReviewerRoleRuids: [R1.ruid, R2.ruid], officeReviewerRule: 'all' }, ADMIN)).status < 300) saved++;
  }
  check('office: two Jobs saved with two Office Reviewer roles, rule All', saved === 2);
  await sync('S1');
  const shipJob = shipSql(`SELECT office_reviewer_role_ruids::text || '|' || office_reviewer_rule FROM jobs WHERE juuid='${job.juuid}'`);
  check('vessel: the Job has the two roles and rule All', [R1.ruid, R2.ruid].every((r) => shipJob.includes(r)) && shipJob.endsWith('|all'), shipJob);

  hr('S2. Work order generated on the vessel takes its own copy');
  // S4b needs a Job whose last done date is in the past on both sides (earlier runs complete it today).
  const jobDates = `coalesce(last_done_date::text,'-') || ' | ' || coalesce(next_due_date::text,'-')`;
  await shoreSql(`UPDATE jobs SET last_done_date='2026-10-01', next_due_date='01-Nov-2026' WHERE juuid=$1`, [job.juuid]);
  shipSql(`SET sync.bypass_trigger='true'; UPDATE jobs SET last_done_date='2026-10-01', next_due_date='01-Nov-2026' WHERE juuid='${job.juuid}';`);
  // The pilot's Jobs are overdue, and an overdue work order needs extra justification from the Chief
  // Engineer (existing rule, not under test): give the new work order a due date 5 days ahead.
  const gen = async (j: any) => {
    const g = await call(SHIP, 'POST', `/jobs/${j.id}/generate-wo`, { reason: 'Planning' }, CE);
    if (g.json?.id) {
      const due = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
      await call(SHIP, 'PATCH', `/work-orders/${g.json.id}`, { dueDate: due, nextDueDate: due }, CE);
    }
    return g;
  };
  const g1 = await gen(job);
  check('vessel: work order generated from the Job', g1.status === 201 && !!g1.json?.wouuid, g1.text.slice(0, 200));
  const wo1 = g1.json; woUuids.push(wo1.wouuid);
  check("vessel: the work order has its own copy (two roles, All)", shipWoCfg(wo1.wouuid) === both, shipWoCfg(wo1.wouuid));
  const v2 = (await call(SHIP, 'GET', `/work-orders/${wo1.wouuid}/office-review`, undefined, CE)).json;
  check('vessel: review shown read-only — done in the office, cannot act', v2?.required === true && v2?.mode === 'office' && v2?.canAct === false && v2?.roles?.length === 2 && /office/i.test(v2?.cannotActReason ?? ''), JSON.stringify(v2));
  check('vessel: review not due before completion', v2?.reviewStatus === 'not-due', v2?.reviewStatus);

  hr('S3. Completion approved on the vessel → office starts the review after sync');
  const now = () => new Date().toISOString();
  const complete = async (wo: any) => {
    await call(SHIP, 'PATCH', `/work-orders/${wo.id}`, { status: 'Pending Approval', approvalAction: 'submitted', completionDateTime: now(), dateCompleted: now() }, THIRD);
    return call(SHIP, 'PATCH', `/work-orders/${wo.id}`, { status: 'Completed', approvalAction: 'approved', approver: 'Chief Engineer', approverRemarks: `${TAG} ok` }, CE);
  };
  const c1 = await complete(wo1);
  check('vessel: approved by Chief Engineer → Pending Office Review', c1.status < 300 && shipWoStatus(wo1.wouuid) === 'Pending Office Review', shipWoStatus(wo1.wouuid));
  const v3 = (await call(SHIP, 'GET', `/work-orders/${wo1.wouuid}/office-review`, undefined, CE)).json;
  check('vessel: review status waiting, still cannot act', v3?.reviewStatus === 'waiting' && v3?.canAct === false, JSON.stringify(v3));
  check('vessel: no approval request is created on board', shipSql(`SELECT count(*) FROM apprv_requests WHERE subject_ref='${wo1.wouuid}'`) === '0');
  await sync('S3');
  const o1 = await shoreWo(wo1.wouuid);
  check('office: work order arrived in Pending Office Review', o1?.status === 'Pending Office Review', o1?.status);
  check('office: the same copy of roles + rule arrived', norm(o1?.cfg) === both, norm(o1?.cfg));
  const req1 = await waitFor(() => pendingReq(wo1.wouuid));
  check('office: the review started by itself after the sync', !!req1);
  const sl1 = req1 ? await shoreSql(`SELECT role_id, status FROM apprv_request_slots WHERE requuid=$1`, [req1.requuid]) : [];
  check('office: one box per role of the work order', sl1.length === 2 && sl1.map((s: any) => s.role_id).sort().join() === [R1.ruid, R2.ruid].sort().join());
  const note = await waitFor(async () => { const n = await shoreSql(`SELECT DISTINCT user_uuid FROM approval_notifications WHERE subject_ref=$1`, [wo1.wouuid]).catch(() => []); return n.length >= 2 ? n : undefined; }, 20000);
  check('office: both reviewer users were notified', !!note && ['ors-a', 'ors-b'].every((u) => note.some((n: any) => n.user_uuid === u)), JSON.stringify(note));
  const run = (await call(SHORE, 'GET', '/office-reviews/running', undefined, USER_A)).json;
  check('office: the reviewer sees it in the running list and can act', Array.isArray(run) && run.some((r: any) => r.workOrderId === wo1.wouuid && r.canAct === true));

  hr('S4. All rule in the office; result reaches the vessel');
  const a1 = await call(SHORE, 'POST', `/work-orders/${o1.id}/reviewer-approve`, { reviewerComments: `${TAG} role 1 ok` }, USER_A);
  check('office: role 1 approves → recorded, review not complete', a1.json?.viaWorkflow === true && a1.json?.reviewComplete === false, a1.text.slice(0, 200));
  await sync('S4-partial');
  check('vessel: still Pending Office Review after a partial approval', shipWoStatus(wo1.wouuid) === 'Pending Office Review');
  // 4-Dec-2026: the work order is locked for the crew while the office reviews it.
  const codeOf = (r: any) => r.json?.details?.code ?? r.json?.code;
  const edit = await call(SHIP, 'PATCH', `/work-orders/${wo1.id}`, { workCarriedOut: `${TAG} changed during office review` }, THIRD);
  check('vessel: Part B cannot be changed while Pending Office Review', edit.status === 400 && codeOf(edit) === 'WO_PENDING_OFFICE_REVIEW_LOCKED', edit.text.slice(0, 200));
  const resubmit = await call(SHIP, 'PATCH', `/work-orders/${wo1.id}`, { status: 'Pending Approval', approvalAction: 'submitted' }, THIRD);
  check('vessel: cannot be submitted again while Pending Office Review', resubmit.status === 400 && codeOf(resubmit) === 'WO_PENDING_OFFICE_REVIEW_LOCKED', resubmit.text.slice(0, 200));
  check('vessel: still Pending Office Review and the work text unchanged', shipWoStatus(wo1.wouuid) === 'Pending Office Review'
    && !shipSql(`SELECT coalesce(work_carried_out,'') FROM work_orders WHERE wouuid='${wo1.wouuid}'`).includes('changed during office review'));
  const officeRaw = await call(SHORE, 'PATCH', `/work-orders/${o1.id}`, { status: 'Completed' }, ADMIN);
  check('office: a plain save cannot complete it either (only the review decision can)', officeRaw.status === 400 && codeOf(officeRaw) === 'WO_PENDING_OFFICE_REVIEW_LOCKED', officeRaw.text.slice(0, 200));
  const a2 = await call(SHORE, 'POST', `/work-orders/${o1.id}/reviewer-approve`, { reviewerComments: `${TAG} role 2 ok` }, USER_B);
  check('office: role 2 approves → review complete', a2.json?.viaWorkflow === true && a2.json?.reviewComplete === true, a2.text.slice(0, 200));
  check('office: work order Completed', (await shoreWo(wo1.wouuid))?.status === 'Completed');
  await sync('S4');
  check('vessel: work order Completed after sync', shipWoStatus(wo1.wouuid) === 'Completed', shipWoStatus(wo1.wouuid));
  const p4 = (await call(SHIP, 'GET', `/work-orders/${wo1.wouuid}/approval-process`, undefined, CE)).json;
  const labels4: string[] = (p4?.completion?.attempts ?? []).flatMap((a: any) => a.events.map((e: any) => `${e.label}${e.stepLabel ? ' / ' + e.stepLabel : ''}`));
  console.log('   vessel approval process:', JSON.stringify(labels4));
  check('vessel: the office review approvals are in the Approval process list', labels4.filter((l) => /office review/i.test(l)).length >= 2, JSON.stringify(labels4));
  const v4 = (await call(SHIP, 'GET', `/work-orders/${wo1.wouuid}/office-review`, undefined, CE)).json;
  console.log('   vessel review view after completion:', JSON.stringify({ reviewStatus: v4?.reviewStatus, roles: (v4?.roles ?? []).map((r: any) => `${r.roleName}:${r.state}`) }));
  check('vessel: review shown as completed, both roles approved with the reviewer names', v4?.reviewStatus === 'approved' && v4?.canAct === false
    && (v4?.roles ?? []).length === 2 && v4.roles.every((r: any) => r.state === 'approved' && !!r.byName && !!r.at), JSON.stringify(v4?.roles));

  hr('S4b. The vessel moves its Job to the next cycle and can generate the next work order (8-Dec-2026)');
  const officeJobDates = (await shoreSql(`SELECT ${jobDates} t FROM jobs WHERE juuid=$1`, [job.juuid]))[0]?.t;
  const vesselJobDates = shipSql(`SELECT ${jobDates} FROM jobs WHERE juuid='${job.juuid}'`);
  check('office: the Job moved to the next cycle on the office approval', !!officeJobDates && !officeJobDates.startsWith('2026-10-01'), officeJobDates);
  check('vessel: the Job has the same last done / next due as the office after sync', vesselJobDates === officeJobDates, `vessel ${vesselJobDates} · office ${officeJobDates}`);
  const gNext = await call(SHIP, 'POST', `/jobs/${job.id}/generate-wo`, { reason: 'Planning' }, CE);
  check('vessel: the next work order of the same Job is generated', gNext.status === 201 && !!gNext.json?.wouuid, gNext.text.slice(0, 200));
  if (gNext.json?.wouuid) {
    woUuids.push(gNext.json.wouuid);
    shipSql(`SET sync.bypass_trigger='true'; DELETE FROM sync_field_log WHERE row_uuid='${gNext.json.wouuid}'; DELETE FROM work_orders WHERE wouuid='${gNext.json.wouuid}';`);
  }
  // One-time catch-up: a Job left behind before this fix is moved forward on the next sync.
  shipSql(`SET sync.bypass_trigger='true'; UPDATE jobs SET last_done_date='2026-10-01', next_due_date='01-Nov-2026' WHERE juuid='${job.juuid}'; DELETE FROM sync_settings WHERE setting_key='office_completion_job_catchup_v1';`);
  await sync('S4b-catch-up');
  check('vessel: a Job left behind earlier is moved forward by the one-time catch-up', shipSql(`SELECT ${jobDates} FROM jobs WHERE juuid='${job.juuid}'`) === officeJobDates, shipSql(`SELECT ${jobDates} FROM jobs WHERE juuid='${job.juuid}'`));
  check('vessel: the catch-up is marked done', shipSql(`SELECT setting_value FROM sync_settings WHERE setting_key='office_completion_job_catchup_v1'`) === 'done');

  hr("S5. Job changed in the office after generation: the vessel's work order keeps its copy");
  const g2 = await gen(job2);
  check('vessel: second work order generated', g2.status === 201 && !!g2.json?.wouuid, g2.text.slice(0, 200));
  const wo2 = g2.json; if (wo2?.wouuid) woUuids.push(wo2.wouuid);
  check('office: Job changed to one role, Any one', (await call(SHORE, 'PATCH', `/jobs/${job2.id}`, { officeReviewerRoleRuids: [R1.ruid], officeReviewerRule: 'any' }, ADMIN)).status < 300);
  await sync('S5');
  const shipJob5 = shipSql(`SELECT office_reviewer_role_ruids::text || '|' || office_reviewer_rule FROM jobs WHERE juuid='${job2.juuid}'`);
  check('vessel: the Job now has one role, Any one', shipJob5.includes(R1.ruid) && !shipJob5.includes(R2.ruid) && shipJob5.endsWith('|any'), shipJob5);
  check('vessel: the work order still has two roles, All', shipWoCfg(wo2.wouuid) === both, shipWoCfg(wo2.wouuid));
  check('office: the work order still has two roles, All', norm((await shoreWo(wo2.wouuid))?.cfg) === both);

  hr('S6. Reject in the office → Reopened on the vessel → second round');
  await complete(wo2);
  check('vessel: Pending Office Review', shipWoStatus(wo2.wouuid) === 'Pending Office Review', shipWoStatus(wo2.wouuid));
  await sync('S6a');
  const o2 = await shoreWo(wo2.wouuid);
  const req2 = await waitFor(() => pendingReq(wo2.wouuid));
  check('office: review started, two boxes (the copy, not the Job\'s one role)', !!req2 && (await shoreSql(`SELECT 1 FROM apprv_request_slots WHERE requuid=$1`, [req2.requuid])).length === 2);
  check('office: reject without comments is refused', (await call(SHORE, 'POST', `/work-orders/${o2.id}/reviewer-reopen`, {}, USER_B)).status === 400);
  const rj = await call(SHORE, 'POST', `/work-orders/${o2.id}/reviewer-reopen`, { reviewerComments: `${TAG} photos missing` }, USER_B);
  check('office: role 2 rejects → review complete', rj.json?.viaWorkflow === true && rj.json?.reviewComplete === true, rj.text.slice(0, 200));
  check('office: work order Reopened', (await shoreWo(wo2.wouuid))?.status === 'Reopened', (await shoreWo(wo2.wouuid))?.status);
  await sync('S6b');
  check('vessel: work order Reopened after sync', shipWoStatus(wo2.wouuid) === 'Reopened', shipWoStatus(wo2.wouuid));
  const v6 = (await call(SHIP, 'GET', `/work-orders/${wo2.wouuid}/office-review`, undefined, CE)).json;
  console.log('   vessel review view after reject:', JSON.stringify({ reviewStatus: v6?.reviewStatus, roles: (v6?.roles ?? []).map((r: any) => `${r.roleName}:${r.state}`) }));
  check('vessel: review shown as rejected by role 2, with the remarks', v6?.reviewStatus === 'returned'
    && (v6?.roles ?? []).some((r: any) => r.roleId === R2.ruid && r.state === 'rejected' && /photos missing/.test(r.remarks ?? ''))
    && (v6?.roles ?? []).some((r: any) => r.roleId === R1.ruid && r.state === 'not-required'), JSON.stringify(v6?.roles));
  await complete(wo2);
  check('vessel: resubmitted and approved on board → Pending Office Review again', shipWoStatus(wo2.wouuid) === 'Pending Office Review', shipWoStatus(wo2.wouuid));
  const v6b = (await call(SHIP, 'GET', `/work-orders/${wo2.wouuid}/office-review`, undefined, CE)).json;
  check('vessel: new round shown as waiting (the earlier rejection is not shown as the result)', v6b?.reviewStatus === 'waiting' && (v6b?.roles ?? []).every((r: any) => r.state === 'waiting'), JSON.stringify(v6b?.roles));
  await sync('S6c');
  check('office: Pending Office Review again', (await shoreWo(wo2.wouuid))?.status === 'Pending Office Review');
  const b1 = await call(SHORE, 'POST', `/work-orders/${o2.id}/reviewer-approve`, { reviewerComments: `${TAG} round 2 role 1` }, USER_A);
  check('office: second round runs through the workflow (role 1 recorded, not complete)', b1.json?.viaWorkflow === true && b1.json?.reviewComplete === false, b1.text.slice(0, 200));
  const b2 = await call(SHORE, 'POST', `/work-orders/${o2.id}/reviewer-approve`, { reviewerComments: `${TAG} round 2 role 2` }, USER_B);
  check('office: role 2 approves → Completed', b2.json?.reviewComplete === true && (await shoreWo(wo2.wouuid))?.status === 'Completed');
  check('office: two review rounds recorded for this work order', (await shoreSql(`SELECT 1 FROM apprv_requests WHERE subject_ref=$1 AND screen_id=$2`, [wo2.wouuid, SCREEN])).length === 2);
  await sync('S6d');
  check('vessel: Completed after sync', shipWoStatus(wo2.wouuid) === 'Completed', shipWoStatus(wo2.wouuid));

  hr('S7. Job with no roles: no copy, no office review');
  const g3 = plain ? await gen(plain) : null;
  check('vessel: work order generated from a Job without roles', !!g3 && g3.status === 201 && !!g3.json?.wouuid, g3?.text.slice(0, 200));
  if (g3?.json?.wouuid) {
    const wo3 = g3.json; woUuids.push(wo3.wouuid);
    check('vessel: no copy on the work order', shipWoCfg(wo3.wouuid) === 'null', shipWoCfg(wo3.wouuid));
    await complete(wo3);
    check('vessel: completes directly (no office review)', shipWoStatus(wo3.wouuid) === 'Completed', shipWoStatus(wo3.wouuid));
    await sync('S7');
    check('office: Completed, no review request', (await shoreWo(wo3.wouuid))?.status === 'Completed' && (await shoreSql(`SELECT 1 FROM apprv_requests WHERE subject_ref=$1`, [wo3.wouuid])).length === 0);
  }

  hr('sync health');
  const conflicts = await shoreSql(`SELECT count(*)::int n FROM sync_conflicts WHERE row_uuid = ANY($1)`, [woUuids]).catch(() => [{ n: -1 }]);
  check('no sync conflicts on the test work orders', conflicts[0].n <= 0, `conflicts=${conflicts[0].n}`);

  await cleanupShore();
  await sync('cleanup');
  console.log(`\n${fails === 0 ? 'ALL PASS' : 'FAILURES'} — ${passes} passed, ${fails} failed`);
  await pool.end();
  process.exit(fails === 0 ? 0 : 1);
})().catch(async (e) => { console.error(e); try { await cleanupShore(); } catch { /* ignore */ } await pool.end(); process.exit(1); });
