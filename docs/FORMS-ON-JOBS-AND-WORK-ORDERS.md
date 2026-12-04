# Forms on Jobs and Work Orders — technical reference

Built 2-Dec-2026 on branch `feature/office-review-and-forms` (with Work Order Office Review). Requirement: Jeevan's
Form Integration plan v8; plan document "Office Review and Forms" v3 with the decisions of Sahil and Jeevan of
2-Dec-2026. This file says what exists in the code and how to check it. It is not a user guide.

## 1. What the user gets

| Where | What |
|---|---|
| PMS Admin > Master Data > Forms Master (office, every Office user) | Forms with Form ID, name, group, category, one Word or Excel file and its revisions |
| Job form, section A3 (office) | A3.2 safety forms and A3.3 operational forms, each with one of four levels |
| Work Order, section B1 (where the Work Order is worked) | The forms of that Work Order: Blank, Draft, Completed; Open / Edit; approval |
| Admin > Approval Workflow > WO Form Approval (office) | Who approves forms set to Office Approval Before Starting Work |
| Operation Dashboard > Pending Approvals (office) | Form approvals the user can act on |

## 2. Tables

| Migration | Table | Synced | Purpose |
|---|---|---|---|
| 198 | `pms_form_library_groups`, `pms_form_library`, `pms_form_library_revisions` | No (office only) | Forms Master |
| 199 | `job_form_requirements` | Office to vessel, with its file | A form on a Job and the Job's own copy of the file |
| 200 | `work_order_forms`, `work_order_form_versions`, `work_order_form_events` | Both ways; completed versions with their file | A form on a Work Order, its completed versions, its history |
| 200 | `work_order_form_saves`, `work_order_form_sessions` | No (local) | Save history while filling; helper edit sessions |

The earlier catalogue (`pms_forms_master`, `pms_form_groups`, `pms_form_categories`, migrations 192/193) is not used
and not changed; its screen stays hidden (`FORMS_MASTER_VISIBLE = false`).

Files are kept under `.private/form-files/` (object storage on Replit): `library/…`, `jobs/<vessel>/<job>/…`,
`work-orders/<vessel>/<work order>/…`. A stored file is never overwritten.

## 3. Code

| Part | Location |
|---|---|
| Module | `server/modules/form-library/` (routes, controller, repositories, services) |
| Forms Master | `services/formLibraryService.ts` |
| File check (Word / Excel, no macros, 10 MB) | `services/formFileCheck.ts` |
| File storage | `services/formFileStore.ts` |
| Forms on the Job | `services/jobFormService.ts` |
| Forms on the Work Order | `services/workOrderFormService.ts` |
| Form approval, revoke, Master override | `services/workOrderFormApprovalService.ts` |
| Helper edit sessions | `services/formHelperSessionService.ts` |
| Helper script and installer | `helper/sail-form-helper.ps1`, `helper/install-sail-form-helper.cmd.template` |
| Embedded copies served by the server | `helper/helperAssets.generated.ts` (run `node scripts/generate-form-helper-assets.cjs` after changing a source) |
| Copy of the Job's forms to a new Work Order | `server/postgresStorage.ts` `copyJobFormsToNewWorkOrder` (called by `createWorkOrder` and `bulkCreateWorkOrders`) |
| Locks in the Work Order save | `workOrderService.updateWorkOrder` (top), `workOrderCompletionService.completeWorkOrder`, `workOrderBulkService.bulkApprove` |
| Approval workflow screen | `server/modules/approvals/approvalCard.ts` scope `pms-wo-form-approval`; sweep leg in `engineGateway.approvalArrivalSweep` |
| Helper routing on a multi-company installation | `server/middleware/formHelperTenantGuard.ts`; `/form-helper/*` in `exemptPaths.ts` |
| Screens | `client/src/pages/admin/FormLibraryManagement.tsx`, `components/JobFormsSection.tsx`, `components/WorkOrderFormsSection.tsx`, `components/approvals/FormApprovalsPending.tsx` |
| Shared types and labels | `shared/pmsFormLibraryContracts.ts` |

## 4. Rules, in the order a form travels

1. **Forms Master (office).** Form ID typed by the user, unique among active forms, locked once a Job uses the form.
   Two fixed categories. One `.docx` or `.xlsx` without macros, at most 10 MB; each upload is the next revision
   (Rev 0, 1, 2 …). Delete is refused while a Job uses the form. Office uploads go through the file scanner.
