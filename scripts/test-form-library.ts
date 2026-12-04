/**
 * Regression harness — Forms Master, reworked (mig 198, 2-Dec-2026): the form library, Stage 1.
 * Needs a running OFFICE instance with a file scanner configured, and its database:
 *   AE_TEST_BASE (default http://localhost:5077/technical/api), AE_TEST_DB (default pms_ae_test)
 * Optional vessel instance for the "office only" check: AE_TEST_SHIP_BASE (default http://localhost:5177/technical/api;
 * the section is skipped when nothing answers there).
 *
 *   1  groups: keys A, B, C by the server; duplicate name refused; rename; delete refused while used
 *   2  add form: required fields, fixed categories, Form ID unique (any letter case), file becomes Rev 0
 *   3  file rules: only .docx / .xlsx, no macros, content must match, size limit, scanner refusal
 *   4  attach: next revision, previous kept and still downloadable, exactly one current
 *   5  list: search, group filter with "none", category filter, paging
 *   6  edit and delete; a deleted Form ID can be used again
 *   7  who may write: a vessel user is refused; a vessel installation has no Forms Master
 * Refuses a database not ending in _test. Removes the rows and files it creates.
 *   npx tsx scripts/test-form-library.ts
 */
import { Pool } from 'pg';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import ExcelJS from 'exceljs';
import { excelLike, wordLike } from '../server/modules/form-library/__tests__/zipFixture';

const BASE = process.env.AE_TEST_BASE || 'http://localhost:5077/technical/api';
const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const DB = process.env.AE_TEST_DB || 'pms_ae_test';
if (!DB.endsWith('_test')) { console.error(`refusing: database '${DB}' is not a *_test database`); process.exit(2); }
const pool = new Pool({ connectionString: `postgres://postgres:admin123@localhost:5432/${DB}` });
const sql = async (q: string, p: any[] = []) => (await pool.query(q, p)).rows;

