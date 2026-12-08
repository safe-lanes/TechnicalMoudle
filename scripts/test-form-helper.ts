/**
 * Regression harness — SAIL Form Helper (Stage 4): edit sessions and the helper script itself.
 * Needs the office + vessel pair built from this tree (vessel AE_TEST_SHIP_BASE default :5177, container AE_TEST_SHIP),
 * and Windows PowerShell on this machine (the helper script is run for real, with -NoOpen instead of Word).
 *
 *   1  Open / Edit gives a session link for this server; the helper routes need the session code
 *   2  the helper script: refuses a server it was not installed from; fetches the form; sends a save; a second
 *      save; the server refuses a save after the form is completed and the helper tells the user; local copy removed
 *   3  one editor at a time; a session ends on completion, on discard and when replaced by the same user
 *   4  the installer carries this server's address and cannot be pointed elsewhere by the link
 * The vessel is a throwaway container.   npx tsx scripts/test-form-helper.ts
 */
import { Pool } from 'pg';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { execFileSync, spawn } from 'child_process';
import { wordLike } from '../server/modules/form-library/__tests__/zipFixture';

const SHORE = process.env.AE_TEST_BASE || 'http://localhost:5077/technical/api';
const SHIP = process.env.AE_TEST_SHIP_BASE || 'http://localhost:5177/technical/api';
const CONTAINER = process.env.AE_TEST_SHIP || 'pms-ship-or5';
const DB = process.env.AE_TEST_DB || 'pms_ae_test';
if (!DB.endsWith('_test')) { console.error(`refusing: database '${DB}' is not a *_test database`); process.exit(2); }
const pool = new Pool({ connectionString: `postgres://postgres:admin123@localhost:5432/${DB}` });
const shoreSql = async (q: string, p: any[] = []) => (await pool.query(q, p)).rows;
const shipSql = (q: string): string =>
  execFileSync('docker', ['exec', '-i', CONTAINER, 'su', 'postgres', '-c', 'psql -d pms_arch_ship -tA'], { encoding: 'utf8', input: q + '\n' }).trim();

