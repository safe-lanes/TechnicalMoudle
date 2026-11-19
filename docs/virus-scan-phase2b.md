# Phase 2B UI upload scanning

## Approved scope

New user uploads on shore only. The gate reuses the existing configured scanner, verdict parser, deadline, queue and safe logging. It does not scan existing files, ship-originated files, sync/provisioning, downloads, external links or Base64/data-URI JSON saves.

Routes under `/technical/api`:

| Route | Placement |
| --- | --- |
| `POST /section-h-entries/:entryUuid/attachments` | Read-only access/quota/exact-retry checks; scan outside the transaction; recheck under the existing lock; save unchanged |
| `POST /vessels/:vesselId/work-instruction-files/upload` | Bounded memory intake; existing PDF/duplicate checks; individual scan; existing save |
| `POST /bulk/sheets`, `/bulk/dry-run` | Existing permission and multipart checks; scan before parser/cache/controller |
| `POST /bulk/class-regulatory/sheets`, `/bulk/class-regulatory/dry-run` | Existing office/vessel checks; scan before workbook parsing/preview caching |
| `POST /bulk/locations/import-stream`, `/bulk/rotational-items/import-stream` | Existing permission/multipart checks; scan before the handler opens its event stream |

Direct Makers/SFI/non-streaming Locations import APIs were not added: no live UI consumer was established for those paths. The owner subsequently approved adding the existing shore scan gate to General `POST /upload-document` and Work Order `POST /work-orders/:workOrderId/documents` uploads, without changing permissions. Both now scan after multipart intake and before the existing save controller. Their UI upload callers show progress, green confirmation only for a clean response, and safe scan errors. Separate authorization work remains outside this integration. Do not claim universal attachment coverage.

No new route, table, column, migration, persisted scan marker or sync protocol was added.

## Responses and user feedback

- Single scans: `X-File-Scan`, `X-File-Scan-Ref`, `X-File-Scan-Ms`. Header exposure is merged locally, not globally.
- The existing successful attachment JSON is unchanged. Scan failures return 422 `FILE_REJECTED_BY_SCAN` or 503 `FILE_SCAN_UNAVAILABLE`, with safe text and top-level `scanRef`.
- Bulk PDFs retain `uploaded`, `skipped`, `refused`. The additional response-only `fileScanResults` contains input index, original filename, result and local scan reference/duration where a scan happened. Nothing is copied into stored attachment records.
- `not_scanned` is a bulk per-file result for duplicate/invalid/unprocessed inputs; it is not a value of `X-File-Scan`. Header `skipped` is reserved for a confirmed ship exemption on routes that already permit ship uploads.
- A verified Section H committed retry returns the existing JSON/status and `X-File-Upload-Replayed: true`, without a new scan or write. No scan headers are invented. If an identical concurrent commit is discovered only after scanning, both real scan and replay information remain truthful.
- UI progress is followed by green scan confirmation, a safe scan error, or “Already saved.” Scan success is separate from save/import success. Streaming clients preserve the existing JSON-error handling before SSE; fast successful imports retain a visible green scan confirmation.
- Section H's transport throws HTTP-status-prefixed JSON. Only the two known scan-error contracts are mapped to canonical scan messages; unrelated errors retain their existing handlers.
- Never return scanner URL/key, raw response, internal scan ID or malware name.

## Bulk PDF admission

- 25 MiB per file, 100 files maximum, 100 MiB combined file bytes.
- Combined bytes are counted while multipart chunks arrive, before buffer concatenation. The parser also bounds fields and parts.
- One active bulk-PDF request per process, held through the response, not just body parsing. Another request receives 429 and `Retry-After`.
- An excess batch receives 413 before the save handler; an excess individual file receives 400. Equality at the advertised byte limits is accepted.
- Files scan sequentially within an admitted batch. Rejected/unavailable files are refused individually; prior saved clean files and duplicate outcomes remain visible.
- Unknown storage/database failure is logged safely, stops remaining processing and returns existing completed outcomes plus explicit refused/unprocessed files. It is not silently treated as a scan rejection.
- Cancellation during the scanner wait is forwarded. No database write transaction is held during that wait.

## Preview cache trust

Standard preview-cache entries have one production constructor in `bulkController.dryRun`; Class/Regulatory previews have one in `previewSectionHImport`, reached by the gated route. The normal UI submits separate bytes for sheets and dry-run, so both upload requests scan. Final token-based import uses the exact bytes held server-side and does not scan again.

Existing binding/permission behavior is preserved; this release does not redesign standard import-cache authorization. No alternative production cache constructor was found in the scoped trace. Any future cache producer must pass the same upload gate before retaining bytes.

## Verification

Isolated tests cover scanner results, headers/log correlation, no-write ordering, Section H exact and concurrent retries, changed content/vessel, quota/access changes after scanning, mixed PDF outcomes, cancellation, chunked intake, size boundaries, admission release and regression behavior.

The focused automated suites passed 297 checks in total, including the later scan-message and exact-limit boundary checks. TypeScript and the production build passed; only existing build/license/tooling warnings remain.

Browser tests intercept upload responses and block all other non-GET requests, so they do not save files or import user records. Seventeen scenarios passed across standard and Class/Regulatory sheet/preview screens, mixed bulk PDF results, both streaming screens, and the real Section H attachment component. The Section H component was mounted in the browser with fixture parent/access data; full Component Register navigation was not tested. Clean/rejected/unavailable/replayed component responses were verified, including retained retry input and no false clean toast. Section H service/controller checks also use isolated database/storage doubles.

No PostgreSQL integration suites were run for this verification. No live EICAR upload or scanner-engine acceptance test was run; the scanner team owns engine acceptance.

### Isolated intake measurement, 2026-11-19

The HTTP client and intake server ran in the same Node process; there was no scanner call, storage or database write. These figures are not production-scanner latency or a server-only memory measurement.

| Case | HTTP | Elapsed | Process peak RSS | Save-handler calls |
| --- | --- | --- | --- | --- |
| 1 MiB warm-up | 200 | 80 ms | 94 MiB | 1 |
| Four 24 MiB files, 96 MiB combined | 200 | 520 ms | 318 MiB | 1 |
| Four 25 MiB files, exactly 100 MiB | 200 | 453 ms | 342 MiB | 1 |
| Five 24 MiB files, 120 MiB combined | 413 | 475 ms | 343 MiB | 0 |
| One 25 MiB + 1 byte file | 400 | 125 ms | 335 MiB | 0 |

Production/UAT must measure the whole application, scanner/proxy limits, real latency and concurrent single-upload traffic before approving release capacity. Memory figures above also include the synthetic client and prior allocations.

## Cutover: review required, not executed

1. Review the installation/tenant/module scope, scanner configuration and confirmed shore identity.
2. Pause affected upload and cached-commit operations and prevent old writers during cutover.
3. Inventory pre-deployment uncommitted previews and temporary uploads. Check committed references before considering any file deletion.
4. Invalidate only approved uncommitted state for the modules being enabled. Preserve committed files, import history, completed-import originals and sync files.
5. Tell users to reselect unsaved files or regenerate previews. Normal process restarts also discard in-memory previews.
6. Verify covered upload behavior and reopen only after the gate works.

No cleanup command or deletion was executed as part of the implementation. No deployment was performed. Startup and ordinary in-memory-cache restart behavior are unchanged.

## Failure and rollback

Covered shore uploads fail closed. Nobody may enable an unscanned-upload fallback. If rolling back code, keep affected uploads blocked at an enforcement point that survives the rollback until a working scan gate is restored. Downloads and unrelated work may continue. There is no schema rollback.
