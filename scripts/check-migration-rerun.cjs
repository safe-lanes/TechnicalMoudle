// Runs one migration file again on a *_test database and reports whether the second run changed anything.
// A migration must be a clean no-op when its tables and rows already exist (Engineering Standards: idempotent).
//   node scripts/check-migration-rerun.cjs migrations/198_pms_form_library.sql [database]
const fs = require('fs');
const { Pool } = require('pg');

const file = process.argv[2];
const db = process.argv[3] || 'pms_ae_test';
if (!file) { console.error('usage: node scripts/check-migration-rerun.cjs <migration.sql> [database]'); process.exit(2); }
if (!db.endsWith('_test')) { console.error(`refusing: database '${db}' is not a *_test database`); process.exit(2); }

const snapshotSql = `
  SELECT 'table ' || c.relname || ' rows=' || (xpath('/row/n/text()', query_to_xml('select count(*) n from ' || quote_ident(c.relname), false, true, '')))[1]::text AS line
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'
  UNION ALL SELECT 'column ' || table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '')
    FROM information_schema.columns WHERE table_schema = 'public'
  UNION ALL SELECT 'index ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
  ORDER BY 1`;

(async () => {
  const pool = new Pool({ connectionString: `postgres://postgres:admin123@localhost:5432/${db}` });
  try {
    const before = (await pool.query(snapshotSql)).rows.map((r) => r.line);
    await pool.query(fs.readFileSync(file, 'utf8'));
    const after = (await pool.query(snapshotSql)).rows.map((r) => r.line);
    const b = new Set(before); const a = new Set(after);
    const added = after.filter((l) => !b.has(l)); const removed = before.filter((l) => !a.has(l));
    console.log(`${file} on ${db}: second run ${added.length + removed.length === 0 ? 'changed nothing (no-op)' : 'CHANGED the database'}`);
    for (const l of added.slice(0, 20)) console.log('  + ' + l);
    for (const l of removed.slice(0, 20)) console.log('  - ' + l);
    process.exitCode = added.length + removed.length === 0 ? 0 : 1;
  } catch (e) { console.error('second run FAILED:', e.message); process.exitCode = 1; }
  finally { await pool.end(); }
})();
