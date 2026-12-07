# Defects Log Table-Only Data Optimization Investigation

Date: 7 December 2026

Status: Investigation only. No application implementation has been approved or performed as part of this investigation.

## Purpose and scope

Investigate fetching only the fields needed by the Defects Log table.

The owner explicitly limited the impact to **Defects Log table data**. Any future implementation must preserve full-record forms, exports, other screens, permissions, access, authentication, approvals, and sync.

No application code, database records, settings, or schema were changed during the investigation. The proposed field contract and implementation approach below are recommendations, not implemented behaviour.

## Executive conclusion

The ordinary paged table response can be substantially smaller without reducing the data available to View/Edit forms or exports.

The optimization must be isolated to the table's read query and response, not the stored defect record or shared full-record loading.

It is not sufficient to remove attachment fields blindly. Computed status, the initially hidden action-description column, and the Link action have dependencies that must be retained or safely summarized.

## Current loading behaviour

The paged reader currently selects every defect column for each returned table row, including attachments, actions, extension history, and audit data.

Both ordinary loading paths return full records:

1. Unfiltered page loading.
2. Filtered/search loading, after matching record IDs.

The filtering scan already uses selected fields. The main optimization opportunity is the final row-data query and response, not changing matching, counting, ordering, or pagination rules.

### Relevant source paths

- `server/modules/defects/paging/defectLogReader.ts`
- `server/modules/defects/paging/defectLogController.ts`
- `client/src/pages/defects/useDefectLogPage.ts`
- `client/src/pages/defects/DefectsLogWithTabs.tsx`

## Candidate table-data contract

The initial candidate contains 16 fields, including one derived value:

| Purpose | Fields |
| --- | --- |
| Visible and available table columns | `id`, `vesselName`, `issueDate`, `category`, `componentHardwareLevel3`, `description`, `actionTakenRequested`, `targetCloseDate`, `dateCompleted`, `status`, `priority` |
| CoC badge | `is_coc` |
| Computed status and verification button | `verified`, `isDeferred` |
| Existing Link action | `linkedDefects` |
| Whether an action exists | Derived `hasActions` boolean |

Keep the existing response metadata: `total`, `page`, `pageSize`, and `totalPages`.

Internal fields such as vessel ID and internal UUID must continue to support database scoping and ordering even when they are not needed in the table response.

### Dependencies that must not be lost

#### Hidden action-description column

`actionTakenRequested` must remain available. Its column is initially hidden, but the user can enable it.

The ordinary reader currently derives its display value from the first action's nonempty string description, falling back to the saved action description when needed. Preserve the existing ordinary-list malformed-data handling and fallback rules.

Do not change the separate export normalization or its existing error behaviour under this optimization.

#### Raw and computed status

Keep raw `status`: the grid's column filtering and sorting use its field value, while the renderer displays a computed status.

Computed status also depends on:

- `verified`
- `dateCompleted`
- `targetCloseDate`
- `isDeferred`
- Whether `actions` is an array containing at least one element

Simply omitting `actions` would incorrectly turn some “In Progress” labels into “Reported”.

A compact response can carry `hasActions` instead of complete action objects, but the Defects Log renderer would need a table-local adaptation that preserves the shared status policy. Do not change shared status behaviour for other consumers.

Retain the existing date and timezone behaviour, including status colours.

Relevant references:

- `client/src/lib/defectStatusUtils.ts`
- `shared/defectStatus.ts`

#### Existing row actions

- View and Edit use the row's defect ID.
- Delete uses the defect ID and existing confirmation behaviour.
- Verify/unverify use the ID and verification state; their existing update payloads and permission checks must remain unchanged.
- Link uses the ID and `linkedDefects`; keep the existing linked IDs so opening the modal retains current selections.

Use a dedicated table-row type rather than pretending that a compact object is a complete `Defect`.

## Fields that can be excluded from the ordinary table response

Subject to the dependency-preservation checks above, the table does not need:

- Attachment collections or inline file contents.
- Complete action objects and their evidence.
- Target-date extension history.
- Audit trail and notes.
- Full reporting, analysis, closure, and approval-detail fields.
- Other equipment/form fields not consumed by the table.

Derive the required action-presence flag and first-action description without returning complete action objects.

Preserve full `description` and `actionTakenRequested` values and existing filter/tooltip behaviour. Do not silently truncate text, strip HTML content differently, or remove embedded content as part of simple field selection. Retained text can itself be large, so a compact field contract does not guarantee a small response for every record.

## Read-only sample measurements

The existing Replit development API response was fetched read-only. A candidate response was then calculated in memory from the returned records; no optimized SQL query or production change was executed.

| Measurement | Existing response | Candidate response |
| --- | ---: | ---: |
| Records | 14 | 14 |
| Fields per row | 109 | 16 |
| JSON size | 45,988 bytes | 5,367 bytes |

Candidate reduction for this sample: **88.3%**.

The original response was read successfully with HTTP 200. The observed sample read and local processing took approximately 137 ms in that run; this is not an optimized-query benchmark or a rendering measurement.

Largest aggregate field-value sizes in this sample:

| Field | Aggregate JSON value bytes |
| --- | ---: |
| `targetDateExtensions` | 2,432 |
| `attachments` | 2,421 |
| `componentHardwareLevel1` | 1,155 |
| `partAAttachments` | 988 |
| `actions` | 931 |
| `auditTrail` | 760 |
| `duuid` | 532 |
| `vesselId` | 532 |
| `componentId` | 532 |
| `componentHardwareId` | 532 |

These per-field figures count serialized values only, not field names or enclosing JSON punctuation. They are not a complete accounting of response size.

