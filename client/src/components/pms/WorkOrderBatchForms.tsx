// Work Order Batching, Stage 4 (9-Dec-2026) — forms in a batch, on the Master work order's form (section B1).
// The forms themselves are filled in the Master's own form list just above (one form row per form). This panel
// shows, for each form of the batch: which work orders need it, the state of each work order's own copy, and
// the other work orders it can be linked to (Optional copy). The office reviewer approves the waiting copies
// together here; the Master (captain) can override all waiting approvals of the batch in one action.
// Second part: the Yes / No / NA rows (Risk Assessment, and Safety / Operational when no form is configured):
// the work orders the Master's answer applies to.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { AlertTriangle, CheckCircle2, Clock, Loader2 } from "lucide-react";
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
  canLink: Array<{ workOrderId: string; wouuid: string; workOrderNo: string | null }>;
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
  const [rejecting, setRejecting] = useState(false);
  const [overriding, setOverriding] = useState(false);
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
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-600">
              <span>Also link to:</span>
              {g.canLink.map((w) => (
                <button key={w.wouuid} type="button" className="px-2 py-0.5 border rounded hover:bg-gray-50 text-gray-700" disabled={busy !== null}
                  onClick={() => run("link", "forms-link", { key: g.key, workOrderIds: [w.workOrderId] }, () => `${w.workOrderNo} linked to ${g.formName} (Optional copy).`)} data-testid={`button-batch-form-link-${g.formId}-${w.workOrderNo}`}>+ {w.workOrderNo}</button>
              ))}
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

      {(decidable.length > 0 || view.canOverride) && (
        <div className="bg-white border rounded-md p-3 space-y-2" data-testid="panel-batch-form-approvals">
          <div className="text-sm text-gray-800 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            {view.awaitingApproval} form {view.awaitingApproval === 1 ? "copy is" : "copies are"} waiting for office approval in this batch.
          </div>
          {(rejecting || overriding) && (
            <Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder={rejecting ? "Remarks for the rejection (required)" : "Reason for the Master override (required)"} data-testid="textarea-batch-form-reason" />
          )}
          <div className="flex flex-wrap gap-2">
            {decidable.length > 0 && !rejecting && !overriding && (
              <>
                <Button type="button" size="sm" disabled={busy !== null} data-testid="button-batch-forms-approve-all"
                  onClick={() => run("approve", "forms-decide", { decision: "approve", wofuuids: decidable }, (r) => `${(r.results as unknown[] | undefined)?.length ?? 0} form copies decided. The result is recorded on each work order.`)}>
                  {busy === "approve" ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}Approve all {decidable.length} waiting {decidable.length === 1 ? "copy" : "copies"}
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => { setRejecting(true); setText(""); }} data-testid="button-batch-forms-reject-all">Reject all...</Button>
              </>
            )}
            {rejecting && (
              <>
                <Button type="button" size="sm" className="bg-red-600 hover:bg-red-700 text-white" disabled={busy !== null || text.trim().length < 3} data-testid="button-batch-forms-reject-confirm"
                  onClick={async () => { if (await run("reject", "forms-decide", { decision: "reject", remarks: text.trim(), wofuuids: decidable }, () => "Rejected. A work order whose copy is rejected leaves the batch and is corrected on its own.")) { setRejecting(false); setText(""); } }}>Reject</Button>
                <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => setRejecting(false)}>Cancel</Button>
              </>
            )}
            {view.canOverride && !rejecting && !overriding && (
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
          <p className="text-xs text-gray-500">Single copies can also be approved or rejected from each work order's own form list.</p>
        </div>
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
      <table className="w-full text-sm">
        <thead className="text-xs text-gray-600">
          <tr><th className="text-left py-1 pr-2">Answer</th><th className="text-left py-1 px-2">{masterNo ?? "Master"}</th>{members.map((m) => <th key={m.wouuid} className="text-left py-1 px-2">{m.workOrderNo}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t" data-testid={`row-batch-b1-${r.key}`}>
              <td className="py-1 pr-2 text-gray-800">{r.label}: <span className="font-medium">{r.answer || "—"}</span></td>
              <td className="py-1 px-2"><input type="checkbox" checked disabled aria-label="Master work order" /></td>
              {members.map((m) => (
                <td key={m.wouuid} className="py-1 px-2">
                  <input type="checkbox" checked={(value?.[r.key] ?? []).includes(m.wouuid)} disabled={disabled} onChange={() => toggle(r.key, m.wouuid)} data-testid={`checkbox-batch-b1-${r.key}-${m.workOrderNo}`} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
