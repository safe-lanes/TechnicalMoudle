# Work Orders table server paging verification

## Scope and implementation

Only the main Work Orders table uses the additive
`GET /technical/api/work-orders/list-page` endpoint. It follows the original
application-server paging approach: existing current enrichment, full-scope
metadata, current filters and approved sorting, filtered effective-tier counts,
then a page slice. No old file or commit was restored wholesale.

The full selected scope is still processed on the application server for each
uncached list request. Only page items and metadata are transferred to the
browser. This is not SQL LIMIT/OFFSET optimization or a claim of constant server
cost as vessel datasets grow.

The screen sends the same read criteria as its retained independent reads, plus
page and page size. Account, vessel scope and the complete request URL are in the
query key, after the original `/technical/api/work-orders` array-key element and
a table-specific discriminator. Both existing array-prefix invalidation from
forms and URL-predicate invalidation refresh these pages, including inactive
cached pages. Existing cancellation, mount refresh,
filter resets, persisted navigation and loading/error/empty presentation remain.
No full-array or SQL fallback runs if the new list request fails.

The list's pure derivation helpers were extracted into a browser-independent
table-only module. Their previous client exports, including the independent
full-array transport helper, remain available. Server period/date interpretation
uses the initiating browser's timezone without modifying the process timezone.
This includes DST, Running Hours day limits, offsetless ISO datetimes and the
earlier-date choice used for Dual Frequency sorting; returned date fields are not
rewritten.

## Explicitly unchanged

- Existing SQL pager, base endpoint's page-parameter alias and raw-array response.
- SQL projection/repository, export and Review Queue services, Component Jobs
  availability, observer and status comparison.
- Work Order actions, enrichment, status/RH/business calculations, attachments,
  Planner, permissions, authentication, other modules and global query/grid code.
- Schema, indexes, migrations, synchronization and runtime environment settings.
- Shared legacy filter and query-validation implementations.

No identity, role, master-user mapping, assignment-table or readiness gate was
added, removed or strengthened. The additive handler inherits the same mounted
request context as the current raw-array list and reuses the existing paging
input schema/error formatting. It does not call the SQL scope resolver or read
master-user assignment tables. Selected vessel IDs remain client-supplied
selection criteria; explicitly empty selections cannot widen to all vessels.

## Automated verification

- TypeScript: zero diagnostics before and after.
- Six focused Vitest files: **143 passing tests**. Coverage includes complete
  ordering and traversal for seven tabs, every supported sort/direction, combined
  filters, metadata/tier counts, empty scopes, account/scope/request cancellation,
  array-prefix/predicate invalidation of active and inactive pages under the
  two-minute freshness policy, explicit API errors, unchanged routes and no new
  identity gate.
- Browser-local comparison fixtures run with eastern, western, UTC and DST zones
  against a different server timezone. Both calendar and Running Hours cases,
  date-only/offsetless dates, quarter/month/year boundaries and Dual Frequency
  sorting are covered.
- PostgreSQL integration suite: **14 passing groups**. Only connection-local TEMP
  fixtures are written. It exercises real enrichment and both pagers, counts,
  scope selection, timezone parity, complete queues over 200 records, Excel/PDF
  exports and Component Jobs workbook parity.
- Production build passed; existing bundle-size warnings remain.
- Existing SQL/shared consumer implementations were checked against the starting
  revision and left unchanged.

Commands:

```text
npx tsc --noEmit --pretty false
npx vitest run server/modules/work-orders/__tests__/workOrderTablePaging.test.ts server/modules/work-orders/__tests__/workOrdersFullList.test.ts server/modules/work-orders/__tests__/workOrderPagingBaseline.test.ts server/modules/work-orders/__tests__/workOrderObservation.test.ts server/modules/work-orders/__tests__/workOrderPagingContract.test.ts server/modules/work-orders/__tests__/workOrderDueDisplay.test.ts
node --import tsx tests/db/work-orders-pagination.test.ts
node --import tsx tests/db/work-orders-table-page-profile.ts
npm run build
```

## Read-only service measurements

Replit development data, Overdue tab, default sorting, page size 10, three
iterations per path with alternating order. These are service times, not HTTP,
production or cold-start timings. Sizes are uncompressed serialized JSON bytes.
The profile asserts row ordering, page membership, totals, badges and second-page
behavior against the current full-list derivation.

| Scope | Scoped rows | Table pager median | SQL pager median | Full-array median | Table envelope | Full array |
|---|---:|---:|---:|---:|---:|---:|
| Largest populated vessel | 220 | 61.08 ms | 595.35 ms | 55.94 ms | 45,057 bytes | 1,063,202 bytes |
| Selected two-vessel scope | 221 | 61.41 ms | 438.82 ms | 53.68 ms | 45,057 bytes | 1,067,081 bytes |
| All vessels | 682 | 177.79 ms | 1,423.93 ms | 200.32 ms | 47,707 bytes | 3,337,660 bytes |

All three table samples returned ten rows; second-page samples also returned ten.
The selected dataset IDs and raw records are intentionally absent from the report.

## Browser and HTTP verification

Used installed Chromium with the application's natural development session; no
authentication bypass, synthetic identity headers or local-storage identity
injection. A browser request guard blocked non-read API operations throughout
interactive verification; zero mutation attempts and zero page exceptions were
observed in the completed focused UI pass.

- Opened the existing populated Vessel 6 selection through the visible picker.
- All seven tabs loaded: Scheduled 3, Due 3, Overdue 185, Postponed 1, Unplanned
  0, Pending Approval 1 and Completed 3. These are observed development counts,
  not assertions about other installations.
- Overdue returned ten records rather than the vessel's 196-record raw array.
- Verified page 2, changing page size to 20, search/no-match/clear and column
  sorting. Fresh cached table criteria can reuse cached results under the
  application's unchanged query policy.
- Opened a page-2 record, navigated back and confirmed page 2 was restored.
- Held a list request to confirm the grid loading overlay, then returned a
  controlled 503 to confirm the error state rather than a misleading empty list.
- Screenshot inspection showed the working populated table with server metadata
  and paging controls. The existing AG Grid trial-license/instrumentation
  warnings remain unrelated.

Browser HTTP comparison used the same selected vessel, Overdue, page 1, size 10,
three reads per endpoint with `cache: no-store`, consuming the complete body:

| Path | Median HTTP/body time | Response bytes | Returned records |
|---|---:|---:|---:|
| New table pager | 69.1 ms | 51,230 | 10 |
| Retained SQL pager | 598.0 ms | 51,249 | 10 |
| Existing raw-array list | 135.0 ms | 956,944 | 196 |

Browser measurements include the development proxy and body consumption; they
must not be substituted for isolated service timings or external-server results.

## Environment and verification limits

The running Replit instance remains **SHIP-DEV**, with its existing development
authentication configuration. No Ship/Shore configuration was changed.
Controller tests cover absent mapping and both Office/Ship contexts without new
identity gates; real Ship and Shore production identities were not exercised.
An independently running Shore installation and the owner's external testing
server were not available for this verification. No claim is made that their
timings or every production scenario match these results.

No approval, completion, stock, audit or synchronization business action was
invoked by the tests. Normal application startup retains its existing maintenance
and scheduler behavior; no such startup behavior was added by this change.
