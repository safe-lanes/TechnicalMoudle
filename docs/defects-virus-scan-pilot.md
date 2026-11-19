# Shore upload virus scan — Defects and Phase 2A

## Scope and current acceptance result

Both existing Defect staging POST routes use a shared server scan gate for Parts A,
B and C1. Existing identity, permission, vessel, readiness, type and size checks
still run first. A clean result continues through the existing binary/manifest
write and normal commit; no scan metadata or schema changes were added.

The owner subsequently approved Phase 2A for the UI upload paths listed below.
Committed files, ship behavior, sync, provisioning and the remaining
Base64-in-JSON paths are unchanged. Do not claim all shore attachments are covered.
Phase 2B still requires separate owner approval.

**Scanner detection is the external scanner team's responsibility.** During the
implementation check, the supplied UAT endpoint returned HTTP 200 and classified
both a synthetic clean file and the standard EICAR antivirus test sample as
non-infected. The owner explicitly accepted delivery of our integration without
requiring that external team to demonstrate rejection first. Our integration
enforces the API verdict and fails closed on errors; this does not establish
that the upstream antivirus engine detects threats correctly.

The synthetic EICAR request used the standard 68 bytes (no newline), with SHA-256:
`275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f`.
It was sent in multipart field `files`, filename `scan-integration-eicar.txt`,
type `text/plain`, directly to `https://uat.sl-sail.com/api/scan`.
The returned body was:

```json
{"status":true,"data":{"infectedFile":[],"nonInfectedFiles":["scan-integration-eicar.txt"]},"message":"Virus Scan Completed!"}
```

No real user files or application records were used for these scanner probes.
No live EICAR test file was written into application storage.

## Configuration and response contract

- Configure `SCAN_API_URL` using the agreed fixed HTTPS endpoint. No runtime
  default endpoint or bypass.
- `SCAN_TIMEOUT_MS` defaults to 30000, includes queue wait, and must be an integer
  from 1 through 120000. Three calls at most run per process; twelve at most wait.
  An aborted client cancels its pending/in-flight scan. Excess waiting work rejects.
- No authentication was present in the observed UAT request. Do not set
  `SCAN_API_KEY` until the header contract is agreed and implemented; a set key is
  rejected as an unsupported configuration, never silently ignored.
- Accept only HTTP 200 JSON with boolean `status: true`, exact completion message
  `Virus Scan Completed!`, an empty `data.infectedFile` array and exactly one
  `data.nonInfectedFiles` entry equal to the sent filename. Unknown, changed,
  partial, pending or malformed replies never allow storage.
- Any infected entry rejects, even if a clean entry is also present. A well-formed
  nonmatching/empty clean list rejects as not clean. Error responses, oversized
  responses (over 16 KiB), network errors and redirects reject.
- No automatic retry: safe repeat-request behavior has not been confirmed.
- The parser is isolated so a confirmed contract change needs one mapping change
  and corresponding tests, not changes throughout upload modules.
- Confirmed ship installations use the existing ship/shore role resolver and
  never call the scanner. Failed role lookup rejects; UNKNOWN follows the existing
  resolver's shore behavior. User type does not determine the installation role.

Error responses use the existing Defect file error handler and upload dialog:

| Situation | HTTP | Code | Message |
| --- | --- | --- | --- |
| Infected / not confirmed clean in a complete result | 422 | FILE_REJECTED_BY_SCAN | This file could not be verified as safe and was not saved. |
| Unconfigured / unusable response / network / timeout / full queue | 503 | FILE_SCAN_UNAVAILABLE | File safety check is temporarily unavailable. Please try again later. |

Each scan attempt logs its route label, module, byte count, outcome, rejection
reason and duration. No filenames, document contents, credentials or raw upstream
replies are logged. No DB transaction is opened by the scan gate.

## Upload feedback and network diagnostics

The Defect staging and approved Phase 2A upload routes return these scan-gate response headers:

- `X-File-Scan`: `clean`, `rejected`, `unavailable`, or `skipped`.
- `X-File-Scan-Ref`: an application-generated `scn_...` reference matching the
  structured `file-scan` log line; never an upstream scanner identifier.
- `X-File-Scan-Ms`: nonnegative integer milliseconds, including installation-role
  lookup and any queue/scan time, but excluding later staging writes.

The covered routes merge these names into `Access-Control-Expose-Headers`, without
changing which origins may call the application. Successful 201 JSON remains
exactly the attachment descriptor; there is no `scan` object or stored metadata.
Only scan-related 422/503 JSON adds the top-level `scanRef` field, retaining its
existing code and safe message. Validation or permission errors before the scan
gate have no scan verdict. A later storage failure can coexist with a clean scan
header: a scan result does not mean the attachment or defect form was saved.

Confirmed ship skips and failed installation-role lookups also have safe
correlated logs; only a confirmed ship can return `skipped`. Lookup failures are
`unavailable`. No extra scanner request is made for these diagnostics.

In browser Network, inspect the existing attachment upload request's response headers.
The scanner call remains server-to-server and is not a separate browser request.
Do not expose raw upstream replies, URLs, keys, malware names or internal scan IDs
for troubleshooting.

Covered shore upload screens show `Virus scanning…` while waiting, then a green
`Scan successful` toast only for a successful response with `X-File-Scan: clean`.
Certificate/Survey confirmation is shown after their immediate save finishes, so
the save mutation's generic `Updated` toast does not immediately replace it.
Existing rejection/outage error displays remain. Confirmed ship uploads keep
generic upload feedback, never a false claim of having been scanned.