const V = '743ef9d1-841a-11ed-aa7c-7003bca91a86';
const TAG = `FHT${Date.now().toString(36).toUpperCase()}`;
const OFFICE = { id: 'fht-office', name: 'FHT Office User', role: 'Sail Admin', type: 'Office', rank: 'Technical Superintendent' };
const CE = { id: 'fht-ce', name: 'FHT Chief Engineer', role: 'Vessel Admin', type: 'Ship', rank: 'Chief Engineer' };
const THIRD = { id: 'fht-3e', name: 'FHT Third Engineer', role: 'Vessel User', type: 'Ship', rank: 'Third Engineer' };
type Who = typeof OFFICE;
const headersOf = (who: Who) => ({ 'x-user-id': who.id, 'x-user-name': encodeURIComponent(who.name), 'x-user-role': encodeURIComponent(who.role), 'x-user-type': who.type, 'x-rank': who.rank });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passes = 0; let fails = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : `  → ${JSON.stringify(detail)?.slice(0, 400)}`}`);
  ok ? passes++ : fails++;
};
const hr = (t: string) => console.log(`\n── ${t}`);
async function call(base: string, method: string, p: string, body: unknown, who: Who | null, extra: Record<string, string> = {}) {
  const r = await fetch(`${base}${p}`, { method, headers: { ...(who ? headersOf(who) : {}), ...extra, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text, headers: r.headers };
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
const syncShip = async () => { for (let i = 0; i < 5; i++) { const r = await call(SHIP, 'POST', '/sync/trigger', { vesselId: V }, OFFICE);
  if (r.json?.success && !r.json.remainingPush && !r.json.remainingPull && !r.json.remainingFilePull) return r.json; await sleep(1500); } return null; };
const decodeLink = (launchUrl: string) => { const d = /[?&]d=([A-Za-z0-9_-]+)/.exec(launchUrl)?.[1] ?? '';
  const [server, session, tenant] = Buffer.from(d.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8').split('|'); return { server, session, tenant }; };
const currentSha = async (wof: string) => sha(Buffer.from(await (await fetch(`${SHIP}/work-order-forms/${wof}/download`, { headers: headersOf(THIRD) })).arrayBuffer()));

/** Runs the real helper script against a private LOCALAPPDATA, so the user's own helper folder is never touched. */
function runHelper(scriptPath: string, appData: string, link: string, seconds: number) {
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Link', link, '-NoOpen', '-IdleExitSeconds', String(seconds)],
    { env: { ...process.env, LOCALAPPDATA: appData } });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const done = new Promise<number>((resolve) => child.on('close', (code) => resolve(code ?? -1)));
  return { done, output: () => out };
}

let job: any = null; let hidden: string[] = []; let tmp = '';

(async () => {
  hr('0. fixture: a work order with one form on the vessel');
  job = (await shoreSql(`SELECT j.juuid, j.job_no FROM jobs j WHERE coalesce(j.is_deleted,false)=false AND coalesce(j.data_scope,'vessel')='vessel'
      AND j.vessel_id=$1 AND j.maintenance_basis='Calendar' AND j.job_no IS NOT NULL AND coalesce(j.is_active,true)=true
      AND NOT EXISTS (SELECT 1 FROM job_form_requirements r WHERE r.job_id=j.juuid AND r.is_deleted=false) ORDER BY j.juuid DESC LIMIT 1`, [V]))[0];
  check('found a Calendar vessel Job without forms', !!job);
  if (!job) return;
  try { shipSql(`DELETE FROM job_form_requirements WHERE job_id='${job.juuid}'`); } catch { /* fresh vessel */ }
  hidden = (await shoreSql(`SELECT wouuid FROM work_orders WHERE job_id=$1 AND coalesce(is_deleted,false)=false`, [job.juuid])).map((r: any) => r.wouuid);
  await shoreSql(`UPDATE work_orders SET is_deleted=true WHERE job_id=$1 AND coalesce(is_deleted,false)=false`, [job.juuid]);
  shipSql(`UPDATE work_orders SET is_deleted=true WHERE job_id='${job.juuid}' AND coalesce(is_deleted,false)=false`);
  const blank = wordLike(`${TAG} blank form`);
  const form = (await upload(SHORE, '/form-library/forms', { name: 'permit.docx', buffer: blank }, OFFICE, { formId: `${TAG}-P`, formName: `${TAG} Permit`, category: 'safety' })).json;
  const add = await call(SHORE, 'POST', `/jobs/${job.juuid}/form-requirements`, { items: [{ formUuid: form.fluuid, whenNeeded: 'attach_before_start' }] }, OFFICE);
  check('form on the Job and synced to the vessel', add.status === 201 && !!(await syncShip()), add.json ?? add.text.slice(0, 200));
  await call(SHIP, 'POST', `/jobs/${job.juuid}/generate-wo`, { reason: 'Planning' }, CE);
  const WO = shipSql(`SELECT wouuid FROM work_orders WHERE job_id='${job.juuid}' AND coalesce(is_deleted,false)=false ORDER BY created_at DESC LIMIT 1`);
  const forms = (await call(SHIP, 'GET', `/work-orders/${WO}/forms`, undefined, CE)).json;
  const wof = forms?.safety?.[0]?.wofuuid;
  check('work order generated on the vessel with the Blank form', !!WO && !!wof && forms.safety[0].state === 'blank', forms);
  if (!wof) return;

  hr('1. Open / Edit gives a session');
  const s1 = await call(SHIP, 'POST', `/work-order-forms/${wof}/sessions`, {}, THIRD);
  const link1 = decodeLink(s1.json?.launchUrl ?? '');
  check('the link starts the helper and names this server and a 64-character code', s1.status === 201 && /^sailform:\/\/open\?d=/.test(s1.json?.launchUrl ?? '')
    && link1.server === SHIP && /^[0-9a-f]{64}$/.test(link1.session), { status: s1.status, server: link1.server });
  const spoof = await call(SHIP, 'POST', `/work-order-forms/${wof}/sessions`, { origin: 'http://evil.example' }, THIRD);
  check('an address sent in the request is ignored: the link still names this server', spoof.status === 201 && decodeLink(spoof.json.launchUrl).server === SHIP, decodeLink(spoof.json?.launchUrl ?? '').server);
  const link = decodeLink(spoof.json.launchUrl); // the same user opened again: the first session is replaced
  const old = await call(SHIP, 'GET', '/form-helper/session', undefined, null, { 'X-Form-Session': link1.session });
  check('the first session of the same user was replaced and no longer works', old.status === 403 && /opened again/.test(old.json?.error ?? ''), old.json);
  const noCode = await call(SHIP, 'GET', '/form-helper/file', undefined, null);
  const badCode = await call(SHIP, 'GET', '/form-helper/file', undefined, null, { 'X-Form-Session': 'f'.repeat(64) });
  check('the helper routes refuse a request without a code or with an unknown code', noCode.status === 403 && badCode.status === 403, [noCode.status, badCode.status]);
  check('only the hash of the code is stored', shipSql(`SELECT count(*) FROM work_order_form_sessions WHERE token_hash='${link.session}'`) === '0'
    && shipSql(`SELECT count(*) FROM work_order_form_sessions WHERE token_hash='${sha(Buffer.from(link.session))}'`) === '1');
  const info = await call(SHIP, 'GET', '/form-helper/session', undefined, null, { 'X-Form-Session': link.session });
  check('the helper learns the file name <Work Order ID>_<Form ID>.docx and who opened it', info.status === 200 && info.json?.fileName?.endsWith(`_${TAG}-P.docx`) && info.json?.userName === THIRD.name, info.json);

  hr('2. the helper script, run for real (without Word)');
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sail-form-helper-test-'));
  const appData = path.join(tmp, 'AppData'); const helperDir = path.join(appData, 'SAILFormHelper');
  fs.mkdirSync(helperDir, { recursive: true });
  const scriptRes = await fetch(`${SHIP}/form-helper/script`);
  check('the helper script is served by the vessel', scriptRes.status === 200 && /HelperVersion: \d+\.\d+\.\d+/.test(await scriptRes.text()));
  // The script under test is the one in this tree (the vessel image may carry an earlier helper version).
  const scriptPath = path.join(helperDir, 'sail-form-helper.ps1');
  fs.copyFileSync(path.resolve(process.cwd(), 'server', 'modules', 'form-library', 'helper', 'sail-form-helper.ps1'), scriptPath);
  const launchUrl = spoof.json.launchUrl;

  const untrusted = runHelper(scriptPath, appData, launchUrl, 5);
  const code0 = await untrusted.done;
  check('not installed from this server: the helper refuses the link and fetches nothing', code0 !== 0 && /not installed from|was installed from/.test(untrusted.output())
    && !fs.existsSync(path.join(helperDir, 'work')), untrusted.output().slice(-300));

  fs.writeFileSync(path.join(helperDir, 'servers.txt'), `${SHIP}\r\n`); // what the installer records
  const run = runHelper(scriptPath, appData, launchUrl, 40);
  const workDir = path.join(helperDir, 'work', link.session.slice(0, 12));
  let local = '';
  for (let i = 0; i < 40 && !local; i++) { await sleep(500); if (fs.existsSync(workDir)) local = fs.readdirSync(workDir).map((f) => path.join(workDir, f)).find((f) => f.endsWith('.docx')) ?? ''; }
  check('the helper fetched the blank form into its own folder', !!local && sha(fs.readFileSync(local)) === sha(blank), local);
  const edit1 = wordLike(`${TAG} filled by helper 1`);
  fs.writeFileSync(local, edit1); // what a Save in Word does to the file
  for (let i = 0; i < 20 && (await currentSha(wof)) !== sha(edit1); i++) await sleep(500);
  let now = (await call(SHIP, 'GET', `/work-orders/${WO}/forms`, undefined, CE)).json.safety[0];
  check('a Save reached SAIL: the form is a Draft with exactly the saved content', (await currentSha(wof)) === sha(edit1) && now.state === 'draft', now.statusLine);
  check('the save is recorded under the user who pressed Open / Edit, as a helper save',
    shipSql(`SELECT via||':'||coalesce(saved_by_name,'') FROM work_order_form_saves WHERE work_order_form_uuid='${wof}' ORDER BY save_no DESC LIMIT 1`) === `helper:${THIRD.name}`);
  const edit2 = wordLike(`${TAG} filled by helper 2`);
  fs.writeFileSync(local, edit2);
  for (let i = 0; i < 20 && (await currentSha(wof)) !== sha(edit2); i++) await sleep(500);
  check('a second Save replaces the first', (await currentSha(wof)) === sha(edit2));
  fs.writeFileSync(local, Buffer.from('this is not a word document any more'));
  await sleep(4000);
  check('a damaged file is refused by SAIL and the good version stays', (await currentSha(wof)) === sha(edit2) && /REFUSED by SAIL/.test(run.output()), run.output().slice(-300));
  const done = await call(SHIP, 'POST', `/work-order-forms/${wof}/complete`, {}, THIRD);
  check('Mark form as completed while the helper still has the form open', done.status === 200 && done.json?.safety?.[0]?.state === 'completed');
  try { fs.chmodSync(local, 0o666); } catch { /* the helper may have set it read-only */ }
  fs.writeFileSync(local, wordLike(`${TAG} late change`));
  await sleep(5000);
  check('a Save after completion is refused, the helper tells the user, the completed form is unchanged',
    (await currentSha(wof)) === sha(edit2) && /completed/i.test(run.output()) && /NOT saved to SAIL|will NOT be saved/.test(run.output()), run.output().slice(-400));
  const exit = await run.done;
  check('the helper ends and removes its local copy', exit === 0 && !fs.existsSync(workDir) && /local copy removed/.test(run.output()), { exit, tail: run.output().slice(-200) });

  hr('3. one editor at a time; sessions end');
  await call(SHIP, 'POST', `/work-order-forms/${wof}/reopen`, {}, THIRD);
  const a = await call(SHIP, 'POST', `/work-order-forms/${wof}/sessions`, {}, THIRD);
  const b = await call(SHIP, 'POST', `/work-order-forms/${wof}/sessions`, {}, CE);
  check('while one user has the form open, another user is refused with the name', a.status === 201 && b.status === 409 && codeOf(b) === 'FORM_BEING_EDITED' && (b.json?.error ?? '').includes(THIRD.name), b.json);
  const tokenA = decodeLink(a.json.launchUrl).session;
  const fin = await call(SHIP, 'POST', '/form-helper/finish', undefined, null, { 'X-Form-Session': tokenA });
  const afterFinish = await call(SHIP, 'POST', `/work-order-forms/${wof}/sessions`, {}, CE);
  check('after the first editor closes, the other user can open the form', fin.status === 200 && afterFinish.status === 201);
  const tokenB = decodeLink(afterFinish.json.launchUrl).session;
  const disc = await call(SHIP, 'POST', `/work-order-forms/${wof}/discard`, { reason: 'test discard' }, CE);
  const afterDiscard = await call(SHIP, 'GET', '/form-helper/session', undefined, null, { 'X-Form-Session': tokenB });
  check('Discard draft ends the open session', disc.status === 200 && afterDiscard.status === 403 && /discarded/.test(afterDiscard.json?.error ?? ''), afterDiscard.json);
  shipSql(`UPDATE work_orders SET status='Pending Approval' WHERE wouuid='${WO}'`);
  const sub = await call(SHIP, 'POST', `/work-order-forms/${wof}/sessions`, {}, CE);
  check('no session can be opened once the work order is submitted', sub.status === 409 && codeOf(sub) === 'WO_FORM_WORK_ORDER_SUBMITTED', sub.json);
  const off = await call(SHORE, 'POST', `/work-order-forms/${wof}/sessions`, {}, OFFICE);
  check('the office cannot open a vessel form for editing', off.status === 403 || off.status === 404, off.status);

  hr('4. the installer');
  const inst = await fetch(`${SHIP}/form-helper/installer?origin=http://evil.example`);
  const text = await inst.text();
  check('the installer is a download named Install-SAIL-Form-Helper.cmd', inst.status === 200 && /attachment; filename="Install-SAIL-Form-Helper\.cmd"/.test(inst.headers.get('content-disposition') ?? ''));
  check('it carries this server address, not the one given in the link', text.includes(`set "SERVER=${SHIP}"`) && !text.includes('evil.example'), text.split('\n').find((l) => l.includes('SERVER=')));
  check('it registers the link type for the user only and records the server it came from', text.includes('HKCU\\Software\\Classes\\sailform') && !text.includes('HKLM') && text.includes('servers.txt'));

  hr('5. View: read-only through the helper (8-Dec-2026)');
  const view = await call(SHIP, 'POST', `/work-order-forms/${wof}/view-sessions`, {}, CE);
  const vd = /[?&]d=([A-Za-z0-9_-]+)/.exec(view.json?.launchUrl ?? '')?.[1] ?? '';
  const vparts = Buffer.from(vd.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8').split('|');
  check('View gives a link marked view-only, with its own code', view.status === 201 && vparts[0] === SHIP && /^[0-9a-f]{64}$/.test(vparts[1] ?? '') && vparts[3] === 'view', [view.status, vparts[0], vparts[3]]);
  const before = await currentSha(wof);
  const trySave = await fetch(`${SHIP}/form-helper/save`, { method: 'POST', headers: { 'X-Form-Session': vparts[1], 'X-Form-File-Name': 'x.docx', 'Content-Type': 'application/octet-stream' }, body: wordLike(`${TAG} via view ticket`) });
  check('a view code cannot save anything', trySave.status === 403 && (await currentSha(wof)) === before, trySave.status);
  const wrong = await fetch(`${SHIP}/form-helper/view-file`, { headers: { 'X-Form-Session': 'f'.repeat(64) } });
  check('an unknown view code gets no file', wrong.status === 403, wrong.status);
  const vrun = runHelper(scriptPath, appData, view.json.launchUrl, 10);
  const vexit = await vrun.done;
  const viewDir = path.join(helperDir, 'view', (vparts[1] ?? '').slice(0, 12));
  const shown = fs.existsSync(viewDir) ? fs.readdirSync(viewDir).map((f) => path.join(viewDir, f)).find((f) => /\.(docx|xlsx)$/.test(f)) ?? '' : '';
  let writable = true; try { fs.accessSync(shown, fs.constants.W_OK); } catch { writable = false; }
  check('the helper fetched the form for viewing: same content, read-only copy, nothing sent back', vexit === 0 && !!shown && sha(fs.readFileSync(shown)) === before && !writable
    && /view only: nothing is sent to SAIL/.test(vrun.output()) && (await currentSha(wof)) === before, { vexit, shown, writable, tail: vrun.output().slice(-250) });
  const noForm = await call(SHIP, 'POST', `/work-order-forms/00000000-0000-4000-8000-000000000000/view-sessions`, {}, CE);
  check('View of a form that does not exist is refused', noForm.status === 404, noForm.status);
})()
  .catch((e) => { console.error('ERROR', e); fails++; })
  .finally(async () => {
    try {
      if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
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
        console.log('\n   restored');
      }
    } catch (e) { console.error('CLEANUP FAILED', e); fails++; }
    console.log(`\n${fails === 0 ? 'ALL PASS — ' : ''}${passes} passed, ${fails} failed`);
    await pool.end();
    process.exit(fails ? 1 : 0);
  });
