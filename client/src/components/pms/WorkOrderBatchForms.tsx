// Work Order Batching, Stage 4 (9-Dec-2026) — forms in a batch, on the Master work order's form (section B1).
// The forms themselves are filled in the Master's own form list just above (one form row per form). This panel
// shows, for each form of the batch: which work orders need it, the state of each work order's own copy, and
// the other work orders it can be linked to (Optional copy). The office reviewer approves the waiting copies
// from the Review button of the form row above (11-Dec-2026, as for a single work order); the Master (captain)
// can override all waiting approvals of the batch in one action. Other work orders are linked from a window.
// Second part: the Yes / No / NA rows (Risk Assessment, and Safety / Operational when no form is configured):
// the work orders the Master's answer applies to.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertTriangle, CheckCircle2, Clock, Link2, Loader2 } from "lucide-react";
import { batchErrorText } from "@/components/pms/WorkOrderBatch";

export interface BatchFormCopy {
  workOrderId: string; wouuid: string; workOrderNo: string | null; role: "master" | "inherited"; wofuuid: string; neededByJob: boolean;
  whenNeeded: string; whenNeededLabel: string; state: string; approvalStatus: string; overridden: boolean; upToDate: boolean;
  satisfied: boolean; canDecide: boolean; statusText: string;
}
export interface BatchFormGroup {
  key: string; formId: string; formName: string; section: string;
  lead: { wofuuid: string; state: string; approvalStatus: string; revisionNo: number | null; neededByMasterJob: boolean } | null;
  strictestLevel: string; strictestLabel: string; newestRevisionNo: number | null; revisionsDiffer: boolean;
  requiredBy: string[]; copies: BatchFormCopy[];
  canLink: Array<{ workOrderId: string; wouuid: string; workOrderNo: string | null; jobTitle?: string | null; component?: string | null }>;
}
export interface BatchFormsView {
  masterId: string; masterNo: string | null; groups: BatchFormGroup[]; canChange: boolean; awaitingApproval: number; canOverride: boolean;
}

const API = "/technical/api/work-order-batches";
export const batchFormsQueryKey = (masterId: string | null | undefined) => [`${API}/forms`, masterId ?? ""];

