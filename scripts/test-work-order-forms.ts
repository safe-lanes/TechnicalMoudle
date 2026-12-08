/**
 * Regression harness — Forms on the Work Order (Work Order section B1, mig 200), Stage 3.
 * Needs the office + vessel pair built from this tree:
 *   office AE_TEST_BASE (default :5077, DB pms_ae_test, file scanner configured, SYNC_API_KEY = the vessel's key)
 *   vessel AE_TEST_SHIP_BASE (default :5177), container AE_TEST_SHIP (default pms-ship-or3)
 *
 *   1  a Work Order generated on the vessel takes its own form list from the Job; a later Job change does not reach it
 *   2  Blank: the blank form is the Job's current copy, named <Work Order ID>_<Form ID>; a Blank form cannot be completed
 *   3  Draft: an uploaded form is a Draft; only the same kind of file; every save is kept; the lock stays closed
 *   4  locks: recording the work and submitting are refused by the server until the required forms are completed
 *   5  Completed: no more saves; Reopen for editing; Discard draft needs a reason; Save as new copy
 *   6  the office: sees the forms read-only; gets only the completed version, byte for byte; never a draft
 *   7  a new Forms Master revision reaches only forms that are still Blank
 *   8  after submission the forms are locked; sent back for correction they can be reopened
 * Refuses an office DB not ending in _test. The vessel is a throwaway container.
 *   npx tsx scripts/test-work-order-forms.ts
 */
import { Pool } from 'pg';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import ExcelJS from 'exceljs';
import { wordLike } from '../server/modules/form-library/__tests__/zipFixture';

const SHORE = process.env.AE_TEST_BASE || 'http://localhost:5077/technical/api';
const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const CONTAINER = process.env.AE_TEST_SHIP || 'pms-ship-or3';
const DB = process.env.AE_TEST_DB || 'pms_ae_test';
if (!DB.endsWith('_test')) { console.error(`refusing: database '${DB}' is not a *_test database`); process.exit(2); }
const pool = new Pool({ connectionString: `postgres://postgres:admin123@localhost:5432/${DB}` });
const shoreSql = async (q: string, p: any[] = []) => (await pool.query(q, p)).rows;
const shipSql = (q: string): string =>
  execFileSync('docker', ['exec', '-i', CONTAINER, 'su', 'postgres', '-c', 'psql -d pms_arch_ship -tA'], { encoding: 'utf8', input: q + '\n' }).trim();

