# Offline defect UUID regression checks

## Scope and finding

The active Defect Log screen is `DefectsLogWithTabs`, selected by
`TechnicalModule`. Its New Defect button opens `DefectModal`, which renders
`DefectFormWizard`. CoC uses the same modal and wizard. The older `DefectsLog`
component's `DefectFormExact` path is not the active Log screen.

The previously applied production fix imports `v4` from the existing `uuid`
dependency and creates the attachment session with lazy React state. The
package uses native `randomUUID` when available, otherwise `getRandomValues`.
No insecure random-number fallback, new dependency, schema change, or change
to attachment storage/sync/validation is needed.

## Run

```sh
# Reproduce the original crash in the active Log's mounted New Defect path.
node scripts/verify-defect-offline-uuid.mjs --reproduce-original

# Test the fixed actual forms with and without native randomUUID.
node scripts/verify-defect-offline-uuid.mjs

npm run check
npm run build
npm run build:micro-frontend
```

The test builds an isolated browser harness from the production components.
It replaces only authentication/permission data, toast delivery, and adds
test-only observability of the form/session. Every API request is intercepted
with fixture responses; none can reach the application server or database.
Generated outputs stay under ignored `generated-artifacts/defect-offline-uuid`.
Use `CHROMIUM_PATH` if Chromium is not at `/repl/tools/bin/chromium`.

The original mode must observe the exact `crypto.randomUUID is not a function`
error. The fixed mode checks 14 cases, including:

- Actual Log and CoC New/Edit/View entry points in both API-availability modes.
- Same session after rerender; a new unique UUID v4 after unmount/remount.
- No unintended writes from opening or changing a field.
- Staging multipart session, staged PDF-file fetch, and defect save/commit
  payload all use the same session.
- Standalone new/edit/view/close wizard configurations.
- Existing route bindings and attachment-session consumers.

“Offline” here means the reported browser API condition: native `randomUUID`
is absent while `getRandomValues` is present. This is deliberately simulated
on the isolated HTTP fixture server. The test does not disconnect a real ship,
replace its frontend, or perform actual server-side uploads.

## Verification outcome on 2026-12-01

- Original mode reproduced the New Defect crash.
- All 14 fixed-mode browser cases passed.
- TypeScript, standard production build, and micro-frontend build passed.
- The preview's `/defects/new` rendered without an uncaught browser error.
- Six existing attachment/PDF test files: 68 passed, two failed. Both failures
  are existing Certificate/Survey presentation tests whose custom module
  loader cannot resolve `@/lib/uploadScanFeedback`; neither the tests nor their
  production dependencies were changed by this task.

The offline page still advertised `index-I0HABlUh.js` during read-only inspection.
That asset contained `useState(()=>crypto.randomUUID())` at line 1771,
column 724922, matching the supplied stack trace. New local builds no longer
contain that direct wizard initializer. Deploy the updated frontend using the
installation's normal release process before expecting the ship page to change;
this task does not deploy to or restart the offline server.
