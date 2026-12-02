# Work Orders full-list restoration: verification results

## Status and approval gate

Implemented for the **main Work Orders list only**. The application was stopped
before the first source/test edit and remained stopped through TypeScript,
focused tests and the production build.

After the owner explicitly approved the verification stage, the application was
restarted once and browser checks passed in the existing development context.
Publishing was not performed. This report is not a claim that the external shore
or ship installation has been tested, nor a guarantee of zero regressions.

## Changed behavior

- The list calls the existing no-page `/technical/api/work-orders` endpoint with
  the existing selected-vessel/My Vessels parameters.
- Tab changes, toolbar filters, search, sorting and page changes derive their
  results locally rather than issuing another Work Orders list request.
- Badges/rank options use the complete loaded scope. Tier cards use all filtered
  rows and the existing per-vessel effective approval-tier policy. Pagination is
  last.
- A page-local adapter preserves the approved SQL default/explicit ordering,
  including empty/invalid dates, submitted dates and stable ties. It does not
  change the independent shared legacy comparator.
- The existing grid loading support is connected. Failed requests show an error;
  disabled scopes have explanatory empty states.
- Account/vessel cache identities, cancellation, mount refresh and existing
  invalidation prefixes remain supported. No previous-scope placeholder rows are
  used.

## Deliberately unchanged

No production backend/shared file, shared grid, VesselContext, auth/permission
code, database schema/data, migration, sync code or package/configuration changed.
No assignment-table check was added/restored.

Exports/downloads, Review Queue, Component Jobs availability, form/action
handlers, page-size/list-state persistence and grid header-filter scope remain
unchanged. Stores, Spares and other modules remain unchanged.

The observer and shore comparison retain their shared SQL implementation. The
UI does **not** read `current_status` or `current_status_at`.

**Existing export scope matters:** ordinary Work Order exports intentionally
export the full scope in default order, not the selected tab/toolbar/sort.
Postponed and Unplanned retain their existing filtered scope. The export
identifier/order comparison uses those existing semantics; it does not impose
new grid/export behavior. Review Queue still uses its existing filtered order.

## Verification completed

| Check | Result |
| --- | --- |
| TypeScript baseline | Passed, zero errors |
| TypeScript after application changes | Passed, zero errors |
| Focused Vitest suites | 4 files, 112 tests passed |
| Isolated PostgreSQL integration | 13 groups passed; writes confined to connection-local temporary fixtures |
| Development hydration baseline | 682 legacy/projected rows; no differences in checked hydrated fields |
| Read-only My Vessels comparison | 221 rows; complete membership, Pending Approval order/totals, badges and empty sentinel passed |
| Production build | Passed; large-bundle warnings remain |
| Approved application restart | Passed; port 5000 served, migrations applied: zero |
| Browser list/navigation checks | Passed with 196 existing rows; no API failures or uncaught page exceptions |
| Browser loading/error/empty states | Passed, including a browser-intercepted controlled 503 |

Focused coverage includes seven tabs, metadata before paging, literal search,
combined filters, browser-local periods across eastern/western timezones and DST,
fixed-clock calendar/leap/year/RH boundaries, every supported sort/direction,
malformed/missing/submitted dates, effective tiers, page boundaries, complete
queues beyond 200 rows, XLSX/PDF and Component Jobs export compatibility.

Query-observer tests cover local-navigation request counts, compatibility with
the existing mutation invalidation prefix, disabled scopes, account/vessel cache
separation, aborted obsolete requests, malformed responses and API failures.
These mock refresh calls do not execute live workflow mutations.

An existing integration expectation still required assignment-table filtering
that the owner had already removed before this task. The baseline reproduced
that failure. Only the test expectation was corrected; no access check or
production resolver was changed.

Reproduce with:

```sh
npx tsc --noEmit --pretty false
npx vitest run server/modules/work-orders/__tests__/workOrdersFullList.test.ts server/modules/work-orders/__tests__/workOrderPagingBaseline.test.ts server/modules/work-orders/__tests__/workOrderObservation.test.ts server/modules/work-orders/__tests__/workOrderPagingContract.test.ts
node --import tsx tests/db/work-orders-pagination.test.ts
node --import tsx tests/db/work-orders-pagination-parity.ts --profile
node --import tsx tests/db/work-orders-full-list-profile.ts
npm run build
```

Do not start the application as part of these commands before owner approval.

## Measured performance and tradeoff

Development snapshot measured on 2026-12-02, with the application stopped.
These are paired **service/enrichment medians of three runs**, not HTTP,
network-transfer or browser-render timings. The paged service remains unchanged.
Scheduled tab, page size 10:

| Dataset | Full rows | Paged service | Full-list service | Local metadata/filter/order/slice | Paged bytes | Full-list bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Smallest populated vessel | 1 | 52.66 ms | 11.17 ms | 0.04 ms | 4,209 | 3,888 |
| Largest populated vessel | 220 | 545.04 ms | 73.40 ms | 0.30 ms | 16,718 | 1,063,202 |
| All vessels | 682 | 1,450.37 ms | 196.51 ms | 0.87 ms | 42,047 | 3,337,660 |

Payload sizes are uncompressed JSON. The restored method was faster at the
service layer in this snapshot, but transfers substantially more data for larger
scopes. A slow ship connection may offset or reverse the initial-load benefit.
There is no new cap, partial download or silent fallback.

A synthetic **10,000 eligible Scheduled rows** stress case performed 20 local
filter/sort/slice operations: median 192 ms, maximum 232.03 ms in Node. This is
not a browser benchmark; it identifies a risk of noticeable pauses for much
larger scopes. Memory use and signed-in browser rendering still require browser
measurement after approved startup.

## Approved browser checks

The running app was exercised through its Replit development URL using the
existing development user context. No identity/assignment storage was injected,
no auth bypass was added, and no ship/shore environment setting was changed.

- An existing vessel selected through the picker returned 196 rows. Tab counts
  matched complete-array derivation: Scheduled 3, Due 3, Overdue 185,
  Postponed 1, Unplanned 0, Pending Approval 1 and Completed 3.
- After the initial default-scope and selected-vessel loads (two list requests),
  visiting all seven tabs, moving to page 2, searching, clearing and sorting
  left the list-request count at two. There were zero `/work-orders/paged`
  requests, API failures or uncaught page exceptions in that journey.
- A held browser-intercepted list response showed the grid loading overlay.
  Returning a controlled 503 showed the error state, not the empty-success
  message. This was a client-side verification response, not a server failure.
- A subsequent genuine successful empty response showed the empty state.
- Opening a Work Order from page 2 navigated to its detail route. Browser Back
  restored page 2 and its row range.
- One development-browser timing sample for the 196-row scope measured 669 ms
  from selecting the vessel through visible rows and two animation frames;
  its list request/response occupied 154 ms. An Overdue-tab change through
  visible rows and paint measured 349 ms. These include Playwright interaction
  and assertion waits, are not isolated React render times, and have no
  before-change browser baseline.
- Both browser journeys blocked non-read API methods as a safety measure. Zero
  mutation attempts occurred; no live workflow actions were executed.

Startup completed without a fatal error; zero migrations were applied. Existing
AG Grid trial-license/instrumentation warnings remain outside this loading task.

## Limits

External-server performance, a real shore-user login, offline network transport,
and browser rendering/memory behavior with 10,000 real Work Orders were not
verified. Existing mutation handlers were left unchanged; their list-refresh
wiring was tested with mocked invalidations, not live saves/approvals.
