/**
 * Work Order, section B1: the forms of the Work Order (B1.2 safety, B1.3 operational), mig 200.
 * Each form is Blank, Draft or Completed. The crew opens the form, fills and saves it, then presses
 * "Mark form as completed". What the user may do with a form is decided by the server (the `can` flags).
 * Shown only when the Work Order has forms; otherwise B1.2 / B1.3 stay as before.
 */
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FORM_LEVEL_INFO, type FormLibraryCategory, type WorkOrderFormList, type WorkOrderFormView,
} from "@shared/pmsFormLibraryContracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CheckCircle2, Clock, Copy, Download, Eye, FileText, Info, Lock, RotateCcw, Trash2, Upload } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { downloadAuthedFile } from "@/lib/authedDownload";
import { FORM_FILE_ACCEPT, formLibraryError, formatFileSize } from "@/lib/formLibraryApi";
import { LevelChip } from "@/components/JobFormsSection";
import { FORM_HELPER_INSTALL_URL, formHelperSupported, openFormInHelper, viewFormInHelper } from "@/lib/formHelperLauncher";

const API = "/technical/api";
const SECTIONS: Array<{ key: FormLibraryCategory; number: string; title: string }> = [
  { key: "safety", number: "B1.2", title: "Safety Checklists / Forms" },
  { key: "operational", number: "B1.3", title: "Operational Checklists / Forms" },
];

async function post<T>(url: string, body?: FormData | Record<string, unknown>): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(url, { method: "POST", credentials: "include", headers: body && !isForm ? { "Content-Type": "application/json" } : undefined,
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body) });
  if (!res.ok) throw new Error(await formLibraryError(res));
  return res.json() as Promise<T>;
}
const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }); };

const awaitingApproval = (form: WorkOrderFormView) => form.state === "completed" && form.approvalStatus === "awaiting";
// Work Order Batching: a Master's form row shows the strictest setting of its batch, and the office reviews the
// waiting copies of the Inherited work orders from this row's Review button.
const LEVEL_RANK: Record<string, number> = { office_approval: 3, attach_before_start: 2, attach_before_submit: 1, optional: 0 };
const shownLevel = (form: WorkOrderFormView) => (form.batch && (LEVEL_RANK[form.batch.level] ?? 0) > (LEVEL_RANK[form.whenNeeded] ?? 0) ? form.batch.level : form.whenNeeded);
const batchToDecide = (form: WorkOrderFormView) => form.batch?.decidable.length ?? 0;
const needsReview = (form: WorkOrderFormView) => form.approval.canDecide || batchToDecide(form) > 0;
const batchWaitingText = (form: WorkOrderFormView) => form.state === "completed" && (form.batch?.awaiting ?? 0) > 0 && !awaitingApproval(form)
  ? `Awaiting approval (${form.batch!.awaiting} work order${form.batch!.awaiting === 1 ? "" : "s"})` : null;

function statusClass(form: WorkOrderFormView): string {
  if (form.approvalStatus === "approved" || (form.state === "completed" && form.approvalStatus !== "rejected")) return "text-emerald-700";
  if (form.approvalStatus === "rejected" || form.approvalStatus === "revoked") return "text-red-600";
  if (form.state === "draft") return "text-amber-700";
  return form.required ? "text-red-600" : "text-gray-500";
}

interface Props {
  workOrderId: string | undefined;
  /** Tells the page how many forms each section has, so it can hide the old Yes / No / NA rows. */
  onCounts?: (counts: { safety: number; operational: number }) => void;
  /**
   * Which part to draw, so each list sits at its own place in B1: the safety forms at B1.2, the operational forms
   * at B1.3, and the lock notes after both. Without it everything is drawn together.
   */
  part?: "safety" | "operational" | "notes";
  /** Tells the page whether the forms still lock the work, so it does not show completion messages too early. */
  onGate?: (gate: { workAllowed: boolean; workLockReason: string | null }) => void;
}

