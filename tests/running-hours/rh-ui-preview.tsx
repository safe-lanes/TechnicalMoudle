/**
 * Optional read-only rendering fixture for the REAL result component.
 * No app bootstrap, authentication, APIs, database, timers or scheduler imports.
 * npx tsx tests/running-hours/rh-ui-preview.tsx
 */
import * as React from 'react';
import { createServer } from 'node:http';
import { renderToStaticMarkup } from 'react-dom/server';
import { RhSubmissionResult } from '../../client/src/pages/pms/RhSubmissionResult';
import type { RhSubmissionStatus } from '../../client/src/pages/pms/rhSubmissionQueue';

const states: RhSubmissionStatus[] = ['Saved', 'Failed', 'Unknown', 'Saving'];
const markup = renderToStaticMarkup(
  <main>
    <p className="fixture">ISOLATED UI FIXTURE — no live data or database access</p>
    <h1>Running Hours update results</h1>
    <p>The result controls below use the same component as the Bulk Update screen.</p>
    <p>Unknown values remain locked. Retry reuses the request ID. Discard refreshes RH; it does not cancel a server save.</p>
    <section>
      <header><strong>Component</strong><strong>Entered hours</strong><strong>Result</strong></header>
      {states.map((status, i) => (
        <article key={status}>
          <span>{['Main Engine', 'Generator No. 1', 'Generator No. 2', 'Auxiliary Pump'][i]}</span>
          <input aria-label={`${status} hours`} value={status === 'Saved' ? '' : '10'}
            disabled={status === 'Unknown' || status === 'Saving'} readOnly />
          <RhSubmissionResult id={status} operation={{
            requestId: `fixture-${i}`, payload: { value: 10 }, status,
            message: status === 'Failed' ? 'Confirmed rejection: invalid reading date.' :
              status === 'Unknown' ? 'Response lost. The save may have committed.' : undefined,
          }} ready busy={status === 'Saving'} canEdit retry={() => {}} discard={() => {}} />
        </article>
      ))}
    </section>
    <p>Rendering check only. This fixture does not submit updates or verify the signed-in application.</p>
  </main>,
);
const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Running Hours isolated result rendering</title><style>
*{box-sizing:border-box}body{font:15px system-ui;color:#1f2937;background:#f8fafc;margin:0;padding:32px}
main{max-width:1100px;margin:auto}h1{font-size:25px;color:#1577a9}.fixture{font-size:12px;letter-spacing:.06em}
section{background:white;border:1px solid #d1d5db;border-radius:8px;overflow:hidden;margin:24px 0}
header,article{display:grid;grid-template-columns:1fr 160px 1.4fr;gap:24px;padding:18px}
header{background:#52baf3;color:white}article{border-bottom:1px solid #e5e7eb;align-items:start}
input{width:100%;padding:8px;border:1px solid #d1d5db;border-radius:5px}input:disabled{background:#f3f4f6;color:#6b7280}
button{background:white;border:1px solid #cbd5e1;border-radius:5px;padding:6px 12px;font:inherit;margin:6px 6px 0 0}
button:disabled{opacity:.5}article p{font-size:12px;margin:4px 0;color:#6b7280}
@media(max-width:600px){body{padding:16px}header,article{grid-template-columns:1fr 70px 1fr;gap:10px;padding:12px}}
</style></head><body>${markup}</body></html>`;

createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}).listen(5101, '0.0.0.0', () => console.log('Isolated RH UI fixture listening on 5101 (no database).'));
