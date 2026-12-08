/**
 * Regression harness — Forms on the Job (Job form section A3, mig 199), Stage 2 of Forms on Jobs and Work Orders.
 * Needs a running OFFICE instance with a file scanner configured, and its database:
 *   AE_TEST_BASE (default http://localhost:5077/technical/api), AE_TEST_DB (default pms_ae_test)
 * Optional vessel instance built from the same tree (sections S1 to S4 are skipped without it):
 *   AE_TEST_SHIP_BASE (default http://localhost:5177/technical/api), AE_TEST_SHIP (container, default pms-ship-or2)
 *
 *   1  a Job starts without forms; the Office Approval level is blocked while the Job has no Office Reviewer
 *   2  refusals: no level, form without file, Office Approval without reviewer; nothing is written
 *   3  add forms: section by category, numbering, the Job's OWN copy named <Job ID>_<Form ID>
 *   4  a form is on a Job once; Configure changes the level; Office Approval allowed once a reviewer is set
 *   5  Forms Master sees the use: Job link, Form ID locked, Delete refused, rename reaches the Job
 *   6  a new Forms Master revision replaces the Job's copy; the earlier file is kept
 *   7  Remove takes the form off this Job only; it can be added again
 *   8  who may write: vessel user refused
 *   S1 to S4  vessel: the form and its file arrive by sync, read-only; new revision and removal arrive too
 * Refuses a database not ending in _test. Restores the Job and removes the rows and files it creates.
 *   npx tsx scripts/test-job-forms.ts
 */
import { Pool } from 'pg';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import ExcelJS from 'exceljs';
import { wordLike } from '../server/modules/form-library/__tests__/zipFixture';

const BASE = process.env.AE_TEST_BASE || 'http://localhost:5077/technical/api';
const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const CONTAINER = process.env.AE_TEST_SHIP || 'pms-ship-or2';
const DB = process.env.AE_TEST_DB || 'pms_ae_test';
if (!DB.endsWith('_test')) { console.error(`refusing: database '${DB}' is not a *_test database`); process.exit(2); }
const pool = new Pool({ connectionString: `postgres://postgres:admin123@localhost:5432/${DB}` });
const sql = async (q: string, p: any[] = []) => (await pool.query(q, p)).rows;
const shipSql = (q: string): string =>
  execFileSync('docker', ['exec', '-i', CONTAINER, 'su', 'postgres', '-c', 'psql -d pms_arch_ship -tA'], { encoding: 'utf8', input: q + '\n' }).trim();

