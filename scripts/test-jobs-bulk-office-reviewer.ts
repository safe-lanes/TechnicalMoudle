/**
 * 19-Nov-2026 — live check of the Jobs bulk import columns "Office Reviewer" and "Office Reviewer Rule".
 *
 * Needs a running OFFICE instance and its database (throwaway test instance by default):
 *   AE_TEST_BASE (default http://localhost:5077/technical/api), AE_TEST_DB (default …/pms_ae_test)
 * It re-imports ONE existing vessel Job in "update" mode with that Job's own values, so the only
 * intended change is the Office Reviewer roles + rule. The whole Job row is restored at the end.
 */
import ExcelJS from 'exceljs';
import { Pool } from 'pg';

const BASE = process.env.AE_TEST_BASE || 'http://localhost:5077/technical/api';
const pool = new Pool({ connectionString: process.env.AE_TEST_DB || 'postgres://postgres:admin123@localhost:5432/pms_ae_test' });
const sql = async (q: string, p: any[] = []) => (await pool.query(q, p)).rows;
const ADMIN = { id: 'jor-admin', name: 'JOR Admin', role: 'Sail Admin', type: 'Office', rank: 'Technical Superintendent' };
const idHeaders = { 'x-user-id': ADMIN.id, 'x-user-name': encodeURIComponent(ADMIN.name), 'x-user-role': encodeURIComponent(ADMIN.role), 'x-user-type': ADMIN.type, 'x-rank': ADMIN.rank };

