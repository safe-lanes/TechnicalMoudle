# HTTP UUID compatibility verification

## Bounded production changes

Only three production files changed:

- `client/src/pages/pms/rhSubmissionQueue.ts`: use the already-installed UUID-v4
  generator instead of calling the browser's native UUID method directly.
- `client/src/pages/pms/RunningHours.tsx`: initialize the operation before acquiring
  the existing single-update busy flag. Initialization is synchronous, with no
  yield between the existing concurrency guard and acquiring the flag. If it
  throws, no request, operation outcome or busy lock is created.
- `client/src/components/pms/ClassRegulatoryAttachments.tsx`: use the same existing
  UUID-v4 generator when a file is selected.

The production diff is six inserted and three removed lines. No access checks,
validation rules, retry/classification rules, API payload fields, backend code,
storage, scan behavior, synchronization, schemas, migrations, packages, lockfiles,
runtime configuration or other modules were changed. Request IDs were not
removed, shortened or replaced with non-cryptographic randomness.

## Reproducible focused verification

```sh
node scripts/verify-http-uuid.mjs
```

The script bundles the real helper and unchanged RH mutation bodies extracted
from the actual screen. It also mounts the real Class/Regulatory attachment
component, observing its state only in the isolated fixture bundle.

It serves two browser origins in installed Chromium:

| Origin | `isSecureContext` | Native `randomUUID` | `getRandomValues` |
|---|---|---|---|
| Trusted loopback control | true | function | function |
| Ordinary HTTP test hostname | false | undefined | function |

The ordinary HTTP hostname resolves only to the local fixture server through
Chromium's test-process resolver rule. Neither the browser's secure-context flag
nor its crypto implementation is patched to produce this result.

All **14 focused groups passed**, seven per origin:

1. Single Set Total/Add Delta, meter replacement and confirmed reset payloads
   retain their existing values and receive UUID-v4 request IDs.
2. Bulk inputs retain the current field mapping and per-component attribution;
   sending remains serial.
3. Payload cloning, unchanged failed retries, unknown operation identity/payload,
   changed-input identities and new operations after Saved retain their behavior.
   One thousand new IDs per origin are valid UUID-v4 values and distinct.
4. A forced initialization exception sends no request, creates no operation
   outcome, leaves busy clear and does not block the next submission.
5. The concurrent-save guard still rejects the second pending save; success,
   Failed and Unknown outcomes release busy and retries retain the same ID.
6. The queue continues after failures, retains per-row outcomes and skips Saved
   rows.
7. The mounted attachment component accepts the current PDF/DOC/DOCX choices;
   retains the selected ID across rerender and retry; clears on cancel/success;
   retains invalid-type, mismatched-type, empty-file and size-limit validation;
   sends the selected ID and identical file bytes in actual browser multipart
   requests; and still blocks upload when its existing access state denies edit.

RH requests are in-memory test stubs. Every mounted-component API request is
intercepted, and the local fixture HTTP server serves only the fixture resources.
Nothing reaches an application API, application database or external service.
The forced initialization error uses a fixture wrapper, not a production guard.

## Other checks

- TypeScript: **zero diagnostics before and after**, identical compiler output.
- Normal production build: **passed**; existing large-bundle warnings remain.
- Four existing attachment suites: **42 tests passed**:
  - `sectionHAttachments.test.ts`
  - `sectionHUploadScan.test.ts`
  - `sectionHMultipart.test.ts`
  - `sectionHRequest.test.ts`
- Existing isolated RH suite: **15 passed / 21 failed before**, and the same
  **15 passed / 21 failed after**. Failed-test names and reported error messages
  match exactly. The baseline failures involve a stale fixture export:
  `(0 , import_syncConfig.isFormsMasterTable) is not a function`.
  Neither that fixture nor production synchronization code was changed to make
  this unrelated suite green.
- The source-wide browser scan found no remaining executable direct
  `crypto.randomUUID()` call. The existing Defect UUID implementation and all
  other production files outside the three-file allowlist remain unchanged.
- After the normal development workflow restart, the Running Hours route rendered
  successfully in the preview. Its default vessel had no RH rows, so this was
  an entry-screen smoke check, not a live data update. Existing AG Grid license
  and instrumentation warnings remain unrelated.

Commands for the existing checks:

```sh
npx tsc --noEmit --pretty false
node --import tsx --test tests/running-hours/rh-bulk-isolated.test.ts
npx vitest run server/modules/components/__tests__/sectionHAttachments.test.ts server/modules/components/__tests__/sectionHUploadScan.test.ts server/modules/components/__tests__/sectionHMultipart.test.ts server/modules/components/__tests__/sectionHRequest.test.ts
npm run build
```

## Limits

These results establish the reported HTTP browser condition and the bounded
behavior above. RH verification executes source-backed mutation functions, not
the whole mounted Running Hours screen. Attachment verification mounts the
component with fixture data and intercepted requests, not a real server upload
or live antivirus request.

No actual ship installation was changed, no external deployment or live database
save was performed, and no claim is made that the unrelated RH suite is fully
passing. The ship must receive the updated frontend through its normal approved
release process before its browser can use this correction.