const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86'; // WK Frontier Pilot
const TAG = `WFT${Date.now().toString(36).toUpperCase()}`;
const OFFICE = { id: 'wft-office', name: 'WFT Office User', role: 'Sail Admin', type: 'Office', rank: 'Technical Superintendent' };
const CE = { id: 'wft-ce', name: 'WFT Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
const THIRD = { id: 'wft-3e', name: 'WFT Third Engineer', role: 'Vessel User', type: 'Ship', rank: 'Third Engineer' };
type Who = typeof OFFICE;
const headersOf = (who: Who) => ({ 'x-user-id': who.id, 'x-user-name': encodeURIComponent(who.name), 'x-user-role': encodeURIComponent(who.role), 'x-user-type': who.type, 'x-rank': who.rank });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passes = 0; let fails = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : `  → ${JSON.stringify(detail)?.slice(0, 360)}`}`);
  ok ? passes++ : fails++;
};
const hr = (t: string) => console.log(`\n── ${t}`);

async function call(base: string, method: string, p: string, body: unknown, who: Who) {
  const r = await fetch(`${base}${p}`, { method, headers: { ...headersOf(who), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
async function upload(base: string, p: string, fields: Record<string, string>, file: { name: string; buffer: Buffer } | undefined, who: Who) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (file) fd.append('file', new Blob([file.buffer]), file.name);
  const r = await fetch(`${base}${p}`, { method: 'POST', headers: headersOf(who), body: fd });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
async function bytes(base: string, p: string, who: Who) {
  const r = await fetch(`${base}${p}`, { headers: headersOf(who) });
  return { status: r.status, buffer: Buffer.from(await r.arrayBuffer()), disposition: r.headers.get('content-disposition') };
}
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const codeOf = (r: { json: any }) => r.json?.details?.code ?? r.json?.code ?? null;
const syncShip = async () => {
  for (let i = 0; i < 5; i++) {
    const r = await call(SHIP, 'POST', '/sync/trigger', { vesselId: V }, OFFICE);
    if (r.json?.success && !r.json.remainingPush && !r.json.remainingPull && !r.json.remainingFilePull) return r.json;
    await sleep(1500);
  }
  return null;
};
const formsOf = async (base: string, wo: string, who: Who) => (await call(base, 'GET', `/work-orders/${wo}/forms`, undefined, who)).json;
const byId = (list: any, formId: string, copyNo = 1) => [...(list?.safety ?? []), ...(list?.operational ?? [])].find((f: any) => f.formId === formId && f.copyNo === copyNo);

let job: any = null; let hidden: string[] = [];

(async () => {
  hr('0. fixture: a Job with three forms, synced to the vessel');
  // Every Calendar Job of the pilot vessel can already have an open work order (one per Job cycle): hide them on both
  // sides during the run so the vessel can generate a fresh one, and restore them at the end.
  job = (await shoreSql(`SELECT j.juuid, j.job_no FROM jobs j WHERE coalesce(j.is_deleted,false)=false AND coalesce(j.data_scope,'vessel')='vessel'
      AND j.vessel_id=$1 AND j.maintenance_basis='Calendar' AND j.job_no IS NOT NULL AND coalesce(j.is_active,true)=true
      AND NOT EXISTS (SELECT 1 FROM job_form_requirements r WHERE r.job_id=j.juuid AND r.is_deleted=false)
    ORDER BY j.juuid DESC LIMIT 1`, [V]))[0];
  check('found a Calendar vessel Job without forms', !!job);
  if (!job) return;
  console.log(`   Job ${job.job_no} (${job.juuid})`);
  try { shipSql(`DELETE FROM job_form_requirements WHERE job_id='${job.juuid}'`); } catch { /* fresh vessel */ }
  hidden = (await shoreSql(`SELECT wouuid FROM work_orders WHERE job_id=$1 AND coalesce(is_deleted,false)=false`, [job.juuid])).map((r: any) => r.wouuid);
  await shoreSql(`UPDATE work_orders SET is_deleted=true WHERE job_id=$1 AND coalesce(is_deleted,false)=false`, [job.juuid]);
  shipSql(`UPDATE work_orders SET is_deleted=true WHERE job_id='${job.juuid}' AND coalesce(is_deleted,false)=false`);

  const perm0 = wordLike(`${TAG} permit rev 0`); const perm1 = wordLike(`${TAG} permit rev 1`);
  const check0 = wordLike(`${TAG} checklist rev 0`);
  const wb = new ExcelJS.Workbook(); wb.addWorksheet('Readings').addRow(['Time', 'O2 %']);
  const gas0 = Buffer.from(await wb.xlsx.writeBuffer());
  const mk = async (id: string, name: string, category: string, file: { name: string; buffer: Buffer }) =>
    (await upload(SHORE, '/form-library/forms', { formId: `${TAG}-${id}`, formName: `${TAG} ${name}`, category }, file, OFFICE)).json;
  const fPermit = await mk('PERMIT', 'Work Permit', 'safety', { name: 'permit.docx', buffer: perm0 });
  const fCheck = await mk('CHECK', 'Completion Checklist', 'operational', { name: 'check.docx', buffer: check0 });
  const fGas = await mk('GAS', 'Gas Readings', 'operational', { name: 'gas.xlsx', buffer: gas0 });
  const J = `/jobs/${job.juuid}/form-requirements`;
  const added = await call(SHORE, 'POST', J, { items: [
    { formUuid: fPermit.fluuid, whenNeeded: 'attach_before_start' },
    { formUuid: fCheck.fluuid, whenNeeded: 'attach_before_submit' },
    { formUuid: fGas.fluuid, whenNeeded: 'optional' }] }, OFFICE);
  check('three forms on the Job (before start, before submit, optional)', added.status === 201 && added.json?.safety?.length === 1 && added.json?.operational?.length === 2, added.json ?? added.text.slice(0, 300));
  check('synced to the vessel', !!(await syncShip()));
  const P = `${TAG}-PERMIT`; const C = `${TAG}-CHECK`; const G = `${TAG}-GAS`;

  hr('1. a Work Order generated on the vessel takes its own form list');
  const gen = await call(SHIP, 'POST', `/jobs/${job.juuid}/generate-wo`, { reason: 'Planning' }, CE);
  const wo = (shipSql(`SELECT wouuid||'|'||coalesce(work_order_no,'')||'|'||status FROM work_orders WHERE job_id='${job.juuid}' AND coalesce(is_deleted,false)=false ORDER BY created_at DESC LIMIT 1`) || '').split('|');
  const WO = wo[0]; const WONO = wo[1];
  check('work order generated on the vessel', gen.status < 300 && !!WO, { status: gen.status, body: gen.json ?? gen.text.slice(0, 200) });
  if (!WO) return;
  console.log(`   Work order ${WONO} (${WO})`);
  let list = await formsOf(SHIP, WO, CE);
  check('the work order has the three forms, in the Job sections, all Blank', list?.safety?.length === 1 && list?.operational?.length === 2
    && [P, C, G].every((id) => byId(list, id)?.state === 'blank'), list);
  check('levels are copied from the Job; required forms are marked', byId(list, P)?.whenNeeded === 'attach_before_start' && byId(list, P)?.required === true
    && byId(list, C)?.whenNeeded === 'attach_before_submit' && byId(list, G)?.required === false);
  check('the forms can be edited on the vessel', list?.editableHere === true && byId(list, P)?.can?.upload === true && byId(list, P)?.can?.complete === false);
  check('recording the work is locked and submission is blocked, with reasons', list?.gate?.workAllowed === false && /before-work forms/.test(list.gate.workLockReason ?? '')
    && list.gate.submitAllowed === false && list.gate.submitBlockReasons.length === 2, list?.gate);
  const rm = await call(SHORE, 'DELETE', `${J}/${added.json.operational.find((f: any) => f.formId === G).jfruuid}`, undefined, OFFICE);
  await syncShip();
  list = await formsOf(SHIP, WO, CE);
  check('removing a form from the Job later does not change the work order already generated', rm.status === 200 && !!byId(list, G) && list.operational.length === 2);

  hr('2. Blank');
  const pId = byId(list, P).wofuuid; const cId = byId(list, C).wofuuid; const gId = byId(list, G).wofuuid;
  const blank = await bytes(SHIP, `/work-order-forms/${pId}/download`, THIRD);
  check('the blank form downloads as the Job copy, named <Work Order ID>_<Form ID>', blank.status === 200 && sha(blank.buffer) === sha(perm0)
    && (blank.disposition ?? '').includes(`_${P}.docx`), blank.disposition);
  const cBlank = await call(SHIP, 'POST', `/work-order-forms/${pId}/complete`, {}, THIRD);
  check('a Blank form cannot be marked as completed', cBlank.status === 400 && codeOf(cBlank) === 'WO_FORM_BLANK', cBlank.json);
  const dBlank = await call(SHIP, 'POST', `/work-order-forms/${pId}/discard`, { reason: 'nothing to discard' }, THIRD);
  check('a Blank form has no draft to discard (409)', dBlank.status === 409, dBlank.json);

  hr('3. Draft');
  const filled1 = wordLike(`${TAG} permit filled 1`); const filled2 = wordLike(`${TAG} permit filled 2`);
  const wrongKind = await upload(SHIP, `/work-order-forms/${pId}/upload`, {}, { name: 'permit.xlsx', buffer: gas0 }, THIRD);
  check('an Excel file is refused for a Word form', wrongKind.status === 400 && codeOf(wrongKind) === 'FORM_FILE_TYPE_CHANGED', wrongKind.json);
  const macro = await upload(SHIP, `/work-order-forms/${pId}/upload`, {}, { name: 'permit.docx', buffer: wordLike('x', { 'word/vbaProject.bin': 'm' }) }, THIRD);
  check('a file with macros is refused', macro.status === 400 && codeOf(macro) === 'FORM_FILE_HAS_MACROS', macro.json);
  const noFile = await upload(SHIP, `/work-order-forms/${pId}/upload`, {}, undefined, THIRD);
  check('an upload without a file is refused', noFile.status === 400);
  const up1 = await upload(SHIP, `/work-order-forms/${pId}/upload`, {}, { name: 'my filled permit.docx', buffer: filled1 }, THIRD);
  let f = byId(up1.json, P);
  check('the uploaded form is a Draft, not completed', up1.status === 201 && f?.state === 'draft' && f?.statusLine === 'Draft, not completed' && f?.satisfied === false, f);
  check('the file is stored under the work order name, not the name the user gave', f?.fileName?.endsWith(`_${P}.docx`) && !/my filled/.test(f?.fileName ?? ''), f?.fileName);
  check('the Draft keeps the lock closed', up1.json?.gate?.workAllowed === false);
  const up2 = await upload(SHIP, `/work-order-forms/${pId}/upload`, {}, { name: 'permit.docx', buffer: filled2 }, CE);
  const cur = await bytes(SHIP, `/work-order-forms/${pId}/download`, THIRD);
  check('a second save replaces the current file', up2.status === 201 && cur.status === 200 && sha(cur.buffer) === sha(filled2));
  const saves = shipSql(`SELECT save_no||':'||sha256||':'||coalesce(saved_by_name,'') FROM work_order_form_saves WHERE work_order_form_uuid='${pId}' ORDER BY save_no`).split('\n');
  check('both saves are kept in the save history with who saved', saves.length === 2 && saves[0].startsWith(`1:${sha(filled1)}`) && saves[1].startsWith(`2:${sha(filled2)}`) && saves[1].endsWith(CE.name), saves);

  hr('4. locks on the work order (server)');
  const draftBody = { draftExecutionData: { workCarriedOut: 'test entry' }, userId: CE.id, performedBy: CE.name };
  const rec0 = await call(SHIP, 'PATCH', `/work-orders/${WO}`, draftBody, CE);
  check('recording the work is refused while the before-work form is not completed', rec0.status === 400 && (rec0.json?.details?.code ?? rec0.json?.code) === 'WO_FORMS_BEFORE_WORK', rec0.json ?? rec0.text.slice(0, 200));
  const sub0 = await call(SHIP, 'PATCH', `/work-orders/${WO}`, { status: 'Pending Approval', completionDateTime: new Date().toISOString() }, CE);
  check('submitting is refused too', sub0.status === 400 && /WO_FORMS_BEFORE_(WORK|SUBMIT)/.test(String(sub0.json?.details?.code ?? sub0.json?.code)), sub0.json ?? sub0.text.slice(0, 200));

  hr('5. Completed, Reopen, Discard, new copy');
  const done = await call(SHIP, 'POST', `/work-order-forms/${pId}/complete`, {}, THIRD);
  f = byId(done.json, P);
  check('Mark form as completed: the form is Completed and counts as attached', done.status === 200 && f?.state === 'completed' && f?.satisfied === true && f?.completedByName === THIRD.name, f);
  check('recording the work is now unlocked; submission still waits for the checklist', done.json?.gate?.workAllowed === true && done.json.gate.submitAllowed === false && done.json.gate.submitBlockReasons.length === 1, done.json?.gate);
  const rec1 = await call(SHIP, 'PATCH', `/work-orders/${WO}`, draftBody, CE);
  check('the server now accepts recording the work', rec1.status === 200, rec1.json ?? rec1.text.slice(0, 200));
  const late = await upload(SHIP, `/work-order-forms/${pId}/upload`, {}, { name: 'permit.docx', buffer: wordLike('late save') }, THIRD);
  check('a save after completion is refused and changes nothing', late.status === 409 && codeOf(late) === 'WO_FORM_COMPLETED' && sha((await bytes(SHIP, `/work-order-forms/${pId}/download`, THIRD)).buffer) === sha(filled2), late.json);
  const again = await call(SHIP, 'POST', `/work-order-forms/${pId}/complete`, {}, THIRD);
  check('completing twice does not create a second version', again.status === 200 && shipSql(`SELECT count(*) FROM work_order_form_versions WHERE work_order_form_uuid='${pId}'`) === '1');
  const reopen = await call(SHIP, 'POST', `/work-order-forms/${pId}/reopen`, {}, CE);
  f = byId(reopen.json, P);
  check('Reopen for editing by another user: back to Draft, the lock closes again', reopen.status === 200 && f?.state === 'draft' && reopen.json?.gate?.workAllowed === false, f);
  const noReason = await call(SHIP, 'POST', `/work-order-forms/${pId}/discard`, { reason: ' ' }, CE);
  check('Discard draft without a reason is refused', noReason.status === 400);
  const disc = await call(SHIP, 'POST', `/work-order-forms/${pId}/discard`, { reason: 'Wrong vessel name entered' }, CE);
  f = byId(disc.json, P);
  check('Discard draft with a reason: the form is Blank again', disc.status === 200 && f?.state === 'blank' && f?.fileName === null, f);
  check('the discarded saves stay in the save history with the reason', shipSql(`SELECT count(*) FROM work_order_form_saves WHERE work_order_form_uuid='${pId}' AND discard_reason='Wrong vessel name entered'`) === '2');
  check('the history lists completed, reopened and discarded with name and position',
    ['completed', 'reopened', 'discarded'].every((e) => f?.history?.some((h: any) => h.event === e && h.actorName && h.actorPosition)), f?.history);
  const filled3 = wordLike(`${TAG} permit final`);
  await upload(SHIP, `/work-order-forms/${pId}/upload`, {}, { name: 'permit.docx', buffer: filled3 }, THIRD);
  const done2 = await call(SHIP, 'POST', `/work-order-forms/${pId}/complete`, {}, THIRD);
  check('filled and completed again: version 2', done2.status === 200 && shipSql(`SELECT max(version_no) FROM work_order_form_versions WHERE work_order_form_uuid='${pId}'`) === '2');
  const copy = await call(SHIP, 'POST', `/work-order-forms/${gId}/copies`, {}, THIRD);
  check('Save as new copy: a second Blank copy of the optional form', copy.status === 201 && byId(copy.json, G, 2)?.state === 'blank' && byId(copy.json, G, 2)?.required === false, copy.json?.operational);
  // 8-Dec-2026 (tester round 1): a copy can be removed again; the first form of the Job cannot.
  const copy3 = await call(SHIP, 'POST', `/work-order-forms/${gId}/copies`, {}, THIRD);
  const c3 = byId(copy3.json, G, 3);
  check('a third copy is added and offers "Remove this copy"; the first form does not', copy3.status === 201 && c3?.can?.removeCopy === true && byId(copy3.json, G, 1)?.can?.removeCopy === false, [c3?.can, byId(copy3.json, G, 1)?.can]);
  const rmFirst = await call(SHIP, 'POST', `/work-order-forms/${gId}/remove-copy`, {}, THIRD);
  check('removing the first form of the Job is refused', rmFirst.status === 409 && (rmFirst.json?.details?.code ?? rmFirst.json?.code) === 'WO_FORM_NOT_A_COPY', rmFirst.json);
  const rmCopy = await call(SHIP, 'POST', `/work-order-forms/${c3?.wofuuid}/remove-copy`, {}, THIRD);
  check('the third copy is removed; copy 2 stays', rmCopy.status === 200 && !byId(rmCopy.json, G, 3) && !!byId(rmCopy.json, G, 2), rmCopy.json?.operational);
  check('the removed copy is kept as removed with its history', shipSql(`SELECT is_deleted::text || '|' || (SELECT count(*) FROM work_order_form_events e WHERE e.work_order_form_uuid=f.wofuuid AND e.event='copy_removed') FROM work_order_forms f WHERE wofuuid='${c3?.wofuuid}'`) === 'true|1');
  check('a filled form shows who edited it last', typeof byId(rmCopy.json, P)?.lastSaved?.byName === 'string' && !!byId(rmCopy.json, P)?.lastSaved?.at, byId(rmCopy.json, P)?.lastSaved);

  hr('6. the office');
  const checkDraft = wordLike(`${TAG} checklist draft`);
  await upload(SHIP, `/work-order-forms/${cId}/upload`, {}, { name: 'check.docx', buffer: checkDraft }, THIRD); // stays a Draft
  check('sync completes', !!(await syncShip()));
  const off = await formsOf(SHORE, WO, OFFICE);
  check('the office sees the three forms and the copy, read-only', off?.editableHere === false && !!byId(off, P) && !!byId(off, C) && !!byId(off, G, 2)
    && byId(off, P).can.upload === false && byId(off, P).can.reopen === false && /filled on the vessel/.test(byId(off, P).lockedReason ?? ''), off);
  check('the office shows the completed form as Completed and the other as Draft', byId(off, P)?.state === 'completed' && byId(off, C)?.state === 'draft');
  const offFile = await bytes(SHORE, `/work-order-forms/${pId}/download`, OFFICE);
  check('the office has the completed version, byte for byte', offFile.status === 200 && sha(offFile.buffer) === sha(filled3), offFile.status);
  const offDraft = await bytes(SHORE, `/work-order-forms/${cId}/download`, OFFICE);
  check('the office does not have the draft file (drafts stay on the vessel)', offDraft.status === 404, offDraft.status);
  const offFiles = await shoreSql(`SELECT count(*)::int n FROM sync_file_queue WHERE table_name='work_order_form_versions' AND vessel_id=$1 AND file_key LIKE $2`, [V, `%${WO}%`]);
  check('only the two completed versions were sent as files, not the saves', offFiles[0].n === 2, offFiles[0]);
  const offUp = await upload(SHORE, `/work-order-forms/${cId}/upload`, {}, { name: 'check.docx', buffer: checkDraft }, OFFICE);
  const offDone = await call(SHORE, 'POST', `/work-order-forms/${cId}/complete`, {}, OFFICE);
  const offReopen = await call(SHORE, 'POST', `/work-order-forms/${pId}/reopen`, {}, OFFICE);
  check('the office cannot upload, complete or reopen a vessel form (403)', offUp.status === 403 && offDone.status === 403 && offReopen.status === 403 && codeOf(offUp) === 'WO_FORM_READ_ONLY_HERE', [offUp.status, offDone.status, offReopen.status]);

  hr('7. a new Forms Master revision reaches only Blank forms');
  const gas1b = new ExcelJS.Workbook(); gas1b.addWorksheet('Readings').addRow(['Time', 'O2 %', 'LEL %', 'H2S ppm']);
  const gas1 = Buffer.from(await gas1b.xlsx.writeBuffer());
  await call(SHORE, 'POST', J, { items: [{ formUuid: fGas.fluuid, whenNeeded: 'optional' }] }, OFFICE); // back on the Job
  const r1 = await upload(SHORE, `/form-library/forms/${fPermit.fluuid}/revisions`, {}, { name: 'permit.docx', buffer: perm1 }, OFFICE);
  check('new revision of the permit uploaded in the office', r1.status === 201 && r1.json?.jobCopies?.updated === 1, r1.json?.jobCopies);
  check('sync completes', !!(await syncShip()));
  const afterRev = await bytes(SHIP, `/work-order-forms/${pId}/download`, THIRD);
  list = await formsOf(SHIP, WO, CE);
  check('the completed permit keeps its own content and its revision', sha(afterRev.buffer) === sha(filled3) && byId(list, P)?.revisionNo === 0, byId(list, P));
  const gen2Job = await call(SHIP, 'GET', J, undefined, CE);
  check('the vessel Job now carries Rev 1 of the permit for the next work order', gen2Job.json?.safety?.[0]?.sourceRevisionNo === 1);

  hr('8. submission locks the forms; sent back, they can be reopened');
  const checkFinal = wordLike(`${TAG} checklist final`);
  await upload(SHIP, `/work-order-forms/${cId}/upload`, {}, { name: 'check.docx', buffer: checkFinal }, THIRD);
  const cDone = await call(SHIP, 'POST', `/work-order-forms/${cId}/complete`, {}, THIRD);
  check('checklist completed: submission is allowed', cDone.status === 200 && cDone.json?.gate?.submitAllowed === true, cDone.json?.gate);
  shipSql(`UPDATE work_orders SET status='Pending Approval' WHERE wouuid='${WO}'`); // the submission itself is covered by the work order tests
  list = await formsOf(SHIP, WO, CE);
  check('after submission every form is locked', [P, C, G].every((id) => { const x = byId(list, id); return x.can.upload === false && x.can.reopen === false && /submitted/.test(x.lockedReason ?? ''); }), byId(list, P));
  const subUp = await upload(SHIP, `/work-order-forms/${gId}/upload`, {}, { name: 'gas.xlsx', buffer: gas0 }, THIRD);
  const subRe = await call(SHIP, 'POST', `/work-order-forms/${pId}/reopen`, {}, CE);
  check('a late upload and a reopen after submission are refused (409)', subUp.status === 409 && subRe.status === 409 && codeOf(subUp) === 'WO_FORM_WORK_ORDER_SUBMITTED', [subUp.status, subRe.status]);
  shipSql(`UPDATE work_orders SET status='Rejected' WHERE wouuid='${WO}'`); // sent back for correction
  const back = await call(SHIP, 'POST', `/work-order-forms/${cId}/reopen`, {}, THIRD);
  f = byId(back.json, C);
  check('sent back for correction: a completed form can be reopened as a draft', back.status === 200 && f?.state === 'draft', f);
  check('the submitted version stays in the history', shipSql(`SELECT count(*) FROM work_order_form_versions WHERE work_order_form_uuid='${cId}'`) === '1'
    && sha((await bytes(SHIP, `/work-order-forms/${cId}/download`, THIRD)).buffer) === sha(checkFinal));
  check('no sync conflicts on the form tables', shipSql(`SELECT count(*) FROM sync_conflicts WHERE table_name LIKE 'work_order_form%'`) === '0');
})()
  .catch((e) => { console.error('ERROR', e); fails++; })
  .finally(async () => {
    try {
      if (job) {
        const mine = (await shoreSql(`SELECT wouuid FROM work_orders WHERE job_id=$1 AND coalesce(is_deleted,false)=false`, [job.juuid])).map((r: any) => r.wouuid);
        try { shipSql(`UPDATE work_orders SET is_deleted=true WHERE job_id='${job.juuid}' AND coalesce(is_deleted,false)=false; ` +
          (hidden.length ? `UPDATE work_orders SET is_deleted=false WHERE wouuid IN (${hidden.map((h) => `'${h}'`).join(',')});` : '') +
          `DELETE FROM job_form_requirements WHERE job_id='${job.juuid}';`); } catch (e) { console.error('vessel restore failed', e); }
        if (mine.length) await shoreSql(`UPDATE work_orders SET is_deleted=true WHERE wouuid = ANY($1::text[])`, [mine]);
        if (hidden.length) await shoreSql(`UPDATE work_orders SET is_deleted=false WHERE wouuid = ANY($1::text[])`, [hidden]);
        const forms = (await shoreSql(`SELECT fluuid FROM pms_form_library WHERE form_id ILIKE $1`, [`${TAG}%`])).map((x: any) => x.fluuid);
        if (forms.length) {
          await shoreSql(`DELETE FROM sync_file_queue WHERE table_name='job_form_requirements' AND row_uuid IN (SELECT jfruuid FROM job_form_requirements WHERE form_uuid = ANY($1::text[]))`, [forms]);
          await shoreSql(`DELETE FROM job_form_requirements WHERE form_uuid = ANY($1::text[])`, [forms]);
          await shoreSql(`UPDATE pms_form_library SET is_deleted=true WHERE fluuid = ANY($1::text[])`, [forms]);
        }
        console.log(`\n   restored: ${hidden.length} work orders shown again, test work orders hidden, ${forms.length} test forms removed from use`);
      }
    } catch (e) { console.error('CLEANUP FAILED', e); fails++; }
    console.log(`\n${fails === 0 ? 'ALL PASS — ' : ''}${passes} passed, ${fails} failed`);
    await pool.end();
    process.exit(fails ? 1 : 0);
  });