let fails = 0; let passes = 0;
const check = (label: string, ok: boolean) => { console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${label}`); ok ? passes++ : fails++; };
const hr = (t: string) => console.log(`\n── ${t}`);

let backup: any = null;
const addedMasterListIds: number[] = [];

(async () => {
  hr('0. fixture');
  const shore = await sql(`SELECT ruid, assigned_role FROM admn_role_master r WHERE is_active=true AND coalesce(is_deleted,false)=false AND roletype<>'Ship'
    AND (SELECT count(*) FROM admn_role_master x WHERE x.is_active=true AND coalesce(x.is_deleted,false)=false AND lower(x.assigned_role)=lower(r.assigned_role))=1
    ORDER BY assigned_role LIMIT 2`);
  const ship = (await sql(`SELECT ruid, assigned_role FROM admn_role_master WHERE is_active=true AND coalesce(is_deleted,false)=false AND roletype='Ship' ORDER BY assigned_role LIMIT 1`))[0];
  check('two shore roles with unique names and one vessel role exist', shore.length === 2 && !!ship);
  const job = (await sql(`SELECT j.*, j.vessel_id vessel_code_x, c.component_code comp_code_x FROM jobs j
    JOIN components c ON (c.id=j.component_id OR c.cuuid=j.component_id)
    WHERE coalesce(j.is_deleted,false)=false AND coalesce(j.data_scope,'vessel')='vessel' AND j.maintenance_basis='Calendar' AND j.job_no IS NOT NULL
      AND j.approver IS NOT NULL AND j.assigned_to IS NOT NULL AND c.parent_id IS NOT NULL
    ORDER BY j.juuid LIMIT 1`))[0];
  check('found a Calendar vessel Job to re-import', !!job);
  backup = (await sql(`SELECT * FROM jobs WHERE juuid=$1`, [job.juuid]))[0];
  await sql(`UPDATE jobs SET office_reviewer_role_ruids='[]'::jsonb, office_reviewer_rule='any' WHERE juuid=$1`, [job.juuid]);
  console.log(`   Job ${job.job_no} on ${job.vessel_code_x}, component ${job.comp_code_x}`);
  // Since the 1-Dec-2026 base the Jobs import refuses a row when the Task Type or Department Master List has no
  // active value. A test database may have neither list, so add the two values this Job needs and remove them at the end.
  for (const [listType, value] of [['taskType', job.maintenance_type], ['jobsDepartment', job.department || 'Engine']] as const) {
    if (!value) continue;
    const have = await sql(`SELECT 1 FROM master_lists WHERE list_type=$1 AND lower(list_value)=lower($2) AND is_active=true AND coalesce(is_deleted,false)=false`, [listType, value]);
    if (have.length) continue;
    const row = (await sql(`INSERT INTO master_lists (id, list_type, list_key, list_value, display_order, is_active)
      SELECT (SELECT COALESCE(MAX(id), 0) + 1 FROM master_lists), $1, $2, $2, 1, true RETURNING id`, [listType, value]))[0];
    addedMasterListIds.push(row.id);
    console.log(`   added Master List value for the run: ${listType} = ${value}`);
  }

  hr('1. the template has the two columns');
  const tpl = await fetch(`${BASE}/bulk/template?type=jobs&vesselId=${job.vessel_id}`, { headers: idHeaders });
  const tplBook = new ExcelJS.Workbook();
  await tplBook.xlsx.load(Buffer.from(await tpl.arrayBuffer()) as any);
  const tplSheet = tplBook.getWorksheet('Vessel_Job')!;
  const headers = (tplSheet.getRow(1).values as any[]).slice(1).map((h) => String(h ?? ''));
  check('template: "Office Reviewer" then "Office Reviewer Rule" after "Job attachments"',
    headers.indexOf('Office Reviewer') === headers.indexOf('Job attachments') + 1 && headers.indexOf('Office Reviewer Rule') === headers.indexOf('Office Reviewer') + 1);

  const base: Record<string, any> = {
    'Job Code': job.job_no, 'WO Title': job.job_title, 'Component Code': job.comp_code_x, 'Component Name': job.component_name,
    'Maintenance Basis': job.maintenance_basis, 'Interval Value': job.frequency_value, 'Unit': job.frequency_unit,
    'Task Type': job.maintenance_type, 'Assigned To': job.assigned_to, 'Approver': job.approver, 'Job Priority': job.job_priority || 'Medium',
    'Class Related': job.class_related || 'No', 'Last Done Date': job.last_done_date, 'Brief Work Description': job.brief_work_description || job.job_description || job.job_title,
    'Department': job.department || 'Engine', 'Criticality': job.criticality || 'No', 'Is Active': 'Yes', 'Vessel Code': job.vessel_code_x,
  };
  const cols = headers.filter((h) => h && !h.startsWith('_TEMPLATE_VERSION_'));
  const sheetFile = async (rows: Array<Record<string, any>>) => {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Vessel_Job');
    ws.addRow(cols); for (const r of rows) ws.addRow(cols.map((c) => ({ ...base, ...r })[c] ?? null));
    return Buffer.from(await wb.xlsx.writeBuffer());
  };
  const dryRun = async (rows: Array<Record<string, any>>) => {
    const fd = new FormData();
    fd.append('file', new Blob([await sheetFile(rows)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'jobs.xlsx');
    fd.append('type', 'jobs'); fd.append('mode', 'update'); fd.append('vesselId', job.vessel_id); fd.append('sheetName', 'Vessel_Job');
    const r = await fetch(`${BASE}/bulk/dry-run`, { method: 'POST', headers: idHeaders, body: fd });
    const json: any = await r.json().catch(() => null);
    console.log(`   → dry-run ← ${r.status} summary ${JSON.stringify(json?.summary ?? json)?.slice(0, 160)}`);
    return json;
  };
  const doImport = async (fileToken: string, rowIndices?: number[]) => {
    const r = await fetch(`${BASE}/bulk/import`, { method: 'POST', headers: { ...idHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileToken, type: 'jobs', mode: 'update', vesselId: job.vessel_id, ...(rowIndices ? { rowIndices } : {}) }) });
    const text = await r.text();
    console.log(`   → import ← ${r.status} ${text.slice(0, 200).replace(/\s+/g, ' ')}`);
    return { status: r.status, text };
  };
  const jobNow = async () => (await sql(`SELECT office_reviewer_role_ruids roles, office_reviewer_rule rule, job_title, approver FROM jobs WHERE juuid=$1`, [job.juuid]))[0];
  const rowErrors = (json: any, i: number): string => JSON.stringify((json?.rows ?? [])[i]?.errors ?? []);

  hr('2. preview refuses bad values, row by row');
  const bad = await dryRun([
    { 'Office Reviewer': shore[0].assigned_role, 'Office Reviewer Rule': 'Both' },
    { 'Office Reviewer': `${shore[0].assigned_role}; ${ship.assigned_role}` },
    { 'Office Reviewer': 'No Such Role 9731' },
  ]);
  check('unknown rule → row error', /Allowed values: Any one, All/.test(rowErrors(bad, 0)));
  check('vessel role → row error (shore roles only)', /shore \(office\) roles only/.test(rowErrors(bad, 1)));
  check('unknown role name → row error', /was not found in the active roles/.test(rowErrors(bad, 2)));
  if (bad?.rows) for (let i = 0; i < 3; i++) console.log(`   row ${i + 1}: ${rowErrors(bad, i).slice(0, 220)}`);

  hr('3. two shore roles + All are saved on the Job');
  const good = await dryRun([{ 'Office Reviewer': `${shore[1].assigned_role.toUpperCase()} ; ${shore[0].assigned_role}`, 'Office Reviewer Rule': 'All' }]);
  check('preview has no error for the row', rowErrors(good, 0) === '[]');
  if (rowErrors(good, 0) !== '[]') console.log(`   row errors: ${rowErrors(good, 0).slice(0, 400)}`);
  const imp = await doImport(good?.fileToken);
  const after = await jobNow();
  check('import succeeded', imp.status === 200);
  check('Job now has both roles', JSON.stringify((after.roles ?? []).slice().sort()) === JSON.stringify(shore.map((r: any) => r.ruid).sort()));
  check('Job rule is All', after.rule === 'all');

  hr('4. blank cells leave the Job\'s Office Reviewer unchanged');
  const blank = await dryRun([{}]);
  await doImport(blank?.fileToken);
  const after2 = await jobNow();
  check('roles unchanged after a re-import with blank cells', JSON.stringify(after2.roles) === JSON.stringify(after.roles) && after2.rule === 'all');

  hr('5. roles given, rule blank → Any one');
  const anyOne = await dryRun([{ 'Office Reviewer': shore[0].assigned_role }]);
  await doImport(anyOne?.fileToken);
  const after3 = await jobNow();
  check('one role, rule Any one', (after3.roles ?? []).length === 1 && after3.roles[0] === shore[0].ruid && after3.rule === 'any');
})()
  .catch((e) => { console.error('ERROR', e); fails++; })
  .finally(async () => {
    if (backup) {
      const keys = Object.keys(backup).filter((k) => k !== 'id' && k !== 'juuid');
      const jsonCols = new Set((await sql(`SELECT column_name FROM information_schema.columns WHERE table_name='jobs' AND data_type IN ('jsonb','json')`)).map((r: any) => r.column_name));
      await sql(`UPDATE jobs SET ${keys.map((k, i) => `"${k}"=$${i + 2}${jsonCols.has(k) ? '::jsonb' : ''}`).join(', ')} WHERE juuid=$1`,
        [backup.juuid, ...keys.map((k) => (jsonCols.has(k) && backup[k] != null ? JSON.stringify(backup[k]) : backup[k]))])
        .then(() => console.log('\n   Job row restored')).catch((e) => console.error('RESTORE FAILED', e));
    }
    if (addedMasterListIds.length) {
      await sql(`DELETE FROM master_lists WHERE id = ANY($1::int[])`, [addedMasterListIds])
        .then(() => console.log('   Master List values added for the run removed')).catch((e) => console.error('MASTER LIST CLEANUP FAILED', e));
    }
    console.log(`\n${passes} passed, ${fails} failed`);
    await pool.end();
    process.exit(fails ? 1 : 0);
  });