const TAG = `FLT${Date.now().toString(36).toUpperCase()}`; // every Form ID and group name of this run starts with it
const OFFICE = { id: 'flt-office', name: 'FLT Office User', role: 'Sail Admin', type: 'Office', rank: 'Technical Superintendent' };
const CREW = { id: 'flt-crew', name: 'FLT Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
type Who = typeof OFFICE;
const headersOf = (who: Who) => ({ 'x-user-id': who.id, 'x-user-name': encodeURIComponent(who.name), 'x-user-role': encodeURIComponent(who.role), 'x-user-type': who.type, 'x-rank': who.rank });

let passes = 0; let fails = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : `  → ${JSON.stringify(detail)?.slice(0, 300)}`}`);
  ok ? passes++ : fails++;
};
const hr = (t: string) => console.log(`\n── ${t}`);

async function call(method: string, p: string, body?: unknown, who: Who = OFFICE, base = BASE) {
  const r = await fetch(`${base}${p}`, { method, headers: { ...headersOf(who), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
async function upload(p: string, fields: Record<string, string>, file?: { name: string; buffer: Buffer }, who: Who = OFFICE) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (file) fd.append('file', new Blob([file.buffer]), file.name);
  const r = await fetch(`${BASE}${p}`, { method: 'POST', headers: headersOf(who), body: fd });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text, scan: r.headers.get('x-file-scan') };
}
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const codeOf = (r: { json: any }) => r.json?.details?.code ?? r.json?.code ?? null;

(async () => {
  hr('0. the installation');
  const first = await call('GET', '/form-library/forms');
  check('the office answers the Forms Master list', first.status === 200 && Array.isArray(first.json?.forms), first.json ?? first.text.slice(0, 200));
  check('an Office user may add, edit and delete', first.json?.capabilities?.create === true && first.json?.capabilities?.edit === true && first.json?.capabilities?.delete === true);
  check('no default forms: nothing is seeded by the migration', (await sql(`SELECT count(*)::int n FROM pms_form_library WHERE created_by_uuid IS NULL`))[0].n === 0);

  hr('1. groups (Label Configuration: groups only)');
  const keysBefore: string[] = (await sql(`SELECT group_key FROM pms_form_library_groups`)).map((r: any) => r.group_key);
  const g1 = await call('POST', '/form-library/groups', { groupName: `${TAG} Permits` });
  const g2 = await call('POST', '/form-library/groups', { groupName: `  ${TAG}   Checklists  ` });
  check('two groups created', g1.status === 201 && g2.status === 201, [g1.json, g2.json]);
  check('keys are assigned by the server, are letters and differ', /^[A-Z]+$/.test(g1.json?.groupKey ?? '') && /^[A-Z]+$/.test(g2.json?.groupKey ?? '')
    && g1.json.groupKey !== g2.json.groupKey && !keysBefore.includes(g1.json.groupKey) && !keysBefore.includes(g2.json.groupKey), [g1.json?.groupKey, g2.json?.groupKey]);
  check('spaces in a group name are tidied', g2.json?.groupName === `${TAG} Checklists`, g2.json?.groupName);
  const gDup = await call('POST', '/form-library/groups', { groupName: `${TAG} PERMITS` });
  check('the same group name in other letter case is refused (409)', gDup.status === 409 && codeOf(gDup) === 'FORM_GROUP_EXISTS', gDup.json);
  const gEmpty = await call('POST', '/form-library/groups', { groupName: '   ' });
  check('an empty group name is refused (400)', gEmpty.status === 400);
  const gRen = await call('PUT', `/form-library/groups/${g2.json.flguuid}`, { groupName: `${TAG} Operational checklists` });
  check('rename keeps the key', gRen.status === 200 && gRen.json?.groupKey === g2.json.groupKey && gRen.json?.groupName === `${TAG} Operational checklists`, gRen.json);
  const gList = await call('GET', '/form-library/groups');
  check('both groups are listed', gList.status === 200 && [g1, g2].every((g) => gList.json.some((x: any) => x.flguuid === g.json.flguuid)));

  hr('2. add form');
  const word0 = wordLike(`${TAG} hot work permit rev 0`);
  const noCat = await upload('/form-library/forms', { formId: `${TAG}-X`, formName: 'No category' });
  check('Category is required (400)', noCat.status === 400, noCat.json);
  const badCat = await upload('/form-library/forms', { formId: `${TAG}-X`, formName: 'Bad category', category: 'other' });
  check('only the two fixed categories are accepted (400)', badCat.status === 400, badCat.json);
  const noId = await upload('/form-library/forms', { formId: '  ', formName: 'No id', category: 'safety' });
  check('Form ID is required (400)', noId.status === 400);
  const noName = await upload('/form-library/forms', { formId: `${TAG}-X`, formName: '', category: 'safety' });
  check('Form Name is required (400)', noName.status === 400);
  check('none of the refused requests left a form behind', (await sql(`SELECT count(*)::int n FROM pms_form_library WHERE form_id LIKE $1`, [`${TAG}-X%`]))[0].n === 0);

  const f1 = await upload('/form-library/forms', { formId: `${TAG}-HWP`, formName: 'Hot Work Permit', category: 'safety', groupUuid: g1.json.flguuid },
    { name: 'Hot Work Permit.docx', buffer: word0 });
  check('form added with its file (201)', f1.status === 201 && f1.json?.formId === `${TAG}-HWP`, f1.json ?? f1.text.slice(0, 300));
  check('the upload went through the file scanner', f1.scan === 'clean', f1.scan);
  check('the file is Rev 0 and current', f1.json?.currentRevision?.revisionNo === 0 && f1.json?.currentRevision?.isCurrent === true && f1.json?.revisions?.length === 1, f1.json?.revisions);
  check('group, category label and no Job use are shown', f1.json?.groupKey === g1.json.groupKey && f1.json?.categoryLabel === 'Safety Checklists / Forms' && f1.json?.jobCount === 0, f1.json);
  const dupId = await upload('/form-library/forms', { formId: `${TAG.toLowerCase()}-hwp`, formName: 'Duplicate', category: 'safety' });
  check('the same Form ID in other letter case is refused (409)', dupId.status === 409 && codeOf(dupId) === 'FORM_ID_EXISTS', dupId.json);
  const f2 = await upload('/form-library/forms', { formId: `${TAG}-GAS`, formName: 'Gas Readings', category: 'operational' });
  check('a form can be added without a file and without a group', f2.status === 201 && f2.json?.currentRevision === null && f2.json?.groupUuid === null, f2.json);
  const badGroup = await upload('/form-library/forms', { formId: `${TAG}-X2`, formName: 'Bad group', category: 'safety', groupUuid: '00000000-0000-4000-8000-000000000000' });
  check('an unknown group is refused (400) and no form is created', badGroup.status === 400
    && (await sql(`SELECT count(*)::int n FROM pms_form_library WHERE form_id=$1`, [`${TAG}-X2`]))[0].n === 0, badGroup.json);

  hr('3. file rules');
  const gas = f2.json.fluuid;
  const tryFile = (name: string, buffer: Buffer) => upload(`/form-library/forms/${gas}/revisions`, {}, { name, buffer });
  const rPdf = await tryFile('form.pdf', Buffer.from('%PDF-1.7 test'));
  check('a PDF is refused', rPdf.status === 400 && codeOf(rPdf) === 'FORM_FILE_TYPE', rPdf.json);
  const rDocm = await tryFile('form.docm', wordLike('x'));
  check('a macro-enabled Word file (.docm) is refused', rDocm.status === 400 && codeOf(rDocm) === 'FORM_FILE_TYPE', rDocm.json);
  const rMacro = await tryFile('form.docx', wordLike('x', { 'word/vbaProject.bin': 'macro' }));
  check('a .docx that contains macros is refused', rMacro.status === 400 && codeOf(rMacro) === 'FORM_FILE_HAS_MACROS', rMacro.json);
  const rFake = await tryFile('form.xlsx', Buffer.from('this is not a workbook at all, only text'));
  check('a text file named .xlsx is refused', rFake.status === 400 && codeOf(rFake) === 'FORM_FILE_INVALID', rFake.json);
  const rSwap = await tryFile('form.xlsx', wordLike('x'));
  check('a Word file named .xlsx is refused', rSwap.status === 400 && codeOf(rSwap) === 'FORM_FILE_INVALID', rSwap.json);
  const rBig = await tryFile('big.docx', wordLike('x', { 'word/media/image1.bin': Buffer.alloc(10 * 1024 * 1024 + 10) }));
  check('a file above 10 MB is refused in plain words', rBig.status === 400 && codeOf(rBig) === 'FORM_FILE_TOO_LARGE', rBig.json ?? rBig.text.slice(0, 200));
  const rNone = await upload(`/form-library/forms/${gas}/revisions`, {});
  check('a request without a file is refused', rNone.status === 400, rNone.json);
  const rInfected = await tryFile('infected sample.docx', wordLike('x'));
  check('a file the scanner does not pass is refused and not saved', rInfected.status === 422 && rInfected.scan === 'rejected', { status: rInfected.status, scan: rInfected.scan, body: rInfected.json });
  check('after all refusals the form still has no file', (await sql(`SELECT count(*)::int n FROM pms_form_library_revisions WHERE form_uuid=$1`, [gas]))[0].n === 0);
  const wb = new ExcelJS.Workbook(); wb.addWorksheet('Readings').addRow(['Time', 'O2 %', 'LEL %']);
  const excel0 = Buffer.from(await wb.xlsx.writeBuffer());
  const rExcel = await tryFile('Gas Readings.xlsx', excel0);
  check('a real Excel workbook is accepted as Rev 0', rExcel.status === 201 && rExcel.json?.currentRevision?.revisionNo === 0 && rExcel.json?.currentRevision?.fileName === 'Gas Readings.xlsx', rExcel.json);

  hr('4. attach: a new revision; the previous one is kept');
  const hwp = f1.json.fluuid;
  const word1 = wordLike(`${TAG} hot work permit rev 1`);
  const word2 = wordLike(`${TAG} hot work permit rev 2`);
  const a1 = await upload(`/form-library/forms/${hwp}/revisions`, {}, { name: 'Hot Work Permit.docx', buffer: word1 });
  const a2 = await upload(`/form-library/forms/${hwp}/revisions`, {}, { name: 'Hot Work Permit v3.docx', buffer: word2 });
  check('two more uploads give Rev 1 and Rev 2', a1.status === 201 && a1.json?.currentRevision?.revisionNo === 1 && a2.status === 201 && a2.json?.currentRevision?.revisionNo === 2, [a1.json?.currentRevision, a2.json?.currentRevision]);
  const det = await call('GET', `/form-library/forms/${hwp}`);
  const revs: any[] = det.json?.revisions ?? [];
  check('history lists all three, newest first, only the latest is Current', revs.map((r) => r.revisionNo).join(',') === '2,1,0' && revs.filter((r) => r.isCurrent).length === 1 && revs[0].isCurrent === true, revs);
  check('the database has exactly one current revision for the form', (await sql(`SELECT count(*)::int n FROM pms_form_library_revisions WHERE form_uuid=$1 AND is_current`, [hwp]))[0].n === 1);
  const dl = async (flruuid: string) => {
    const r = await fetch(`${BASE}/form-library/revisions/${flruuid}/download`, { headers: headersOf(OFFICE) });
    return { status: r.status, buffer: Buffer.from(await r.arrayBuffer()), disposition: r.headers.get('content-disposition'), type: r.headers.get('content-type') };
  };
  const d0 = await dl(revs[2].flruuid); const d2 = await dl(revs[0].flruuid);
  check('Rev 0 downloads with exactly the bytes first uploaded', d0.status === 200 && sha(d0.buffer) === sha(word0));
  check('the current revision downloads with exactly the latest bytes', d2.status === 200 && sha(d2.buffer) === sha(word2));
  check('the download is sent as a Word attachment under its own name', /attachment; filename="Hot Work Permit v3\.docx"/.test(d2.disposition ?? '') && /wordprocessingml/.test(d2.type ?? ''), [d2.disposition, d2.type]);
  const keys = await sql(`SELECT file_key, sha256, file_size FROM pms_form_library_revisions WHERE form_uuid=$1 ORDER BY revision_no`, [hwp]);
  check('each revision has its own stored file and its own hash', new Set(keys.map((k: any) => k.file_key)).size === 3 && keys[0].sha256 === sha(word0) && keys[2].sha256 === sha(word2) && keys[0].file_size === word0.length);
  const dlMissing = await call('GET', '/form-library/revisions/00000000-0000-4000-8000-000000000000/download');
  check('an unknown revision is 404', dlMissing.status === 404);
  // Two uploads at the same moment must not get the same number.
  const [p1, p2] = await Promise.all([
    upload(`/form-library/forms/${hwp}/revisions`, {}, { name: 'a.docx', buffer: wordLike(`${TAG} parallel a`) }),
    upload(`/form-library/forms/${hwp}/revisions`, {}, { name: 'b.docx', buffer: wordLike(`${TAG} parallel b`) }),
  ]);
  const nos = (await sql(`SELECT revision_no FROM pms_form_library_revisions WHERE form_uuid=$1 ORDER BY revision_no`, [hwp])).map((r: any) => r.revision_no);
  check('two uploads at the same moment get Rev 3 and Rev 4, one current', p1.status === 201 && p2.status === 201 && nos.join(',') === '0,1,2,3,4'
    && (await sql(`SELECT count(*)::int n FROM pms_form_library_revisions WHERE form_uuid=$1 AND is_current`, [hwp]))[0].n === 1, { p1: p1.status, p2: p2.status, nos });

  hr('5. list: search, filters, paging');
  const q = async (qs: string) => (await call('GET', `/form-library/forms?${qs}`)).json;
  const byTag = await q(`search=${TAG}&pageSize=50`);
  check('search by Form ID finds both forms of this run', byTag?.total === 2 && byTag.forms.map((f: any) => f.formId).join(',') === `${TAG}-GAS,${TAG}-HWP`, byTag?.forms?.map((f: any) => f.formId));
  const byName = await q(`search=${encodeURIComponent('hot work')}&pageSize=200`);
  check('search by Form Name works without regard to letter case', byName?.forms?.some((f: any) => f.fluuid === hwp) && !byName.forms.some((f: any) => f.fluuid === gas));
  const byGroup = await q(`search=${TAG}&group=${g1.json.flguuid}`);
  check('group filter', byGroup?.total === 1 && byGroup.forms[0].fluuid === hwp);
  const noGroup = await q(`search=${TAG}&group=none`);
  check('"No group" filter', noGroup?.total === 1 && noGroup.forms[0].fluuid === gas);
  const bySafety = await q(`search=${TAG}&category=safety`);
  check('category filter', bySafety?.total === 1 && bySafety.forms[0].fluuid === hwp);
  const page2 = await q(`search=${TAG}&pageSize=1&page=2`);
  check('paging: page 2 of size 1 has the second form, total stays 2', page2?.total === 2 && page2.forms.length === 1 && page2.forms[0].fluuid === hwp, page2);
  const pct = await q(`search=${encodeURIComponent('%')}`);
  check('a "%" in the search is taken as a character, not as "everything"', pct?.total === 0, pct?.total);
  check('the list shows the current revision of each form', byTag.forms.find((f: any) => f.fluuid === hwp)?.currentRevision?.revisionNo === 4);

  hr('6. edit and delete');
  const e1 = await call('PUT', `/form-library/forms/${gas}`, { formId: `${TAG}-GAS2`, formName: 'Gas Readings Log', category: 'safety', groupUuid: g2.json.flguuid });
  check('Form ID, name, category and group can be edited while no Job uses the form', e1.status === 200 && e1.json?.formId === `${TAG}-GAS2` && e1.json?.category === 'safety' && e1.json?.groupUuid === g2.json.flguuid, e1.json);
  check('editing does not touch the file: still Rev 0', e1.json?.currentRevision?.revisionNo === 0 && e1.json?.revisions?.length === 1);
  const e2 = await call('PUT', `/form-library/forms/${gas}`, { formId: `${TAG}-HWP`, formName: 'Clash', category: 'safety', groupUuid: null });
  check('changing the Form ID to one already used is refused (409)', e2.status === 409 && codeOf(e2) === 'FORM_ID_EXISTS', e2.json);
  const e3 = await call('PUT', `/form-library/forms/${gas}`, { formId: `${TAG}-GAS2`, formName: 'Gas Readings Log', category: 'safety', groupUuid: null, extra: 1 });
  check('an unknown field is refused (400)', e3.status === 400);
  const gDel = await call('DELETE', `/form-library/groups/${g1.json.flguuid}`);
  check('a group used by a form cannot be deleted (409)', gDel.status === 409 && codeOf(gDel) === 'FORM_GROUP_IN_USE', gDel.json);
  const del = await call('DELETE', `/form-library/forms/${gas}`);
  check('delete the form', del.status === 200 && del.json?.deleted === true, del.json);
  check('it is a soft delete: the row and its revision stay in the database',
    (await sql(`SELECT is_deleted FROM pms_form_library WHERE fluuid=$1`, [gas]))[0]?.is_deleted === true
    && (await sql(`SELECT count(*)::int n FROM pms_form_library_revisions WHERE form_uuid=$1`, [gas]))[0].n === 1);
  check('the deleted form is gone from the list and its details are 404', (await q(`search=${TAG}`))?.total === 1 && (await call('GET', `/form-library/forms/${gas}`)).status === 404);
  check('the file of a deleted form can no longer be downloaded', (await dl(rExcel.json.currentRevision.flruuid)).status === 404);
  const reuse = await upload('/form-library/forms', { formId: `${TAG}-GAS2`, formName: 'Gas Readings (new)', category: 'operational' });
  check('the Form ID of a deleted form can be used again', reuse.status === 201, reuse.json);
  const gDel2 = await call('DELETE', `/form-library/groups/${g2.json.flguuid}`);
  check('a group no active form uses can be deleted', gDel2.status === 200, gDel2.json);
  const g3 = await call('POST', '/form-library/groups', { groupName: `${TAG} Third` });
  check('the key of a deleted group is not given out again', g3.status === 201 && g3.json?.groupKey !== g2.json.groupKey && g3.json?.groupKey !== g1.json.groupKey, g3.json);

  hr('7. who may write');
  const crewList = await call('GET', '/form-library/forms', undefined, CREW);
  check('a vessel user on the office installation sees no write actions', crewList.status === 200 && crewList.json?.capabilities?.create === false && crewList.json?.capabilities?.delete === false, crewList.json?.capabilities);
  const crewAdd = await upload('/form-library/forms', { formId: `${TAG}-CREW`, formName: 'By crew', category: 'safety' }, undefined, CREW);
  check('a vessel user cannot add a form (403)', crewAdd.status === 403, crewAdd.json);
  const crewRev = await upload(`/form-library/forms/${hwp}/revisions`, {}, { name: 'x.docx', buffer: wordLike('crew') }, CREW);
  check('a vessel user cannot upload a revision (403)', crewRev.status === 403, crewRev.json);
  const crewDel = await call('DELETE', `/form-library/forms/${hwp}`, undefined, CREW);
  const crewGroup = await call('POST', '/form-library/groups', { groupName: `${TAG} crew` }, CREW);
  check('a vessel user cannot delete a form or add a group (403)', crewDel.status === 403 && crewGroup.status === 403, [crewDel.status, crewGroup.status]);
  let shipUp = false;
  try { shipUp = (await fetch(`${SHIP}/form-library/forms`, { headers: headersOf(OFFICE), signal: AbortSignal.timeout(4000) })).status > 0; } catch { /* no vessel instance */ }
  const sProbe = shipUp ? await call('GET', '/form-library/forms', undefined, OFFICE, SHIP) : null;
  if (!shipUp) console.log('   (skipped: no vessel instance answers at AE_TEST_SHIP_BASE)');
  else if (sProbe?.status === 404 && sProbe.json?.error === 'API route not found') {
    console.log('   (skipped, NOT PROVEN: the vessel instance runs a build from before Forms Master; rebuild its image to check this)');
  } else {
    const sList = await call('GET', '/form-library/forms', undefined, OFFICE, SHIP);
    const sAdd = await call('POST', '/form-library/groups', { groupName: `${TAG} on ship` }, OFFICE, SHIP);
    check('a vessel installation has no Forms Master: list refused (403)', sList.status === 403 && codeOf(sList) === 'FORMS_MASTER_OFFICE_ONLY', { status: sList.status, body: sList.json ?? sList.text.slice(0, 120) });
    check('a vessel installation refuses writes too (403)', sAdd.status === 403, { status: sAdd.status, body: sAdd.json ?? sAdd.text.slice(0, 120) });
  }
})()
  .catch((e) => { console.error('ERROR', e); fails++; })
  .finally(async () => {
    // remove what this run created: rows by tag, files by their keys (local storage only)
    try {
      const forms = await sql(`SELECT fluuid FROM pms_form_library WHERE form_id ILIKE $1`, [`${TAG}%`]);
      const ids = forms.map((f: any) => f.fluuid);
      const files = ids.length ? await sql(`SELECT file_key FROM pms_form_library_revisions WHERE form_uuid = ANY($1::text[]) AND storage_backend='local'`, [ids]) : [];
      const dir = process.env.AE_TEST_FORM_FILES_DIR || path.resolve(process.cwd(), '.private', 'form-files');
      let removed = 0;
      for (const f of files) { try { fs.unlinkSync(path.join(dir, f.file_key)); removed++; } catch { /* not on this machine */ } }
      for (const id of ids) { try { fs.rmdirSync(path.join(dir, 'library', id)); } catch { /* not empty or absent */ } }
      if (ids.length) await sql(`DELETE FROM pms_form_library_revisions WHERE form_uuid = ANY($1::text[])`, [ids]);
      await sql(`DELETE FROM pms_form_library WHERE form_id ILIKE $1`, [`${TAG}%`]);
      await sql(`DELETE FROM pms_form_library_groups WHERE group_name ILIKE $1`, [`${TAG}%`]);
      console.log(`\n   cleaned: ${ids.length} forms, ${files.length} revision rows, ${removed} files`);
    } catch (e) { console.error('CLEANUP FAILED', e); fails++; }
    console.log(`\n${fails === 0 ? 'ALL PASS — ' : ''}${passes} passed, ${fails} failed`);
    await pool.end();
    process.exit(fails ? 1 : 0);
  });