2. **Job (office).** A form is added with a level: Office Approval Before Starting Work, Attach Before Starting
   Work, Attach Before Submitting Work, Optional. The Job gets its own copy of the current revision, named
   `<Job ID>_<Form ID>`. Office Approval needs an Office Reviewer role on the Job and WO Form Approval set up; the
   last Office Reviewer cannot be removed while such a form is on the Job. A new revision replaces the Job copies.
   Vessel Jobs only.
3. **Vessel.** The Job's forms and files arrive by sync (read-only). The vessel has no Forms Master.
4. **Work Order generation.** The Work Order takes its own form list from the Job at that moment, whoever
   generates it. Later Job changes affect later Work Orders only.
5. **Filling.** A form is filled where the Work Order is worked: on the vessel's own installation, or in the office
   when the vessel has none. Blank shows the Job's current copy (so only Blank forms follow a new revision). A save
   (helper or upload) makes it a Draft; every save is kept locally. Mark form as completed makes it Completed.
   Reopen for editing and Discard draft (reason) are open to anyone who can edit the Work Order. Save as new copy
   adds a second Blank copy.
6. **Locks (server).** Recording the work waits for the before-work forms; submission and completion wait for
   every required form. After submission the forms are locked; sent back for correction, they can be reopened.
7. **Office.** Only a Completed version travels to the office. The office reads the form and never edits it.
8. **Approval.** The request starts when the completed form is in the office (at completion in the office, or after
   the sync). One request per round. Rule Any one / All from the Work Order's own Office Reviewer roles; reject
   needs remarks; Sail Admin can approve in place of the roles. The decision is written on the form and reaches the
   vessel by sync. Approved = locked.
9. **Revoke approval (office).** An office user holding one of the Work Order's Office Reviewer roles for the vessel,
   or Sail Admin; reason mandatory; not after submission. The form is a Draft again and the work lock closes again.
10. **Master override (vessel).** Master only (rank), reason mandatory, only while the form waits for approval.
    Unlocks recording the work. The approver on the vessel cannot approve the Work Order until the office has
    approved the form. An office rejection keeps the recorded work and shows a warning.

## 5. SAIL Form Helper

- Open / Edit asks `POST /work-order-forms/:wofuuid/sessions` for a session and starts the helper through the link
  type `sailform:`. The link carries the server address, a random session code and, on a multi-company
  installation, the company. The code is stored only as a hash and ends on completion, discard, replacement or 10
  minutes without a sign of life (`FORM_HELPER_SESSION_IDLE_MS`).
- The helper (PowerShell, per user, no administrator rights) fetches the form, opens it in Word or Excel, sends
  every Save, shows SAIL's message when a save is refused, and removes its local copy when the editor closes.
- The installer is served by the SAIL server (`GET /form-helper/installer`) and records that server in
  `%LOCALAPPDATA%\SAILFormHelper\servers.txt`. The helper refuses links to any other server.
- The server address written into the installer and the link is never taken from the request's query or body. Set
  `FORM_HELPER_PUBLIC_URL` (for example `https://sail.example.com`) when the server is behind a proxy that changes
  the host; otherwise the host of the request is used.
- Windows only. Other PCs use "Cannot open in Word?" (Download and Upload).

## 6. Deployment notes

- Migrations 198, 199, 200 (and 196, 197 of Office Review). All additive; a second run changes nothing.
- A vessel must run the same build before its office sends it Jobs with forms (new synced tables).
- The office needs the file scanner (`SCAN_API_URL`) or every form upload is refused.
- The company admin sets up Admin > Approval Workflow > WO Form Approval (one step, approver "Job's Office
  Reviewers") before the level Office Approval Before Starting Work can be chosen on a Job.
- Vessel deployment packages carry only `dist/` and `migrations/`: the helper files are inside the build.

## 7. How it was checked (office + vessel test pair, single-company)

| Script | Covers |
|---|---|
| `scripts/test-form-library.ts` | Forms Master |
| `scripts/test-job-forms.ts` | Forms on the Job, sync of rows and files to the vessel |
| `scripts/test-work-order-forms.ts` | Work Order forms: states, locks, office read-only, completed version to the office |
| `scripts/test-form-helper.ts` | Edit sessions and the real helper script (without Word) |
| `scripts/test-work-order-form-approval.ts` | Approval rounds, reject, revoke, Master override, vessel approver block |
| `server/modules/form-library/__tests__/` | File check, group keys, embedded helper files |

Set-up of the pair: `local-only/forms-build-2026-12/rebuild-pair.sh` (not in the repository).

Not checked by these scripts: Word and Excel themselves with the helper, the browser handing the link to the helper,
a multi-company installation, object storage, and e-mail notifications.