export function useBatchForms(masterId: string | null | undefined, enabled = true) {
  return useQuery<{ forms: BatchFormsView }>({
    queryKey: batchFormsQueryKey(masterId),
    queryFn: async () => (await apiRequest("GET", `${API}/forms/${encodeURIComponent(masterId as string)}`)).json(),
    enabled: enabled && !!masterId,
    staleTime: 5000,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

const leadText = (g: BatchFormGroup) => !g.lead ? "Not prepared yet" : g.lead.state === "completed" ? "Completed on the Master" : g.lead.state === "draft" ? "Draft on the Master, not completed" : "Blank: fill it in the form list above";

export function BatchFormsPanel({ masterWorkOrderId }: { masterWorkOrderId: string }) {
  const { data, isLoading, error: loadError } = useBatchForms(masterWorkOrderId);
  const view = data?.forms ?? null;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [overriding, setOverriding] = useState(false);
  // the window that links one form to other work orders of the batch
  const [linkKey, setLinkKey] = useState<string | null>(null);
  const [linkPicked, setLinkPicked] = useState<string[]>([]);
  const [text, setText] = useState("");

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: batchFormsQueryKey(masterWorkOrderId) });
    // every work order's own form list (the Master's list above shows a form the batch added)
    queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && /\/work-orders\/[^/]+\/forms$/.test(q.queryKey[0] as string) });
    queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith(API) });
  };
  const run = async (name: string, path: string, body: Record<string, unknown>, done: (res: Record<string, unknown>) => string | null) => {
    setBusy(name); setError(null); setNotice(null);
    try {
      const res = await (await apiRequest("POST", `${API}/${encodeURIComponent(masterWorkOrderId)}/${path}`, body)).json();
      const results = Array.isArray(res?.results) ? (res.results as Array<{ ok: boolean; workOrderNo: string | null; message: string }>) : [];
      const failed = results.filter((r) => !r.ok);
      if (failed.length > 0) setError(failed.map((r) => `${r.workOrderNo ?? ""}: ${r.message}`).join(" "));
      setNotice(done(res));
      refresh();
      return true;
    } catch (e) { setError(batchErrorText(e)); return false; } finally { setBusy(null); }
  };

  if (isLoading) return <div className="text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading the forms of the batch...</div>;
  if (loadError) return <div className="text-sm text-gray-500" data-testid="text-batch-forms-error">{batchErrorText(loadError)}</div>;
  if (!view || view.groups.length === 0) return null;
  // Only forms that involve an Inherited work order (or can be linked to one) are batch forms.
  const groups = view.groups.filter((g) => g.copies.length > 0 || g.canLink.length > 0);
  if (groups.length === 0) return null;
  const decidable = groups.flatMap((g) => g.copies).filter((c) => c.canDecide).map((c) => c.wofuuid);
  const linkGroup = linkKey ? groups.find((g) => g.key === linkKey) ?? null : null;

  return (
    <div className="border border-indigo-200 rounded-md bg-indigo-50/40 p-3 space-y-3" data-testid="panel-batch-forms">
      <div>
        <div className="text-sm font-semibold text-indigo-900">Forms of the batch</div>
        <p className="text-xs text-gray-600 mt-0.5">
          Each form is filled once, in the form list of this Master work order. When it is marked completed, every work order that needs it gets its own copy.
          Recording the work and submitting the batch wait for the forms of every work order.
        </p>
      </div>
      {groups.map((g) => (
        <div key={g.key} className="bg-white border rounded-md p-3" data-testid={`batch-form-${g.formId}`}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-sm font-medium text-gray-900">{g.formName}</span>
            <span className="text-xs text-gray-500">{g.formId} · {g.section === "safety" ? "Safety" : "Operational"}</span>
            <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-700" data-testid={`text-batch-form-level-${g.formId}`}>{g.strictestLabel}</span>
            <span className={`ml-auto text-xs ${g.lead?.state === "completed" ? "text-green-700" : "text-amber-700"}`} data-testid={`text-batch-form-lead-${g.formId}`}>{leadText(g)}</span>
          </div>
          <div className="text-xs text-gray-600 mt-1" data-testid={`text-batch-form-required-by-${g.formId}`}>
            Required by: {g.requiredBy.length ? g.requiredBy.join(", ") : "no work order (linked by the crew)"}
            {g.revisionsDiffer && g.newestRevisionNo != null ? ` · The Jobs hold different revisions: revision ${g.newestRevisionNo} (the newest) is used for all.` : ""}
          </div>
          {g.copies.length > 0 && (
            <ul className="mt-2 space-y-1">
              {g.copies.map((c) => (
                <li key={c.wofuuid} className="flex flex-wrap items-center gap-2 text-sm" data-testid={`row-batch-form-copy-${g.formId}-${c.workOrderNo}`}>
                  {c.satisfied && c.state === "completed" ? <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" /> : <Clock className="h-4 w-4 text-amber-600 shrink-0" />}
                  <span className="font-medium text-gray-800 whitespace-nowrap">{c.workOrderNo}</span>
                  <span className="text-gray-600">{c.statusText}</span>
                  <span className="text-xs text-gray-400">{c.neededByJob ? c.whenNeededLabel : "Optional (linked in this batch)"}</span>
                  {!c.neededByJob && view.canChange && c.approvalStatus !== "approved" && (
                    <button type="button" className="text-xs text-red-700 hover:underline ml-auto" disabled={busy !== null}
                      onClick={() => run("unlink", "forms-unlink", { key: g.key, workOrderId: c.workOrderId }, () => `${c.workOrderNo} unlinked from ${g.formName}.`)} data-testid={`button-batch-form-unlink-${g.formId}-${c.workOrderNo}`}>Unlink</button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {view.canChange && g.canLink.length > 0 && (
            <div className="mt-2">
              <Button type="button" variant="outline" size="sm" className="h-7" disabled={busy !== null}
                onClick={() => { setLinkKey(g.key); setLinkPicked([]); setError(null); setNotice(null); }} data-testid={`button-batch-form-link-${g.formId}`}>
                <Link2 className="h-3.5 w-3.5 mr-1" />Link to other work orders ({g.canLink.length})
              </Button>
            </div>
          )}
          {view.canChange && g.lead?.state === "completed" && g.copies.some((c) => !c.upToDate && c.approvalStatus !== "approved") && (
            <div className="mt-2">
              <Button type="button" variant="outline" size="sm" className="h-7" disabled={busy !== null}
                onClick={() => run("copy", "forms-copy", { key: g.key }, () => "Copies made.")} data-testid={`button-batch-form-copy-${g.formId}`}>
                {busy === "copy" ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}Make the copies again
              </Button>
            </div>
          )}
        </div>
      ))}

      {(view.awaitingApproval > 0 || view.canOverride) && (
        <div className="bg-white border rounded-md p-3 space-y-2" data-testid="panel-batch-form-approvals">
          <div className="text-sm text-gray-800 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            {view.awaitingApproval} form {view.awaitingApproval === 1 ? "copy is" : "copies are"} waiting for office approval in this batch.
          </div>
          {decidable.length > 0 && (
            <p className="text-sm text-amber-900" data-testid="text-batch-forms-review-hint">
              To approve or reject, press <span className="font-semibold">Review</span> on the form in the form list above. One decision there covers every work order that waits for that form.
            </p>
          )}
          {overriding && (
            <Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Reason for the Master override (required)" data-testid="textarea-batch-form-reason" />
          )}
          <div className="flex flex-wrap gap-2">
            {view.canOverride && !overriding && (
              <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => { setOverriding(true); setText(""); }} data-testid="button-batch-forms-override">Master override for the batch...</Button>
            )}
            {overriding && (
              <>
                <Button type="button" size="sm" disabled={busy !== null || text.trim().length < 3} data-testid="button-batch-forms-override-confirm"
                  onClick={async () => { if (await run("override", "forms-override", { reason: text.trim() }, () => "Override recorded on every waiting form of the batch. The office approval is still needed before the work orders can be approved.")) { setOverriding(false); setText(""); } }}>Record the override</Button>
                <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => setOverriding(false)}>Cancel</Button>
              </>
            )}
          </div>
        </div>
      )}
      {linkGroup && (
        <Dialog open onOpenChange={(v) => { if (!v) setLinkKey(null); }}>
          <DialogContent className="max-w-3xl max-h-[85vh] overflow-hidden flex flex-col" data-testid="dialog-batch-form-link">
            <DialogHeader>
              <DialogTitle>Link "{linkGroup.formName}" to other work orders</DialogTitle>
              <DialogDescription>Tick the work orders of this batch that should also get this form. Each gets its own Optional copy (no office approval). A link can be removed again until the batch is submitted.</DialogDescription>
            </DialogHeader>
            <div className="flex-1 overflow-auto border rounded">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 sticky top-0 text-xs text-gray-600">
                  <tr>
                    <th className="w-10 py-2 px-2 text-left">
                      <input type="checkbox" aria-label="Select all" checked={linkPicked.length === linkGroup.canLink.length && linkGroup.canLink.length > 0}
                        onChange={(e) => setLinkPicked(e.target.checked ? linkGroup.canLink.map((w) => w.workOrderId) : [])} data-testid="checkbox-batch-form-link-all" />
                    </th>
                    <th className="py-2 px-2 text-left">Work order no.</th>
                    <th className="py-2 px-2 text-left">Work order</th>
                    <th className="py-2 px-2 text-left">Component</th>
                  </tr>
                </thead>
                <tbody>
                  {linkGroup.canLink.map((w) => (
                    <tr key={w.wouuid} className="border-t hover:bg-gray-50" data-testid={`row-batch-form-link-${w.workOrderNo}`}>
                      <td className="py-1.5 px-2">
                        <input type="checkbox" checked={linkPicked.includes(w.workOrderId)} data-testid={`checkbox-batch-form-link-${w.workOrderNo}`}
                          onChange={() => setLinkPicked((prev) => (prev.includes(w.workOrderId) ? prev.filter((x) => x !== w.workOrderId) : [...prev, w.workOrderId]))} />
                      </td>
                      <td className="py-1.5 px-2 font-medium text-gray-800 whitespace-nowrap">{w.workOrderNo}</td>
                      <td className="py-1.5 px-2 text-gray-700">{w.jobTitle || "—"}</td>
                      <td className="py-1.5 px-2 text-gray-700">{w.component || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2">{error}</div>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setLinkKey(null)} data-testid="button-batch-form-link-cancel">Cancel</Button>
              <Button type="button" disabled={busy !== null || linkPicked.length === 0} data-testid="button-batch-form-link-confirm"
                onClick={async () => {
                  const count = linkPicked.length; const name = linkGroup.formName;
                  if (await run("link", "forms-link", { key: linkGroup.key, workOrderIds: linkPicked }, () => `${name} linked to ${count} work order${count === 1 ? "" : "s"} (Optional copy).`)) setLinkKey(null);
                }}>
                {busy === "link" ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}Link {linkPicked.length > 0 ? `${linkPicked.length} ` : ""}work order{linkPicked.length === 1 ? "" : "s"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {notice && <div className="text-sm text-green-800" data-testid="text-batch-forms-notice">{notice}</div>}
      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2" data-testid="text-batch-forms-action-error">{error}</div>}
    </div>
  );
}

/** Which work orders of the batch the Master's Yes / No / NA answers (and their uploads) apply to. */
export type BatchB1Links = Record<string, string[]>;
export function BatchB1LinksPanel({ rows, members, masterNo, value, onChange, disabled }: {
  rows: Array<{ key: "riskAssessment" | "safetyChecklists" | "operationalForms"; label: string; answer: string }>;
  members: Array<{ wouuid: string; workOrderNo: string | null }>; masterNo: string | null;
  value: BatchB1Links; onChange: (next: BatchB1Links) => void; disabled: boolean;
}) {
  if (rows.length === 0 || members.length === 0) return null;
  const toggle = (key: string, wouuid: string) => {
    const now = new Set(value?.[key] ?? []);
    if (now.has(wouuid)) now.delete(wouuid); else now.add(wouuid);
    onChange({ ...(value ?? {}), [key]: Array.from(now) });
  };
  return (
    <div className="border border-indigo-200 rounded-md bg-indigo-50/40 p-3" data-testid="panel-batch-b1-links">
      <div className="text-sm font-semibold text-indigo-900">Link the answers above to the work orders of the batch</div>
      <p className="text-xs text-gray-600 mt-0.5 mb-2">
        A ticked work order gets the same answer and its own copy of the uploaded files when the batch is submitted. A work order that is not ticked shows "NA – not linked". The links can be changed until the batch is submitted.
      </p>
      <div className="max-h-80 overflow-auto border rounded bg-white" data-testid="table-batch-b1-links">
        <table className="w-full text-sm">
          <thead className="text-xs text-gray-600 bg-gray-50 sticky top-0">
            <tr>
              <th className="text-left py-1.5 px-2">Work order</th>
              {rows.map((r) => (
                <th key={r.key} className="text-left py-1.5 px-2" data-testid={`row-batch-b1-${r.key}`}>
                  {r.label}: <span className="font-semibold text-gray-800">{r.answer || "—"}</span>
                  {!disabled && members.length > 1 && (
                    <button type="button" className="ml-2 font-normal text-blue-700 hover:underline" data-testid={`button-batch-b1-all-${r.key}`}
                      onClick={() => onChange({ ...(value ?? {}), [r.key]: (value?.[r.key] ?? []).length === members.length ? [] : members.map((m) => m.wouuid) })}>
                      {(value?.[r.key] ?? []).length === members.length ? "untick all" : "tick all"}
                    </button>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="border-t">
              <td className="py-1 px-2 text-gray-800 whitespace-nowrap">{masterNo ?? "Master"} <span className="text-xs text-gray-500">(Master)</span></td>
              {rows.map((r) => <td key={r.key} className="py-1 px-2"><input type="checkbox" checked disabled aria-label="Master work order" /></td>)}
            </tr>
            {members.map((m) => (
              <tr key={m.wouuid} className="border-t" data-testid={`row-batch-b1-member-${m.workOrderNo}`}>
                <td className="py-1 px-2 text-gray-800 whitespace-nowrap">{m.workOrderNo}</td>
                {rows.map((r) => (
                  <td key={r.key} className="py-1 px-2">
                    <input type="checkbox" checked={(value?.[r.key] ?? []).includes(m.wouuid)} disabled={disabled} onChange={() => toggle(r.key, m.wouuid)} data-testid={`checkbox-batch-b1-${r.key}-${m.workOrderNo}`} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