export default function WorkOrderFormsSection({ workOrderId, onCounts, part, onGate }: Props) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const listUrl = workOrderId ? `${API}/work-orders/${encodeURIComponent(workOrderId)}/forms` : null;
  const list = useQuery<WorkOrderFormList>({ queryKey: [listUrl], enabled: !!listUrl, refetchOnWindowFocus: true });
  const [openId, setOpenId] = useState<string | null>(null);
  const data = list.data;
  const safety = data?.safety.length ?? 0; const operational = data?.operational.length ?? 0;
  useEffect(() => { onCounts?.({ safety, operational }); }, [safety, operational]); // eslint-disable-line react-hooks/exhaustive-deps
  const workAllowed = data?.gate.workAllowed ?? true; const workLockReason = data?.gate.workLockReason ?? null;
  useEffect(() => { onGate?.({ workAllowed, workLockReason }); }, [workAllowed, workLockReason]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!workOrderId || !data || safety + operational === 0) return null;
  if (part === "safety" && safety === 0) return null;
  if (part === "operational" && operational === 0) return null;
  const all = [...data.safety, ...data.operational];
  const openForm = openId ? all.find((f) => f.wofuuid === openId) ?? null : null;
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: [listUrl] });
    // a decision taken here for a batch changes the batch panel and the other work orders' form lists
    void qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith(`${API}/work-order-batches`) });
  };

  return <div className="space-y-4 pt-2" data-testid="work-order-forms-section">
    {SECTIONS.filter((section) => !part || part === section.key).map((section) => {
      const rows = data[section.key];
      if (rows.length === 0) return null;
      return <div key={section.key} className="border-b border-gray-100 pb-3 last:border-b-0">
        <div className="mb-2 text-sm text-gray-700">{section.number} {section.title}:</div>
        <div className="space-y-2">
          {rows.map((form) => <div key={form.wofuuid} className="flex flex-wrap items-center gap-2 rounded-md border bg-white px-3 py-2 text-sm" data-testid={`wo-form-${form.formId}-${form.copyNo}`}>
            <span className="w-16 shrink-0 text-gray-500">{section.number}.{form.position}{form.copyNo > 1 ? ` (${form.copyNo})` : ""}</span>
            <span className="min-w-0 flex-1" title={`${FORM_LEVEL_INFO[shownLevel(form)]?.description ?? ""} ${FORM_LEVEL_INFO[shownLevel(form)]?.steps ?? ""}`}>
              {form.formName}{(form.required || shownLevel(form) !== "optional") && <span className="text-red-500"> *</span>}{form.copyNo > 1 && <span className="ml-1 text-xs text-gray-500">copy {form.copyNo}</span>}
            </span>
            <LevelChip level={shownLevel(form)} />
            {batchWaitingText(form) && <span className="rounded-full border border-amber-400 bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900" data-testid={`wo-form-batch-waiting-${form.formId}`}><Clock className="mr-1 inline h-3 w-3" />{batchWaitingText(form)}</span>}
            <span className={awaitingApproval(form) ? "rounded-full border border-amber-400 bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900" : `text-xs font-medium ${statusClass(form)}`}
              data-testid={`wo-form-status-${form.formId}-${form.copyNo}`}>{awaitingApproval(form) && <Clock className="mr-1 inline h-3 w-3" />}{form.statusLine}</span>
            {form.can.edit && <Button type="button" size="sm" onClick={() => void openFormInHelper(form.wofuuid, toast, refresh)} data-testid={`button-open-edit-${form.formId}-${form.copyNo}`}>
              <FileText className="mr-1 h-4 w-4" />Open / Edit</Button>}
            <Button type="button" size="sm" variant={needsReview(form) ? "default" : "outline"} onClick={() => setOpenId(form.wofuuid)} data-testid={`button-form-details-${form.formId}-${form.copyNo}`}
              className={needsReview(form) ? "bg-amber-600 text-white hover:bg-amber-700" : undefined} title={needsReview(form) ? "This form is waiting for your approval" : undefined}>
              {needsReview(form) ? "Review" : form.can.edit || form.can.complete || form.can.reopen ? "Form" : "View"}</Button>
          </div>)}
        </div>
      </div>;
    })}
    {(!part || part === "notes") && <>
    {!data.gate.workAllowed && <p className="flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="wo-forms-work-lock">
      <Lock className="h-4 w-4 shrink-0" />{data.gate.workLockReason}</p>}
    {data.gate.workAllowed && !data.gate.submitAllowed && <p className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900" data-testid="wo-forms-submit-block">
      <Info className="mt-0.5 h-4 w-4 shrink-0" />Before submitting: {data.gate.submitBlockReasons.join("; ")}.</p>}
    {data.gate.overrideWarnings.map((w) => <p key={w} className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"><Info className="mt-0.5 h-4 w-4 shrink-0" />{w}</p>)}
    {!data.editableHere && <p className="flex items-center gap-1 text-xs text-gray-500"><Info className="h-3 w-3" />These forms are filled on the vessel. The office can read a form once it is completed.</p>}
    </>}

    {openForm && <FormDialog form={openForm} onClose={() => setOpenId(null)} onChanged={refresh} toast={toast} />}
  </div>;
}

function FormDialog({ form, onClose, onChanged, toast }: { form: WorkOrderFormView; onClose: () => void; onChanged: () => Promise<unknown>; toast: ReturnType<typeof useToast>["toast"] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const [reason, setReason] = useState("");
  // One action at a time needs a written reason: reject, revoke approval, Master override.
  const [asking, setAsking] = useState<null | "reject" | "revoke" | "override">(null);
  const [askText, setAskText] = useState("");
  const ASK = {
    reject: { label: "Remarks for rejecting the form", button: "Reject form", done: "Form rejected", send: () => post(`${base}/reject`, { remarks: askText }) },
    revoke: { label: "Reason for revoking the approval", button: "Revoke approval", done: "Approval revoked", send: () => post(`${base}/revoke`, { reason: askText }) },
    override: { label: "Reason for the Master override", button: "Override", done: "Form overridden by Master", send: () => post(`${base}/override`, { reason: askText }) },
  } as const;
  const approval = form.approval;
  const fileInput = useRef<HTMLInputElement>(null);
  const base = `${API}/work-order-forms/${form.wofuuid}`;
  const level = FORM_LEVEL_INFO[shownLevel(form)];
  // Work Order Batching: the copies of this form on the Inherited work orders that wait for this user's approval.
  const batch = form.batch && form.batch.decidable.length > 0 ? form.batch : null;
  const [batchRejecting, setBatchRejecting] = useState(false);
  const [batchRemarks, setBatchRemarks] = useState("");
  const decideBatch = async (decision: "approve" | "reject") => {
    if (!batch) return false;
    setBusy(true); setError("");
    try {
      const res = await post<{ results?: Array<{ ok: boolean; workOrderNo: string | null; message: string }> }>(
        `${API}/work-order-batches/${encodeURIComponent(batch.masterId)}/forms-decide`,
        { decision, remarks: decision === "reject" ? batchRemarks.trim() : undefined, wofuuids: batch.decidable.map((d) => d.wofuuid) });
      const failed = (res.results ?? []).filter((r) => !r.ok);
      await onChanged();
      if (failed.length > 0) { setError(failed.map((r) => `${r.workOrderNo ?? ""}: ${r.message}`).join(" ")); return false; }
      toast({ title: decision === "approve" ? "Approval recorded on each work order" : "Rejection recorded on each work order" });
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : "The decision could not be recorded."); return false; }
    finally { setBusy(false); }
  };

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true); setError("");
    try { await action(); await onChanged(); toast({ title: done }); return true; }
    catch (e) { setError(e instanceof Error ? e.message : "The change could not be saved."); return false; }
    finally { setBusy(false); }
  };
  const upload = (file: File | null) => {
    if (!file) return;
    const body = new FormData(); body.append("file", file);
    void run(() => post(`${base}/upload`, body), "Form uploaded as a draft").then(() => { if (fileInput.current) fileInput.current.value = ""; });
  };
  const download = () => void downloadAuthedFile(`${base}/download`, form.fileName ?? undefined)
    .catch(() => setError("The form file is not available on this server yet. It arrives by sync."));

  return <Dialog open onOpenChange={(v) => !v && onClose()}>
    <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
      <DialogHeader>
        <DialogTitle className="text-lg">{form.formName}{form.copyNo > 1 ? ` (copy ${form.copyNo})` : ""}</DialogTitle>
        <DialogDescription className="text-sm">{level?.label}: {level?.description}</DialogDescription>
      </DialogHeader>

      <div className="rounded-md border bg-muted/40 p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`font-semibold ${statusClass(form)}`} data-testid="wo-form-dialog-status">{form.statusLine}</span>
          {form.revisionNo != null && <span className="text-xs text-muted-foreground">{form.formId} · Rev {form.revisionNo}</span>}
        </div>
        {form.fileName && <div className="mt-1 text-xs text-muted-foreground">{form.fileName}{form.fileSize != null ? ` · ${formatFileSize(form.fileSize)}` : ""}</div>}
        {form.lastSaved && <div className="mt-1 text-xs text-muted-foreground" data-testid="wo-form-last-saved">Last edited by {form.lastSaved.byName || "—"} on {when(form.lastSaved.at)}</div>}
        {form.completedAt && form.state === "completed" && <div className="mt-1 text-xs text-muted-foreground">Completed by {form.completedByName || "—"} on {when(form.completedAt)}</div>}
        {form.override && <div className="mt-1 text-xs text-red-700">Overridden by Master · {form.override.byName || "—"} · {when(form.override.at)} · {form.override.reason}</div>}
        {form.lockedReason && <div className="mt-2 flex items-center gap-1 text-xs text-gray-600"><Lock className="h-3 w-3" />{form.lockedReason}</div>}
      </div>

      {batch && <section className="rounded-md border border-amber-300 bg-amber-50/60 p-3 text-sm" data-testid="wo-form-batch-approval">
        <div className="font-semibold" style={{ color: "#1E3A5F" }}>Office approval for the batch</div>
        <p className="mt-1 text-xs text-gray-700">This form was filled once on this Master work order. {batch.decidable.length === 1 ? "This work order has its own copy that waits" : `These ${batch.decidable.length} work orders each have their own copy that waits`} for your approval:</p>
        <div className="mt-1 flex flex-wrap gap-1">
          {batch.decidable.map((d) => <span key={d.wofuuid} className="rounded border bg-white px-2 py-0.5 text-xs font-medium text-gray-800">{d.workOrderNo}</span>)}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">Read the form with View or Download below. The result is recorded on each work order. A work order whose copy is rejected leaves the batch and is corrected on its own.</p>
        {!batchRejecting && <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={busy} className="bg-emerald-600 hover:bg-emerald-700" data-testid="button-approve-form-batch"
            onClick={() => void decideBatch("approve")}>Approve{batch.decidable.length > 1 ? ` for ${batch.decidable.length} work orders` : ""}</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} className="text-destructive" data-testid="button-reject-form-batch"
            onClick={() => { setBatchRejecting(true); setBatchRemarks(""); setError(""); }}>Reject</Button>
        </div>}
        {batchRejecting && <div className="mt-2 rounded-md border border-destructive/30 bg-white p-3">
          <label className="text-sm font-semibold">Remarks for rejecting the form: <span className="text-destructive">*</span>
            <textarea value={batchRemarks} maxLength={500} onChange={(e) => setBatchRemarks(e.target.value)} rows={2} className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm font-normal" data-testid="input-batch-approval-reason" />
          </label>
          <div className="mt-2 flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setBatchRejecting(false)}>Cancel</Button>
            <Button type="button" size="sm" variant="destructive" disabled={busy || batchRemarks.trim().length < 3} data-testid="button-reject-form-batch-confirm"
              onClick={() => void decideBatch("reject").then((ok) => ok && setBatchRejecting(false))}>Reject form</Button>
          </div>
        </div>}
      </section>}

      {form.whenNeeded === "office_approval" && form.copyNo === 1 && <section className="rounded-md border p-3 text-sm" data-testid="wo-form-approval">
        <div className="font-semibold" style={{ color: "#1E3A5F" }}>Office approval{approval.rule ? ` (${approval.rule === "all" ? "all" : "any one"})` : ""}</div>
        {approval.roles.length > 0 && <div className="mt-2 flex flex-wrap gap-2">
          {approval.roles.map((r, i) => <span key={i} title={r.remarks ?? undefined}
            className={`rounded-md border px-2 py-1 text-xs ${r.state === "approved" ? "border-emerald-300 bg-emerald-50 text-emerald-800" : r.state === "rejected" ? "border-red-300 bg-red-50 text-red-700" : r.state === "waiting" ? "border-blue-300 bg-blue-50 text-blue-800" : "border-gray-200 bg-gray-50 text-gray-500"}`}>
            {r.roleName}: {r.state === "approved" ? `Approved${r.byName ? ` by ${r.byName}` : ""}` : r.state === "rejected" ? `Rejected${r.byName ? ` by ${r.byName}` : ""}` : r.state === "waiting" ? (r.noApprover ? "Waiting (no user holds this role for the vessel)" : "Waiting") : "Not required"}
          </span>)}
        </div>}
        {approval.note && <p className="mt-2 flex items-start gap-1 text-xs text-muted-foreground"><Info className="mt-0.5 h-3 w-3 shrink-0" />{approval.note}</p>}
        <div className="mt-2 flex flex-wrap gap-2">
          {approval.canDecide && <Button type="button" size="sm" disabled={busy || !form.fileAvailable} className="bg-emerald-600 hover:bg-emerald-700" data-testid="button-approve-form"
            onClick={() => void run(() => post(`${base}/approve`, {}), "Approval recorded")}>Approve</Button>}
          {approval.canDecide && <Button type="button" size="sm" variant="outline" disabled={busy} className="text-destructive" data-testid="button-reject-form"
            onClick={() => { setAsking("reject"); setAskText(""); setError(""); }}>Reject</Button>}
          {approval.canRevoke && <Button type="button" size="sm" variant="outline" disabled={busy} data-testid="button-revoke-form"
            onClick={() => { setAsking("revoke"); setAskText(""); setError(""); }}>Revoke approval</Button>}
          {approval.canOverride && <Button type="button" size="sm" variant="outline" disabled={busy} className="text-red-700" data-testid="button-override-form"
            onClick={() => { setAsking("override"); setAskText(""); setError(""); }}>Master override</Button>}
        </div>
        {approval.canDecide && !form.fileAvailable && <p className="mt-1 text-xs text-muted-foreground">The completed form has not arrived yet. Approve is available once the file is here.</p>}
        {asking && <div className="mt-2 rounded-md border border-destructive/30 p-3">
          <label className="text-sm font-semibold">{ASK[asking].label}: <span className="text-destructive">*</span>
            <textarea value={askText} maxLength={500} onChange={(e) => setAskText(e.target.value)} rows={2} className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm font-normal" data-testid="input-approval-reason" />
          </label>
          <div className="mt-2 flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setAsking(null)}>Cancel</Button>
            <Button type="button" size="sm" variant="destructive" disabled={busy || askText.trim().length < 3} data-testid="button-approval-reason-confirm"
              onClick={() => void run(ASK[asking].send, ASK[asking].done).then((ok) => ok && setAsking(null))}>{ASK[asking].button}</Button>
          </div>
        </div>}
      </section>}

      <div className="flex flex-wrap gap-2">
        {form.can.edit && <Button type="button" disabled={busy} onClick={() => void openFormInHelper(form.wofuuid, toast, onChanged)} data-testid="button-dialog-open-edit">
          <FileText className="mr-1 h-4 w-4" />Open / Edit</Button>}
        {form.can.complete && <Button type="button" disabled={busy} className="bg-emerald-600 hover:bg-emerald-700" onClick={() => void run(() => post(`${base}/complete`), "Form marked as completed")} data-testid="button-complete-form">
          <CheckCircle2 className="mr-1 h-4 w-4" />Mark form as completed</Button>}
        {form.can.reopen && <Button type="button" variant="outline" disabled={busy} onClick={() => void run(() => post(`${base}/reopen`), "Form reopened for editing")} data-testid="button-reopen-form">
          <RotateCcw className="mr-1 h-4 w-4" />Reopen for editing</Button>}
        {form.can.discard && !discarding && <Button type="button" variant="outline" disabled={busy} className="text-destructive" onClick={() => { setDiscarding(true); setReason(""); setError(""); }} data-testid="button-discard-form">
          <Trash2 className="mr-1 h-4 w-4" />Discard draft</Button>}
        {form.can.addCopy && <Button type="button" variant="outline" disabled={busy} onClick={() => void run(() => post(`${base}/copies`), "A new blank copy was added")} data-testid="button-add-copy">
          <Copy className="mr-1 h-4 w-4" />Save as new copy</Button>}
        {form.can.download && !form.can.edit && <Button type="button" disabled={busy || !form.fileAvailable} data-testid="button-view-form"
          title="Open the form in Word or Excel for reading only" onClick={() => void viewFormInHelper(`${base}/view-sessions`, toast, download)}>
          <Eye className="mr-1 h-4 w-4" />View</Button>}
        {form.can.download && <Button type="button" variant="outline" disabled={!form.fileAvailable} onClick={download} data-testid="button-download-form">
          <Download className="mr-1 h-4 w-4" />Download</Button>}
        {form.can.upload && <Button type="button" variant="outline" disabled={busy} onClick={() => fileInput.current?.click()} data-testid="button-upload-form">
          <Upload className="mr-1 h-4 w-4" />Upload filled form</Button>}
        {form.can.upload && <input ref={fileInput} type="file" accept={FORM_FILE_ACCEPT} className="hidden" onChange={(e) => upload(e.target.files?.[0] ?? null)} data-testid="input-form-upload" />}
        {form.can.removeCopy && <Button type="button" variant="outline" disabled={busy} className="text-destructive" data-testid="button-remove-copy"
          onClick={() => { if (window.confirm(`Remove copy ${form.copyNo} of ${form.formName}?${form.state === "draft" ? " Its draft is discarded." : ""}`)) void run(() => post(`${base}/remove-copy`), "Copy removed").then((ok) => ok && onClose()); }}>
          <Trash2 className="mr-1 h-4 w-4" />Remove this copy</Button>}
      </div>
      {form.can.upload && <p className="text-xs text-muted-foreground">Without Word or Excel on this PC: press Download, fill the form, then Upload filled form. An uploaded form is a draft until it is marked as completed.</p>}
      {form.can.download && !form.can.edit && formHelperSupported() && <p className="text-xs text-muted-foreground">View opens the form read-only in Word or Excel through SAIL Form Helper (version 1.1.0 or later). First time on this PC, or an older helper? <a href={FORM_HELPER_INSTALL_URL} className="text-blue-700 underline" data-testid="link-install-helper-view">Install SAIL Form Helper</a> and run the downloaded file once.</p>}
      {form.state === "blank" && form.can.edit && <p className="text-xs text-muted-foreground">Open the form, fill it and press Save in Word or Excel. Then press Mark form as completed.</p>}
      {form.can.edit && formHelperSupported() && <p className="text-xs text-muted-foreground">First time on this PC? <a href={FORM_HELPER_INSTALL_URL} className="text-blue-700 underline" data-testid="link-install-helper">Install SAIL Form Helper</a>, run the downloaded file once, then press Open / Edit. Windows may show a warning for the installer; this is expected. Close any copy of this form already open in Word or Excel before pressing Open / Edit.</p>}
      {form.state === "draft" && form.can.complete && <p className="text-xs text-muted-foreground">The form is saved as a draft. It counts as attached only after Mark form as completed.</p>}

      {discarding && <div className="rounded-md border border-destructive/30 p-3">
        <label className="text-sm font-semibold">Reason for discarding the draft: <span className="text-destructive">*</span>
          <textarea value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} rows={2} className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm font-normal" data-testid="input-discard-reason" />
        </label>
        <div className="mt-2 flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setDiscarding(false)}>Cancel</Button>
          <Button type="button" size="sm" variant="destructive" disabled={busy || reason.trim().length < 3} data-testid="button-discard-confirm"
            onClick={() => void run(() => post(`${base}/discard`, { reason }), "Draft discarded").then((ok) => ok && setDiscarding(false))}>Discard draft</Button>
        </div>
      </div>}


      {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p>}

      {form.history.length > 0 && <section className="rounded-md border">
        <h3 className="border-b px-3 py-2 text-sm font-semibold" style={{ color: "#1E3A5F" }}>History</h3>
        <ul className="divide-y text-xs">
          {form.history.map((h, i) => <li key={i} className="px-3 py-2">
            <span className="font-medium">{h.label}</span>{h.actorName ? ` — ${h.actorName}${h.actorPosition ? ` (${h.actorPosition})` : ""}` : h.actorPosition ? ` — ${h.actorPosition}` : ""} on {when(h.occurredAt)}
            {h.remarks && <div className="text-muted-foreground">Reason: {h.remarks}</div>}
          </li>)}
        </ul>
      </section>}

      <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Done</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