const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86'; // WK Frontier Pilot
const TAG = `JFT${Date.now().toString(36).toUpperCase()}`;
const OFFICE = { id: 'jft-office', name: 'JFT Office User', role: 'Sail Admin', type: 'Office', rank: 'Technical Superintendent' };
const CREW = { id: 'jft-crew', name: 'JFT Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
type Who = typeof OFFICE;
const headersOf = (who: Who) => ({ 'x-user-id': who.id, 'x-user-name': encodeURIComponent(who.name), 'x-user-role': encodeURIComponent(who.role), 'x-user-type': who.type, 'x-rank': who.rank });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passes = 0; let fails = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : `  → ${JSON.stringify(detail)?.slice(0, 320)}`}`);
  ok ? passes++ : fails++;
};
const hr = (t: string) => console.log(`\n── ${t}`);

async function call(method: string, p: string, body?: unknown, who: Who = OFFICE, base = BASE) {
  const r = await fetch(`${base}${p}`, { method, headers: { ...headersOf(who), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
async function upload(p: string, fields: Record<string, string>, file?: { name: string; buffer: Buffer }) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (file) fd.append('file', new Blob([file.buffer]), file.name);
  const r = await fetch(`${BASE}${p}`, { method: 'POST', headers: headersOf(OFFICE), body: fd });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
async function bytes(p: string, who: Who = OFFICE, base = BASE) {
  const r = await fetch(`${base}${p}`, { headers: headersOf(who) });
  return { status: r.status, buffer: Buffer.from(await r.arrayBuffer()), disposition: r.headers.get('content-disposition') };
}
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const codeOf = (r: { json: any }) => r.json?.details?.code ?? r.json?.code ?? null;
const syncShip = async () => {
  for (let i = 0; i < 4; i++) {
    const r = await call('POST', '/sync/trigger', { vesselId: V }, OFFICE, SHIP);
    if (r.json?.success && !r.json.remainingPush && !r.json.remainingPull && !r.json.remainingFilePull) return r.json;
    await sleep(1500);
  }
  return null;
};

let job: any = null; let jobBackup: any = null;
const FILES_DIR = process.env.AE_TEST_FORM_FILES_DIR || path.resolve(process.cwd(), '.private', 'form-files');

(async () => {
  hr('0. fixture');
  job = (await sql(`SELECT j.juuid, j.job_no, j.vessel_id, j.office_reviewer_role_ruids, j.office_reviewer_rule FROM jobs j
    WHERE coalesce(j.is_deleted,false)=false AND coalesce(j.data_scope,'vessel')='vessel' AND j.vessel_id=$1 AND j.job_no IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM job_form_requirements r WHERE r.job_id=j.juuid AND r.is_deleted=false)
    ORDER BY j.juuid LIMIT 1`, [V]))[0];
  check('found a vessel Job without forms on the pilot vessel', !!job);
  if (!job) return;
  jobBackup = { roles: job.office_reviewer_role_ruids, rule: job.office_reviewer_rule };
  await sql(`UPDATE jobs SET office_reviewer_role_ruids='[]'::jsonb WHERE juuid=$1`, [job.juuid]);
  const shoreRole = (await sql(`SELECT ruid FROM admn_role_master WHERE is_active=true AND coalesce(is_deleted,false)=false AND roletype<>'Ship' ORDER BY assigned_role LIMIT 1`))[0];
  console.log(`   Job ${job.job_no} (${job.juuid})`);
  // An earlier run removes its office rows directly, so the throwaway vessel can still hold that run's rows for this Job.
  try { shipSql(`DELETE FROM job_form_requirements WHERE job_id='${job.juuid}'`); } catch { /* no vessel container */ }

  const word0 = wordLike(`${TAG} permit rev 0`); const word1 = wordLike(`${TAG} permit rev 1`);
  const wb = new ExcelJS.Workbook(); wb.addWorksheet('Readings').addRow(['Time', 'O2 %']);
  const excel0 = Buffer.from(await wb.xlsx.writeBuffer());
  const fSafety = await upload('/form-library/forms', { formId: `${TAG}-HWP`, formName: `${TAG} Hot Work Permit`, category: 'safety' }, { name: 'permit.docx', buffer: word0 });
  const fOper = await upload('/form-library/forms', { formId: `${TAG}-GAS`, formName: `${TAG} Gas Readings`, category: 'operational' }, { name: 'gas.xlsx', buffer: excel0 });
  const fNoFile = await upload('/form-library/forms', { formId: `${TAG}-NOF`, formName: `${TAG} No File`, category: 'safety' });
  check('three Forms Master forms created (two with a file, one without)', fSafety.status === 201 && fOper.status === 201 && fNoFile.status === 201, [fSafety.status, fOper.status, fNoFile.status]);
  const hwp = fSafety.json.fluuid; const gas = fOper.json.fluuid; const nof = fNoFile.json.fluuid;
  const J = `/jobs/${job.juuid}/form-requirements`;

  hr('1. a Job starts without forms');
  const l0 = await call('GET', J);
  check('both sections are empty and the Office user can edit', l0.status === 200 && l0.json?.safety?.length === 0 && l0.json?.operational?.length === 0 && l0.json?.canEdit === true, l0.json ?? l0.text.slice(0, 200));
  check('Office Approval is blocked with a reason while the Job has no Office Reviewer', typeof l0.json?.officeApprovalBlockedReason === 'string' && /Office Reviewer/.test(l0.json.officeApprovalBlockedReason), l0.json?.officeApprovalBlockedReason);

  hr('2. refusals');
  const noLevel = await call('POST', J, { items: [{ formUuid: hwp }] });
  check('a form without a level is refused (400)', noLevel.status === 400, noLevel.json);
  const badLevel = await call('POST', J, { items: [{ formUuid: hwp, whenNeeded: 'sometimes' }] });
  check('an unknown level is refused (400)', badLevel.status === 400);
  const noFile = await call('POST', J, { items: [{ formUuid: nof, whenNeeded: 'optional' }] });
  check('a form that has no file yet is refused', noFile.status === 400 && codeOf(noFile) === 'FORM_HAS_NO_FILE', noFile.json);
  const noReviewer = await call('POST', J, { items: [{ formUuid: hwp, whenNeeded: 'office_approval' }] });
  check('Office Approval without an Office Reviewer on the Job is refused', noReviewer.status === 400 && codeOf(noReviewer) === 'OFFICE_REVIEWER_REQUIRED', noReviewer.json);
  const mixed = await call('POST', J, { items: [{ formUuid: gas, whenNeeded: 'optional' }, { formUuid: hwp, whenNeeded: 'office_approval' }] });
  check('one bad form in a request refuses the whole request', mixed.status === 400);
  const unknown = await call('POST', J, { items: [{ formUuid: '00000000-0000-4000-8000-000000000000', whenNeeded: 'optional' }] });
  check('an unknown form is refused (404)', unknown.status === 404);
  check('nothing was written by the refused requests', (await sql(`SELECT count(*)::int n FROM job_form_requirements WHERE job_id=$1`, [job.juuid]))[0].n === 0);

  hr('3. add forms');
  const add = await call('POST', J, { items: [{ formUuid: hwp, whenNeeded: 'attach_before_start' }, { formUuid: gas, whenNeeded: 'optional' }] });
  check('two forms added in one request (201)', add.status === 201, add.json ?? add.text.slice(0, 300));
  const s1 = add.json?.safety?.[0]; const o1 = add.json?.operational?.[0];
  check('the safety form is in the safety section, the operational form in the operational section, each numbered 1',
    add.json?.safety?.length === 1 && add.json?.operational?.length === 1 && s1?.formId === `${TAG}-HWP` && o1?.formId === `${TAG}-GAS` && s1?.position === 1 && o1?.position === 1, add.json);
  check('the level and its label are stored', s1?.whenNeeded === 'attach_before_start' && s1?.whenNeededLabel === 'Attach Before Starting Work' && o1?.whenNeeded === 'optional');
  check('the Job copy is named <Job ID>_<Form Name> and comes from Rev 0', s1?.fileName === `${job.job_no}_${TAG} Hot Work Permit.docx`.replace(/[^A-Za-z0-9.\-_]/g, '_') && s1?.sourceRevisionNo === 0 && o1?.fileName.endsWith('.xlsx'), [s1?.fileName, o1?.fileName]);
  const d1 = await bytes(`/job-form-requirements/${s1.jfruuid}/download`);
  check('the Job copy downloads with the same content as the Forms Master file', d1.status === 200 && sha(d1.buffer) === sha(word0) && s1.fileAvailable === true);
  const rows1 = await sql(`SELECT r.file_key, r.sha256, r.vessel_id, v.file_key lib_key FROM job_form_requirements r
    JOIN pms_form_library_revisions v ON v.form_uuid=r.form_uuid AND v.is_current WHERE r.jfruuid=$1`, [s1.jfruuid]);
  check('the Job has its OWN stored file (not the Forms Master file) on the Job vessel', rows1[0]?.file_key !== rows1[0]?.lib_key && rows1[0]?.file_key.startsWith(`jobs/${V}/`) && rows1[0]?.vessel_id === V && rows1[0]?.sha256 === sha(word0), rows1[0]);
  check('the file is queued for the vessel', (await sql(`SELECT count(*)::int n FROM sync_file_queue WHERE table_name='job_form_requirements' AND file_key=$1 AND vessel_id=$2`, [rows1[0].file_key, V]))[0].n === 1);

  hr('4. once per Job; Configure');
  const dup = await call('POST', J, { items: [{ formUuid: hwp, whenNeeded: 'optional' }] });
  check('the same form cannot be added twice (409)', dup.status === 409 && codeOf(dup) === 'JOB_FORM_ALREADY_ADDED', dup.json);
  const cfgBad = await call('PUT', `${J}/${s1.jfruuid}`, { whenNeeded: 'office_approval' });
  check('Configure to Office Approval is refused while the Job has no Office Reviewer', cfgBad.status === 400 && codeOf(cfgBad) === 'OFFICE_REVIEWER_REQUIRED', cfgBad.json);
  const cfg = await call('PUT', `${J}/${s1.jfruuid}`, { whenNeeded: 'attach_before_submit' });
  check('Configure changes the level', cfg.status === 200 && cfg.json?.safety?.[0]?.whenNeeded === 'attach_before_submit', cfg.json?.safety);
  if (shoreRole) {
    await sql(`UPDATE jobs SET office_reviewer_role_ruids=$2::jsonb WHERE juuid=$1`, [job.juuid, JSON.stringify([shoreRole.ruid])]);
    // Since Stage 5 the level also needs the company's WO Form Approval workflow.
    await sql(`DELETE FROM apprv_workflows WHERE label LIKE 'JFT%'`); await sql(`DELETE FROM apprv_scope_settings WHERE module_id='technical' AND screen_id='pms-wo-form-approval'`);
    const noWorkflow = await call('PUT', `${J}/${s1.jfruuid}`, { whenNeeded: 'office_approval' });
    check('with a reviewer but without WO Form Approval set up, Office Approval is still refused', noWorkflow.status === 400 && codeOf(noWorkflow) === 'FORM_APPROVAL_NOT_SET_UP', noWorkflow.json);
    const wf = await call('POST', '/approval-engine/workflows', {
      scope: { moduleId: 'technical', screenId: 'pms-wo-form-approval', actionId: '' }, classification: 'Form Approval', mode: 'simple', label: `JFT ${TAG} chain`,
      nodes: [{ key: 'step-1', type: 'approval-step', label: 'Form approval', ordinal: 0, quorum: { rule: 'all' }, slots: [{ roleId: 'job:office-reviewers', roleLabel: "Job's Office Reviewers" }] },
        { key: 'end', type: 'end', label: 'End', ordinal: 1 }],
      edges: [{ from: 'step-1', to: 'end' }] });
    check('WO Form Approval workflow set up', wf.status === 201, wf.json ?? wf.text.slice(0, 200));
    const l1 = await call('GET', J);
    const cfgOk = await call('PUT', `${J}/${s1.jfruuid}`, { whenNeeded: 'office_approval' });
    check('with an Office Reviewer on the Job, Office Approval is offered and accepted', l1.json?.officeApprovalBlockedReason === null && cfgOk.status === 200 && cfgOk.json?.safety?.[0]?.whenNeeded === 'office_approval', [l1.json?.officeApprovalBlockedReason, cfgOk.json?.safety]);
    const dropReviewer = await call('PATCH', `/jobs/${job.juuid}`, { officeReviewerRoleRuids: [] });
    const still = (await sql(`SELECT jsonb_array_length(office_reviewer_role_ruids) n FROM jobs WHERE juuid=$1`, [job.juuid]))[0].n;
    check('the last Office Reviewer cannot be removed while a form needs office approval', dropReviewer.status === 400 && codeOf(dropReviewer) === 'OFFICE_REVIEWER_NEEDED_BY_FORM' && still === 1, [dropReviewer.status, dropReviewer.json, still]);
  } else check('a shore role exists for the Office Reviewer check', false);
  const cfgWrong = await call('PUT', `/jobs/${job.juuid}/form-requirements/00000000-0000-4000-8000-000000000000`, { whenNeeded: 'optional' });
  check('Configure of a form that is not on the Job is 404', cfgWrong.status === 404);

  hr('5. Forms Master sees the use');
  const det = await call('GET', `/form-library/forms/${hwp}`);
  check('the form shows that one Job uses it', det.json?.jobCount === 1, det.json?.jobCount);
  const links = await call('GET', `/form-library/forms/${hwp}/jobs?vesselId=${V}`);
  check('Job link lists the Job with its number and title', links.status === 200 && links.json?.length === 1 && links.json[0].juuid === job.juuid && links.json[0].jobNo === job.job_no, links.json);
  const linksNoVessel = await call('GET', `/form-library/forms/${hwp}/jobs`);
  check('Job link needs a vessel (400)', linksNoVessel.status === 400);
  const idChange = await call('PUT', `/form-library/forms/${hwp}`, { formId: `${TAG}-HWP2`, formName: `${TAG} Hot Work Permit`, category: 'safety', groupUuid: null });
  check('the Form ID is locked while a Job uses the form (409)', idChange.status === 409 && codeOf(idChange) === 'FORM_ID_LOCKED', idChange.json);
  const delUsed = await call('DELETE', `/form-library/forms/${hwp}`);
  check('Delete is refused while a Job uses the form (409)', delUsed.status === 409 && codeOf(delUsed) === 'FORM_IN_USE', delUsed.json);
  const rename = await call('PUT', `/form-library/forms/${hwp}`, { formId: `${TAG}-HWP`, formName: `${TAG} Hot Work Permit (renamed)`, category: 'safety', groupUuid: null });
  check('the Form Name can still be changed, and the Job shows the new name', rename.status === 200 && (await call('GET', J)).json?.safety?.[0]?.formName === `${TAG} Hot Work Permit (renamed)`, rename.json);

  hr('6. a new Forms Master revision replaces the Job copy');
  const oldKey = rows1[0].file_key;
  const rev = await upload(`/form-library/forms/${hwp}/revisions`, {}, { name: 'permit.docx', buffer: word1 });
  check('the upload reports one Job copy updated', rev.status === 201 && rev.json?.jobCopies?.updated === 1 && rev.json?.jobCopies?.failed === 0, rev.json?.jobCopies);
  const l2 = (await call('GET', J)).json;
  const row2 = (await sql(`SELECT file_key, sha256, source_revision_no FROM job_form_requirements WHERE jfruuid=$1`, [s1.jfruuid]))[0];
  check('the Job copy now comes from Rev 1 under a new stored file', l2?.safety?.[0]?.sourceRevisionNo === 1 && row2.file_key !== oldKey && row2.sha256 === sha(word1), row2);
  const d2 = await bytes(`/job-form-requirements/${s1.jfruuid}/download`);
  check('the Job copy downloads with the new content', d2.status === 200 && sha(d2.buffer) === sha(word1));
  check('the earlier Job file is kept on the server (never overwritten)', fs.existsSync(path.join(FILES_DIR, oldKey)) && sha(fs.readFileSync(path.join(FILES_DIR, oldKey))) === sha(word0));
  check('the level set on the Job is unchanged by the new revision', l2?.safety?.[0]?.whenNeeded === (shoreRole ? 'office_approval' : 'attach_before_submit'));
  check('the other form of the Job is untouched', l2?.operational?.[0]?.sourceRevisionNo === 0);
  check('the new file is queued for the vessel', (await sql(`SELECT count(*)::int n FROM sync_file_queue WHERE table_name='job_form_requirements' AND file_key=$1`, [row2.file_key]))[0].n === 1);

  // ── vessel, part 1 (before the removal test) ──
  let shipReady = false;
  try {
    const probe = await call('GET', J, undefined, OFFICE, SHIP);
    shipReady = probe.status !== 404 || probe.json?.error !== 'API route not found';
  } catch { /* no vessel instance */ }
  if (!shipReady) console.log('\n   (vessel sections skipped, NOT PROVEN: no vessel instance built from this tree answers at AE_TEST_SHIP_BASE)');
  else {
    hr('S1. the forms reach the vessel by sync');
    const synced = await syncShip();
    check('sync completes with nothing left to pull', !!synced, synced);
    const sl = await call('GET', J, undefined, CREW, SHIP);
    check('the vessel shows both forms with their levels', sl.status === 200 && sl.json?.safety?.[0]?.formId === `${TAG}-HWP` && sl.json?.operational?.[0]?.formId === `${TAG}-GAS`
      && sl.json.safety[0].whenNeeded === l2.safety[0].whenNeeded, sl.json ?? sl.text.slice(0, 200));
    check('the vessel cannot edit the forms of a Job', sl.json?.canEdit === false);
    check('the vessel has the file of each form', sl.json?.safety?.[0]?.fileAvailable === true && sl.json?.operational?.[0]?.fileAvailable === true, [sl.json?.safety?.[0], sl.json?.operational?.[0]]);
    const sd = await bytes(`/job-form-requirements/${s1.jfruuid}/download`, CREW, SHIP);
    check('the file downloaded on the vessel is the current revision, byte for byte', sd.status === 200 && sha(sd.buffer) === sha(word1), sd.status);
    const sx = await bytes(`/job-form-requirements/${o1.jfruuid}/download`, CREW, SHIP);
    check('the Excel form arrives intact too', sx.status === 200 && sha(sx.buffer) === sha(excel0), sx.status);

    hr('S2. the vessel is read-only');
    const sAdd = await call('POST', J, { items: [{ formUuid: gas, whenNeeded: 'optional' }] }, OFFICE, SHIP);
    const sCfg = await call('PUT', `${J}/${s1.jfruuid}`, { whenNeeded: 'optional' }, OFFICE, SHIP);
    const sDel = await call('DELETE', `${J}/${s1.jfruuid}`, undefined, OFFICE, SHIP);
    check('add, configure and remove are refused on the vessel (403)', sAdd.status === 403 && sCfg.status === 403 && sDel.status === 403 && codeOf(sAdd) === 'JOB_FORMS_OFFICE_ONLY', [sAdd.status, sCfg.status, sDel.status]);
    const sFm = await call('GET', '/form-library/forms', undefined, OFFICE, SHIP);
    check('the vessel has no Forms Master (403)', sFm.status === 403 && codeOf(sFm) === 'FORMS_MASTER_OFFICE_ONLY', sFm.status);
    check('the vessel database has no Forms Master rows', shipSql(`SELECT count(*) FROM pms_form_library`) === '0');
  }

  hr('7. Remove takes the form off this Job only');
  const rm = await call('DELETE', `${J}/${o1.jfruuid}`);
  check('the operational form is removed from the Job', rm.status === 200 && rm.json?.operational?.length === 0 && rm.json?.safety?.length === 1, rm.json);
  check('it is a soft removal and the Forms Master form is untouched', (await sql(`SELECT is_deleted FROM job_form_requirements WHERE jfruuid=$1`, [o1.jfruuid]))[0].is_deleted === true
    && (await call('GET', `/form-library/forms/${gas}`)).json?.jobCount === 0);
  check('the removed form can no longer be downloaded from the Job', (await bytes(`/job-form-requirements/${o1.jfruuid}/download`)).status === 404);
  const readd = await call('POST', J, { items: [{ formUuid: gas, whenNeeded: 'attach_before_submit' }] });
  check('the form can be added again', readd.status === 201 && readd.json?.operational?.length === 1 && readd.json.operational[0].jfruuid !== o1.jfruuid, readd.json?.operational);
  const delFree = await call('DELETE', `/form-library/forms/${nof}`);
  check('a Forms Master form that no Job uses can still be deleted', delFree.status === 200);

  hr('8. who may write');
  const crewAdd = await call('POST', J, { items: [{ formUuid: nof, whenNeeded: 'optional' }] }, CREW);
  const crewCfg = await call('PUT', `${J}/${s1.jfruuid}`, { whenNeeded: 'optional' }, CREW);
  const crewDel = await call('DELETE', `${J}/${s1.jfruuid}`, undefined, CREW);
  check('a vessel user cannot add, configure or remove on the office installation (403)', crewAdd.status === 403 && crewCfg.status === 403 && crewDel.status === 403, [crewAdd.status, crewCfg.status, crewDel.status]);
  const crewList = await call('GET', J, undefined, CREW);
  check('a vessel user can read the forms of the Job but not edit', crewList.status === 200 && crewList.json?.canEdit === false);
  const fleetJob = (await sql(`SELECT juuid FROM jobs WHERE coalesce(is_deleted,false)=false AND data_scope='fleet' LIMIT 1`))[0];
  if (fleetJob) {
    const fl = await call('POST', `/jobs/${fleetJob.juuid}/form-requirements`, { items: [{ formUuid: gas, whenNeeded: 'optional' }] });
    check('forms cannot be added to a Fleet Job (400)', fl.status === 400, fl.json);
  } else console.log('   (skipped: no Fleet Job in this database)');

  if (shipReady) {
    hr('S3. removal and re-adding reach the vessel');
    check('sync completes', !!(await syncShip()));
    const sl2 = await call('GET', J, undefined, CREW, SHIP);
    check('the vessel shows the re-added form and not the removed row', sl2.json?.operational?.length === 1 && sl2.json.operational[0].jfruuid === readd.json.operational[0].jfruuid
      && sl2.json.operational[0].whenNeeded === 'attach_before_submit' && sl2.json.operational[0].fileAvailable === true, sl2.json?.operational);
    check('the removed row is marked removed on the vessel', shipSql(`SELECT is_deleted FROM job_form_requirements WHERE jfruuid='${o1.jfruuid}'`) === 't');

    hr('S4. a later revision reaches the vessel');
    const word2 = wordLike(`${TAG} permit rev 2`);
    const rev2 = await upload(`/form-library/forms/${hwp}/revisions`, {}, { name: 'permit.docx', buffer: word2 });
    check('Rev 2 uploaded in the office, Job copy updated', rev2.status === 201 && rev2.json?.jobCopies?.updated === 1);
    check('sync completes', !!(await syncShip()));
    const sd2 = await bytes(`/job-form-requirements/${s1.jfruuid}/download`, CREW, SHIP);
    const sl3 = await call('GET', J, undefined, CREW, SHIP);
    check('the vessel now has Rev 2 of the Job copy, byte for byte', sd2.status === 200 && sha(sd2.buffer) === sha(word2) && sl3.json?.safety?.[0]?.sourceRevisionNo === 2, [sd2.status, sl3.json?.safety?.[0]]);
    check('no sync conflicts were raised', shipSql(`SELECT count(*) FROM sync_conflicts WHERE table_name='job_form_requirements'`) === '0');
  }
})()
  .catch((e) => { console.error('ERROR', e); fails++; })
  .finally(async () => {
    try {
      await sql(`DELETE FROM apprv_workflows WHERE label LIKE 'JFT%'`); await sql(`DELETE FROM apprv_scope_settings WHERE module_id='technical' AND screen_id='pms-wo-form-approval'`);
      if (job && jobBackup) await sql(`UPDATE jobs SET office_reviewer_role_ruids=$2::jsonb, office_reviewer_rule=$3 WHERE juuid=$1`, [job.juuid, JSON.stringify(jobBackup.roles ?? []), jobBackup.rule ?? 'any']);
      const forms = (await sql(`SELECT fluuid FROM pms_form_library WHERE form_id ILIKE $1`, [`${TAG}%`])).map((f: any) => f.fluuid);
      const reqs = forms.length ? await sql(`SELECT jfruuid, file_key FROM job_form_requirements WHERE form_uuid = ANY($1::text[])`, [forms]) : [];
      const reqIds = reqs.map((r: any) => r.jfruuid);
      const libFiles = forms.length ? await sql(`SELECT file_key FROM pms_form_library_revisions WHERE form_uuid = ANY($1::text[])`, [forms]) : [];
      // The office rows are removed directly: tell the vessel through the normal route first (soft removal + sync is
      // covered above); what remains on the throwaway vessel is harmless test data.
      if (reqIds.length) {
        await sql(`DELETE FROM sync_file_queue WHERE table_name='job_form_requirements' AND row_uuid = ANY($1::text[])`, [reqIds]);
        await sql(`DELETE FROM sync_field_log WHERE table_name='job_form_requirements' AND row_uuid = ANY($1::text[])`, [reqIds]);
        await sql(`DELETE FROM job_form_requirements WHERE jfruuid = ANY($1::text[])`, [reqIds]);
      }
      if (forms.length) await sql(`DELETE FROM pms_form_library_revisions WHERE form_uuid = ANY($1::text[])`, [forms]);
      await sql(`DELETE FROM pms_form_library WHERE form_id ILIKE $1`, [`${TAG}%`]);
      let removed = 0;
      for (const f of libFiles) { try { fs.unlinkSync(path.join(FILES_DIR, f.file_key)); removed++; } catch { /* absent */ } }
      for (const id of forms) { try { fs.rmdirSync(path.join(FILES_DIR, 'library', id)); } catch { /* absent */ } }
      if (job) { try { fs.rmSync(path.join(FILES_DIR, 'jobs', V, job.juuid), { recursive: true, force: true }); removed++; } catch { /* absent */ } }
      console.log(`\n   cleaned: ${forms.length} forms, ${reqIds.length} Job form rows, files removed; Job restored`);
    } catch (e) { console.error('CLEANUP FAILED', e); fails++; }
    console.log(`\n${fails === 0 ? 'ALL PASS — ' : ''}${passes} passed, ${fails} failed`);
    await pool.end();
    process.exit(fails ? 1 : 0);
  });