### Measurement limitations

- This is a 14-record Replit sample, not the external DEV server's dataset.
- The owner previously supplied a DEV capture showing approximately 20 MB and 34.06 seconds for 100 records.
- The sample does not establish which fields dominate that DEV response.
- The 88.3% reduction must not be extrapolated directly into a DEV response time or guaranteed percentage reduction.
- Field selection can reduce transfer, serialization, parsing, and browser memory, but server waiting and full-scope matching/counting may still dominate.
- Future measurement should separate server waiting/TTFB, content download, parsing, and rendering and use comparable scopes and representative record sizes.

## Recommended isolation boundary

Use an explicit table-only projection option on the existing paged endpoint.

1. Only Defects Log table requests opt into the compact response.
2. Requests without that option retain their existing contract.
3. Explicit export requests retain the full-result/full-data branch, regardless of any table projection option.
4. Select required columns in the database query, rather than fetching everything and deleting fields afterward.
5. Use a dedicated compact table-row TypeScript contract.
6. Keep compact-list cache entries distinguishable from previous full-list response shapes and full-record detail entries.
7. Preserve existing broad defect-query invalidation after actions.
8. Adapt action-presence consumption only within the Defects Log presentation, without changing the shared status policy.

The exact query parameter name and types should be settled in a separately approved implementation task.

## Likely production change surface

| File / function | Limited responsibility |
| --- | --- |
| `defectLogReader.ts` / `readDefectLog` | Separate compact ordinary-table projection from full export reads on both ordinary loading paths |
| `defectLogController.ts` / `getDefectLogPage` | Validate and forward the explicit table-only option while preserving existing callers and exports |
| `useDefectLogPage.ts` / fetch function, hook, and types | Distinguish compact table data, full export data, and cache identity |
| `DefectsLogWithTabs.tsx` / table presentation and local row types | Consume compact rows while preserving columns, status, existing action inputs, and loading consistency |
| Dedicated table-data type/helper, if needed | Define only the list contract and local presentation adaptation; no database-schema change |

This is a prospective scope, not permission to implement it or to change any protected area.

## Explicitly protected functionality

### Full View/Edit forms

The table handlers pass only the defect ID to `DefectModal`.

The modal separately fetches the complete record from:

`GET /technical/api/defects/:id`

It then supplies the full record to `DefectFormWizard`.

Leave these form components, their detail endpoint, form hydration, validation, saving, actions, attachments, and approval presentation unchanged.

### Exports

The screen's export helper separately requests complete results using the explicit export branch, then applies the existing export/grid-filter rules.

Keep CSV, Excel, and PDF contents, full-result reach, status calculation, columns, formatting, batching, and error behaviour unchanged.

Do not generate exports from compact page rows.

### Link modal

Retain `linkedDefects` in the compact row.

The Link modal has its own full-list request. Leave that request and the modal's behaviour unchanged. This optimization would not address the Link modal's separate loading cost.

### Other protected areas

No changes to:

- Permissions, access, authentication, identity headers, tenant routing, role rules, or vessel assignment.
- Approval routing, extensions, verification/closure business policy, or approval sweeps.
- Ship–shore sync, payloads, metadata, scheduling, conflicts, or replication.
- Stored defect records, file bytes, attachment storage, schema, migrations, imports, or data repair.
- CoC, dashboard, recurring defects, or any other screen.
- Search/filter meaning, matching scope, ordering, counts, page sizes, cancellation, Retry, or error handling.
- Shared table components, global status helpers, dependencies, or runtime configuration.

## Regression assessment and required verification

| Risk | Required verification before accepting implementation |
| --- | --- |
| Missing visible or hidden values | Compare all table columns and tooltips against full records, including enabled hidden action text |
| Changed status | Verify identical labels and colours across verification, completion, overdue, deferred, action-present, and reported cases |
| Malformed actions | Preserve ordinary-list fallback and presence semantics for null, non-array, empty, malformed first elements, and valid actions |
| Changed filtering/sorting | Preserve raw `status`, date handling, column filters, sorting, grouping, full-scope matching, totals, and stable ordering |
| Row-action breakage | Verify ID-based View/Edit, existing linked IDs, delete confirmation, verify/unverify payloads, and permission-controlled buttons |
| Partial data reaching forms | Confirm the unchanged separate full-record request and full form data; do not treat compact rows as complete defects |
| Export truncation or field loss | Verify complete CSV/Excel/PDF exports from later pages and every selected page size, with existing grid filters |
| Wrong projection branch | Test both ordinary read paths, omitted-option compatibility, explicit compact requests, and export precedence |
| Cache shape collisions | Separate compact/full identities; verify transitions, retries, invalidation, clamping, and stale/late responses |
| Inconsistent loading | Keep rows, loading indicators, counts, range labels, and navigation consistent with the same response |
| Hidden heavy reads | Inspect ordinary SQL to confirm unnecessary full-record columns are not fetched before response projection |
| Unintended writes or broader changes | Use read-only checks, mocked writes, or rolled-back fixtures; inspect the final protected-area diff |

Also:

- Preserve the current TypeScript baseline.
- Measure representative response bytes and timing phases before and after.
- Keep signed-in application verification distinct from isolated component fixtures with identity or form-body doubles.
- Report unavailable authenticated or external DEV checks as limitations, not passes.
- Do not promise zero regressions or a fixed speedup before implementation and verification.

## Approval boundary

This document saves the investigation only.

Any implementation must first be captured in a fixed-scope task/plan and approved by the owner. If implementation requires changes outside ordinary Defects Log table data and its local consumption contract, stop and seek separate approval.