## Approved Phase 2A — existing UI file uploads only

All paths below are under `/technical/api`. The same shared scan gate runs after
the existing checks and before the first upload write:

| UI | POST route | Scan placement |
| --- | --- | --- |
| Certificates attachment dialog | `/certificates/:id/file-upload` | After file validation and applicability lookup; before receipt transaction or file write |
| Surveys attachment dialog | `/surveys/:id/file-upload` | Same shared service as Certificates |
| Component Register / PMS Components document upload | `/component-documents` | After component/vessel checks; before local or object storage |
| Job form Work Instructions, single PDF | `/jobs/:id/work-instructions/upload` | After office/Job/PDF/duplicate checks; before storage, file/link rows and sync queue |

Success JSON, attachment metadata, schema and upload routes remain unchanged.
The owner's subsequent feedback request extends scan toasts, response headers
and scan-error references to the four Phase 2A upload paths. Covered routes use
their existing error display with safe `422 FILE_REJECTED_BY_SCAN` or `503 FILE_SCAN_UNAVAILABLE`
responses. Component and Job upload controllers explicitly preserve these scan
errors rather than letting their generic handler turn them into HTTP 500.

Confirmed ships keep existing behavior: Certificate/Survey and Component uploads
skip scanning; Job Work Instruction writes remain prohibited on ships as before.
Existing size/type rules are unchanged. No rescan occurs on attachment of an
already stored Job PDF or on final Certificate/Survey save.

Bulk Job PDFs use the existing shared storage helper without the single-upload
scan option. Bulk/import routes, Section H, general/Work Order documents, sync
and provisioning are not enabled by Phase 2A.

Isolated Phase 2A tests cover local/object storage, exact bytes and one scan call,
rejection/unavailability before any side effect, safe controller errors, existing
checks, ship behavior and bulk/attach-existing exclusion:

```sh
npx vitest run server/services/__tests__/phase2AUploadScan.test.ts
npx vitest run server/services/__tests__/uploadScanFeedback.test.ts
```

Production cutover remains a separate reviewed operation: invalidate only
pre-cutover uncommitted receipts/files for the module being enabled. Users
reselect unsaved files; committed files are preserved. No temporary uploads or
receipts were cleared during implementation or isolated tests.

## Isolated verification

Run the scanner unit tests, Defect scan/staging tests and existing file-only
commit regression:

```sh
npx vitest run server/services/__tests__/fileScanService.test.ts server/modules/defects/__tests__/defectUploadScan.test.ts server/modules/defects/__tests__/defectFileOnlyPhase1.test.ts --maxWorkers=1
npm run check
npm run build
```

These selected tests mock DB/storage/role/HTTP boundaries; no database test
credentials or live scanner are required. The build and TypeScript check do not
start the application or run migrations.

## UAT gate — after upstream detection is corrected

1. Confirm the scanner directly distinguishes a clean sample from the standard
   EICAR sample using the agreed request and complete-file result contract.
   Detection acceptance belongs to the scanner team and is not a prerequisite
   for delivering this application's integration under the owner's decision.
2. Configure only the shore UAT installation. Verify its actual installation role.
3. For new and existing Defects, upload allowed clean PDF/JPG/PNG files for each
   permitted A/B/C1 path; save and reopen them normally. Test the 5 MiB limit.
4. For each permitted path, verify an explicit rejected scanner verdict leaves no
   staged binary/manifest, DB side effect, field log or sync queue entry, and that
   the upload dialog displays the message while the form retains other inputs.
   A raw EICAR text file is rejected by the existing Defect type check before the
   scanner; that rejection alone does not prove the scan integration works.
   Use an approved valid-type rejection fixture or a controlled fake scanner for
   route tests; never weaken file validation just to reach the scanner.
5. Verify unreachable, timeout, malformed and missing-configuration behavior, and
   cancellation. No attachment may be staged after these outcomes.
6. Verify existing ship behavior with a controlled ship test identity; no scan
   request is made. Check the existing access/lock/closeout rules still apply.
7. Record real elapsed upload times and owner approval. Stop before Phase 2.

## Deployment cutover and rollback

No temporary uploads were cleared during implementation. At the approved UAT
cutover, pause both Defect uploads and final save/commit operations, drain in-flight
requests, and prevent old instances from writing. For each affected tenant's Defect
staging namespace, inventory and invalidate pre-deployment staging manifests and
binary copies while preserving all committed file paths and business/history/sync
references. Use the existing reference-aware maintenance behavior under the same
staging locks; never recursively delete permanent storage or clear another tenant.
Review orphan cleanup targets separately before removing any promoted orphan bytes.

Users with unsaved staged files must select and upload those attachments again.
Committed Defect records and attachments remain available. Do not clear
Certificate/Survey receipts or import previews during this Defects-only pilot;
those cutovers occur only when their respective modules are approved.

Before reopening uploads, verify scanner configuration, correct installation
identity and a clean/rejected sample pair. No marker field or column is needed.

No one may approve an unscanned override for covered shore uploads. A rollback
must keep Defect staging uploads and commits blocked at the deployment ingress
while restoring service; do not simply run an older build that accepts unscanned
uploads. Downloads and unrelated work may continue. Reopen only after the scan
gate is working and verified.
