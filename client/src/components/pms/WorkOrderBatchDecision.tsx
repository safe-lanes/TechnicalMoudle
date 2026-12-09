// Work Order Batching, Stage 3 (9-Dec-2026) — approving a batch. One window lists every work order of the
// batch that is waiting: the approver on board decides each one (Approve / Reject, with that work order's own
// remarks), the office reviewer does the same for the work orders in office review. The server owns the rules:
// each work order goes through the normal single approval; a rejected Inherited work order leaves the batch;
// the Master rejected rejects every waiting work order.
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertTriangle, CheckCircle2, Layers, Loader2, XCircle } from "lucide-react";
import { BatchRoleBadge, batchErrorText, refreshBatchViews } from "@/components/pms/WorkOrderBatch";

export interface BatchDecisionRow {
  id: string; wouuid: string; workOrderNo: string | null; role: "master" | "inherited"; jobTitle: string | null; component: string | null;
  status: string | null; maintenanceBasis: string | null; completedOn: string | null; missedCycles: number; approvalTier: string | null;
  justificationRequired: boolean; remarksMin: number; superintendentLocked: boolean; officeReviewNext: boolean;
  waiting: "approval" | "office_review" | null; rejectionComments: string | null;
}
export interface BatchDecisionView {
  role: "master" | "inherited";
  master: { id: string; wouuid: string; workOrderNo: string | null; status: string | null };
  rows: BatchDecisionRow[]; pendingApproval: number; pendingOfficeReview: number; submitIncomplete: boolean;
}
export interface BatchOutcome {
  workOrderId: string; workOrderNo: string | null; role: "master" | "inherited"; action: string; ok: boolean;
  status: string | null; message: string | null; code: string | null; canOverride?: boolean;
}
type Mode = "approval" | "office_review";
interface Choice { action: "approve" | "reject" | "none"; remarks: string; justification: string; comments: string; adminOverride?: boolean }

const API = "/technical/api/work-order-batches";
export const batchDecisionQueryKey = (workOrderId: string | null | undefined) => [`${API}/decision`, workOrderId ?? ""];

/** The batch of a work order as the approver sees it (null = not in a batch). */
export function useBatchDecision(workOrderId: string | null | undefined, enabled = true) {
  return useQuery<{ decision: BatchDecisionView | null }>({
    queryKey: batchDecisionQueryKey(workOrderId),
    queryFn: async () => (await apiRequest("GET", `${API}/decision/${encodeURIComponent(workOrderId as string)}`)).json(),
    enabled: enabled && !!workOrderId,
    staleTime: 10000,
    retry: false,
  });
}

/** The server's per work order problems out of a failed request, when it sent them. */
export function batchProblemsOf(error: unknown): Array<{ workOrderId: string; workOrderNo: string | null; message: string }> {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  try { const parsed = JSON.parse(raw.replace(/^\d{3}:\s*/, "")); return Array.isArray(parsed?.errors) ? parsed.errors : []; } catch { return []; }
}

const dateOnly = (v: string | null) => (v ? v.slice(0, 10).split("-").reverse().join("-") : "—");

export function BatchDecisionDialog({ open, onOpenChange, workOrderId, mode, onDone }: {
  open: boolean; onOpenChange: (open: boolean) => void; workOrderId: string; mode: Mode; onDone?: () => void;
}) {
  const { data, isLoading, error: loadError } = useBatchDecision(workOrderId, open);
  const view = data?.decision ?? null;
  const waiting = useMemo(() => (view?.rows ?? []).filter((r) => r.waiting === mode), [view, mode]);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [outcomes, setOutcomes] = useState<BatchOutcome[] | null>(null);
  const [rejectAll, setRejectAll] = useState(false);
  const [rejectAllComments, setRejectAllComments] = useState("");
  const [hasDecided, setDecided] = useState(false);
  const close = () => {
    if (hasDecided) {
      refreshBatchViews();
      queryClient.invalidateQueries({ queryKey: ["/technical/api/work-orders"] });
      queryClient.invalidateQueries({ queryKey: ["/technical/api/scoped-operation-data"] });
      queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && /\/work-orders\/[^/]+\/context$/.test(q.queryKey[0] as string) });
      onDone?.();
    }
    onOpenChange(false);
  };

  useEffect(() => {
    if (!open) { setDecided(false); setChoices({}); setError(null); setRowErrors({}); setOutcomes(null); setRejectAll(false); setRejectAllComments(""); return; }
    setChoices((prev) => {
      const next: Record<string, Choice> = {};
      for (const r of waiting) next[r.id] = prev[r.id] ?? { action: mode === "approval" ? "approve" : "none", remarks: "", justification: "", comments: "" };
      return next;
    });
  }, [open, waiting, mode]);

  const set = (id: string, patch: Partial<Choice>) => { setRowErrors((p) => { const n = { ...p }; delete n[id]; return n; }); setChoices((p) => ({ ...p, [id]: { ...p[id], ...patch } })); };
  const masterRow = waiting.find((r) => r.role === "master");
  const masterRejected = mode === "approval" && !!masterRow && choices[masterRow.id]?.action === "reject";

  /** What stops Confirm, in plain words (the server checks the same again). */
  const problems = useMemo(() => {
    const out: Record<string, string> = {};
    for (const r of waiting) {
      const c = choices[r.id]; if (!c) continue;
      if (mode === "approval") {
        if (masterRejected && r.role === "inherited") continue;
        if (c.action === "reject" && !c.comments.trim()) out[r.id] = "Rejection comments are required.";
        if (c.action === "approve" && !r.superintendentLocked) {
          if (r.justificationRequired && c.justification.trim().length < 30) out[r.id] = `Justification for the ${r.missedCycles} skipped cycle(s) is required (at least 30 characters).`;
          else if (r.remarksMin > 0 && c.remarks.trim().length < r.remarksMin) out[r.id] = `Approval remarks are required (at least ${r.remarksMin} characters).`;
        }
      } else if (c.action === "reject" && !c.comments.trim()) out[r.id] = "Reviewer comments are required to send a work order back.";
    }
    return out;
  }, [waiting, choices, mode, masterRejected]);
  const decided = waiting.filter((r) => choices[r.id] && choices[r.id].action !== "none").length;
  const canConfirm = !busy && waiting.length > 0 && Object.keys(problems).length === 0 && (mode === "approval" ? decided === waiting.length : decided > 0);

  const send = async (useRejectAll = false) => {
    if (!view) return;
    setBusy(true); setError(null); setRowErrors({});
    try {
      const decisions: Record<string, Record<string, unknown>> = {};
      for (const r of waiting) {
        const c = choices[r.id]; if (!c) continue;
        if (mode === "approval") {
          decisions[r.id] = useRejectAll
            ? { action: "reject", rejectionComments: rejectAllComments.trim() }
            : c.action === "reject" ? { action: "reject", rejectionComments: c.comments.trim() }
            : { action: "approve", ceApprovalRemarks: c.remarks.trim() || null, skippedCyclesJustification: c.justification.trim() || null, ...(c.adminOverride ? { adminOverride: true } : {}) };
        } else if (c.action !== "none") decisions[r.id] = { action: c.action, comments: c.comments.trim() || null };
      }
      const url = `${API}/${encodeURIComponent(view.master.id)}/${mode === "approval" ? "decide" : "office-review"}`;
      const body = await (await apiRequest("POST", url, { decisions })).json();
      setOutcomes(Array.isArray(body?.results) ? body.results : []);
      setRejectAll(false);
      // The lists and the form behind this window are refreshed when it is closed, so the result stays on screen.
      setDecided(true);
    } catch (e) {
      const list = batchProblemsOf(e);
      if (list.length > 0) { setRowErrors(Object.fromEntries(list.map((p) => [p.workOrderId, p.message]))); setError("Nothing was approved or rejected. Correct the work orders marked below."); }
      else setError(batchErrorText(e));
    } finally { setBusy(false); }
  };

  const title = mode === "approval" ? "Approve batch" : "Office review of a batch";
  const failed = (outcomes ?? []).filter((o) => !o.ok);
  return (
    <Dialog open={open} onOpenChange={(o) => { if (busy) return; if (o) onOpenChange(true); else close(); }}>
      <DialogContent className="sm:max-w-5xl max-h-[90vh] overflow-y-auto" data-testid="dialog-batch-decision">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Layers className="h-5 w-5 text-indigo-600" />{title}{view ? ` — Master ${view.master.workOrderNo ?? ""}` : ""}</DialogTitle>
          <DialogDescription>
            {mode === "approval"
              ? "Each work order is approved on its own record: its running hours, next work order and office review follow as for a single approval. A rejected Inherited work order leaves the batch and is corrected on its own. If the Master is rejected, every work order waiting in the batch is rejected."
              : "Decide the work orders of this batch that wait for office review. A work order sent back leaves the batch and is redone by the crew. If the Master is sent back, the work orders still waiting go back with it."}
          </DialogDescription>
        </DialogHeader>

        {isLoading && <div className="text-sm text-gray-500 py-6"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading the batch...</div>}
        {!!loadError && <div className="text-sm text-red-700" data-testid="text-batch-decision-load-error">{batchErrorText(loadError)}</div>}
        {view?.submitIncomplete && mode === "approval" && (
          <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 flex gap-2" data-testid="text-batch-submit-incomplete">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />The batch is not fully submitted yet. The crew must open the Master work order and press Submit batch again before it can be approved.
          </div>
        )}

        {outcomes ? (
          <div className="space-y-2" data-testid="list-batch-outcomes">
            <div className="text-sm font-medium text-gray-800">{failed.length === 0 ? "Done." : `${failed.length} work order(s) could not be decided. The others are done.`}</div>
            {outcomes.map((o) => (
              <div key={o.workOrderId} className={`flex items-start gap-2 text-sm border rounded px-3 py-2 ${o.ok ? "bg-white" : "bg-red-50 border-red-200"}`} data-testid={`row-batch-outcome-${o.workOrderNo}`}>
                {o.ok ? <CheckCircle2 className="h-4 w-4 text-green-600 mt-0.5 shrink-0" /> : <XCircle className="h-4 w-4 text-red-600 mt-0.5 shrink-0" />}
                <BatchRoleBadge role={o.role} className="mt-0.5" />
                <span className="font-medium whitespace-nowrap">{o.workOrderNo}</span>
                <span className={o.ok ? "text-gray-700" : "text-red-800"}>{o.message}{o.ok && o.status ? ` (${o.status})` : ""}</span>
              </div>
            ))}
          </div>
        ) : view && waiting.length === 0 && !isLoading ? (
          <div className="text-sm text-gray-600 py-4" data-testid="text-batch-nothing-waiting">
            No work order of this batch is waiting for {mode === "approval" ? "approval" : "office review"}.
          </div>
        ) : (
          <div className="space-y-3">
            {waiting.map((r) => {
              const c = choices[r.id] ?? { action: "none", remarks: "", justification: "", comments: "" };
              const follows = masterRejected && r.role === "inherited";
              const problem = rowErrors[r.id] ?? problems[r.id];
              return (
                <div key={r.id} className={`border rounded-md p-3 ${rowErrors[r.id] ? "border-red-300 bg-red-50/40" : ""}`} data-testid={`row-batch-decision-${r.workOrderNo}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <BatchRoleBadge role={r.role} />
                    <span className="font-medium text-sm text-gray-900">{r.workOrderNo}</span>
                    <span className="text-sm text-gray-600 truncate">{[r.component, r.jobTitle].filter(Boolean).join(" — ")}</span>
                    <span className="text-xs text-gray-500 ml-auto whitespace-nowrap">Completed {dateOnly(r.completedOn)} · {r.maintenanceBasis ?? ""}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
                    {r.missedCycles >= 1 && <span className="text-amber-700">{r.missedCycles} skipped cycle(s)</span>}
                    {mode === "approval" && r.officeReviewNext && <span>After approval: office review</span>}
                    {r.superintendentLocked && <span className="text-red-700" data-testid={`text-batch-locked-${r.workOrderNo}`}>Locked: waiting for the Superintendent's acknowledgment. If approved now it stays in Pending Approval.</span>}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-4 text-sm">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input type="radio" name={`decision-${r.id}`} checked={!follows && c.action === "approve"} disabled={busy || follows} onChange={() => set(r.id, { action: "approve" })} data-testid={`radio-batch-approve-${r.workOrderNo}`} />Approve
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input type="radio" name={`decision-${r.id}`} checked={follows || c.action === "reject"} disabled={busy || follows} onChange={() => set(r.id, { action: "reject" })} data-testid={`radio-batch-reject-${r.workOrderNo}`} />{mode === "approval" ? "Reject" : "Send back"}
                    </label>
                    {mode === "office_review" && (
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="radio" name={`decision-${r.id}`} checked={c.action === "none"} disabled={busy} onChange={() => set(r.id, { action: "none" })} data-testid={`radio-batch-none-${r.workOrderNo}`} />No decision now
                      </label>
                    )}
                    {follows && <span className="text-xs text-red-700">Rejected with the Master.</span>}
                  </div>
                  {!follows && c.action === "approve" && mode === "approval" && (
                    <div className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-3">
                      {r.justificationRequired && (
                        <div>
                          <label className="text-xs text-gray-600">Justification for skipped cycles * (at least 30 characters)</label>
                          <Textarea rows={2} value={c.justification} disabled={busy} onChange={(e) => set(r.id, { justification: e.target.value })} data-testid={`textarea-batch-justification-${r.workOrderNo}`} />
                        </div>
                      )}
                      <div>
                        <label className="text-xs text-gray-600">Approval remarks{r.remarksMin > 0 ? ` * (at least ${r.remarksMin} characters)` : " (optional)"}</label>
                        <Textarea rows={2} value={c.remarks} disabled={busy} onChange={(e) => set(r.id, { remarks: e.target.value })} data-testid={`textarea-batch-remarks-${r.workOrderNo}`} />
                      </div>
                    </div>
                  )}
                  {!follows && c.action === "reject" && (
                    <div className="mt-2">
                      <label className="text-xs text-gray-600">{mode === "approval" ? "Rejection comments *" : "Reviewer comments *"}</label>
                      <Textarea rows={2} maxLength={500} value={c.comments} disabled={busy} onChange={(e) => set(r.id, { comments: e.target.value })} data-testid={`textarea-batch-reject-comments-${r.workOrderNo}`} />
                    </div>
                  )}
                  {mode === "office_review" && c.action === "approve" && (
                    <div className="mt-2">
                      <label className="text-xs text-gray-600">Reviewer comments (optional)</label>
                      <Textarea rows={2} value={c.comments} disabled={busy} onChange={(e) => set(r.id, { comments: e.target.value })} data-testid={`textarea-batch-review-comments-${r.workOrderNo}`} />
                    </div>
                  )}
                  {problem && <div className="mt-2 text-xs text-red-700" data-testid={`text-batch-decision-problem-${r.workOrderNo}`}>{problem}</div>}
                </div>
              );
            })}
            {rejectAll && (
              <div className="border border-red-200 bg-red-50 rounded-md p-3" data-testid="panel-batch-reject-all">
                <label className="text-sm font-medium text-red-800">Reject the whole batch: every work order goes back to the crew and the batch stays together. Comments *</label>
                <Textarea rows={2} maxLength={400} className="mt-1 bg-white" value={rejectAllComments} disabled={busy} onChange={(e) => setRejectAllComments(e.target.value)} data-testid="textarea-batch-reject-all" />
                <div className="mt-2 flex gap-2 justify-end">
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setRejectAll(false)}>Cancel</Button>
                  <Button type="button" size="sm" className="bg-red-600 hover:bg-red-700 text-white" disabled={busy || !rejectAllComments.trim()} onClick={() => send(true)} data-testid="button-batch-reject-all-confirm">
                    {busy ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}Reject whole batch
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2" data-testid="text-batch-decision-error">{error}</div>}
        <DialogFooter className="gap-2">
          {outcomes ? (
            <Button type="button" onClick={close} data-testid="button-batch-decision-close">Close</Button>
          ) : (
            <>
              {mode === "approval" && waiting.length > 0 && !rejectAll && !view?.submitIncomplete && (
                <Button type="button" variant="outline" className="mr-auto border-red-300 text-red-700 hover:bg-red-50" disabled={busy} onClick={() => setRejectAll(true)} data-testid="button-batch-reject-all">Reject whole batch</Button>
              )}
              <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
              <Button type="button" disabled={!canConfirm || rejectAll || (mode === "approval" && !!view?.submitIncomplete)} onClick={() => send(false)} data-testid="button-batch-decision-confirm">
                {busy ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}Confirm
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Shown on the form of a work order that is in a batch and waits for approval or office review: the decision
 * is taken for the batch, in one window.
 */
export function BatchDecisionBanner({ workOrderId, status, canApprove = true, canOfficeReview, onDone }: {
  workOrderId: string; status: string | null | undefined; canApprove?: boolean; canOfficeReview: boolean; onDone?: () => void;
}) {
  const waitingHere = status === "Pending Approval" || status === "Pending Office Review";
  const { data } = useBatchDecision(workOrderId, waitingHere);
  const view = data?.decision ?? null;
  const [open, setOpen] = useState<Mode | null>(null);
  if (!view || !waitingHere) return null;
  const mode: Mode = status === "Pending Approval" ? "approval" : "office_review";
  const count = mode === "approval" ? view.pendingApproval : view.pendingOfficeReview;
  const allowed = mode === "approval" ? canApprove : canOfficeReview;
  return (
    <div className="mx-4 mt-3 flex flex-wrap items-center gap-3 border border-indigo-200 bg-indigo-50 rounded-md px-4 py-3" data-testid="banner-batch-decision">
      <Layers className="h-5 w-5 text-indigo-600 shrink-0" />
      <div className="text-sm text-indigo-900">
        This work order is part of the batch of <span className="font-medium">{view.master.workOrderNo}</span>.{" "}
        {mode === "approval"
          ? `It is approved or rejected in the batch approval (${count} work order${count === 1 ? "" : "s"} waiting).`
          : `${count} work order${count === 1 ? "" : "s"} of the batch wait${count === 1 ? "s" : ""} for office review.`}
        {view.submitIncomplete && mode === "approval" ? " The batch is not fully submitted yet." : ""}
      </div>
      {allowed && (
        <Button type="button" size="sm" className="ml-auto bg-indigo-600 hover:bg-indigo-700 text-white" onClick={() => setOpen(mode)} data-testid="button-open-batch-decision">
          {mode === "approval" ? "Approve batch" : "Office review of the batch"}
        </Button>
      )}
      {open && <BatchDecisionDialog open onOpenChange={(o) => { if (!o) setOpen(null); }} workOrderId={workOrderId} mode={open} onDone={onDone} />}
    </div>
  );
}

/**
 * Operation Dashboard, Pending Approvals: one line per batch that has work orders waiting, with Open batch
 * (the same window as on the work order form). Rows carry the batch mark from the server.
 */
export function BatchPendingStrip({ rows, canDecide, onDone }: {
  rows: Array<{ id: string; status?: string | null; batchRole?: string | null; batchMasterWouuid?: string | null; batchMasterNo?: string | null; batchSize?: number | null }>;
  canDecide: boolean; onDone?: () => void;
}) {
  const [open, setOpen] = useState<{ workOrderId: string; mode: Mode } | null>(null);
  const batches = useMemo(() => {
    const map = new Map<string, { masterNo: string | null; size: number | null; waiting: number; firstId: string; mode: Mode }>();
    for (const r of rows) {
      if (!r.batchMasterWouuid) continue;
      const mode: Mode = r.status === "Pending Office Review" ? "office_review" : "approval";
      const key = `${r.batchMasterWouuid}|${mode}`;
      const b = map.get(key) ?? { masterNo: r.batchMasterNo ?? null, size: r.batchSize ?? null, waiting: 0, firstId: r.id, mode };
      b.waiting += 1;
      if (r.batchRole === "master") b.firstId = r.id;
      map.set(key, b);
    }
    return Array.from(map.entries());
  }, [rows]);
  if (batches.length === 0) return null;
  const total = batches.reduce((n, [, b]) => n + b.waiting, 0);
  return (
    <div className="px-4 py-2 border-b border-gray-200 bg-indigo-50/60 space-y-1" data-testid="strip-batch-pending">
      <div className="text-xs font-medium text-indigo-900" data-testid="text-batch-pending-count">{batches.length} Batch{batches.length === 1 ? "" : "es"} ({total} WO{total === 1 ? "" : "s"})</div>
      {batches.map(([key, b]) => (
        <div key={key} className="flex flex-wrap items-center gap-2 text-sm" data-testid={`row-batch-pending-${b.masterNo}`}>
          <Layers className="h-4 w-4 text-indigo-600" />
          <span className="text-gray-800">Batch completion — Master <span className="font-medium">{b.masterNo ?? "work order"}</span></span>
          <span className="text-xs text-gray-600">{b.waiting} work order{b.waiting === 1 ? "" : "s"} waiting for {b.mode === "approval" ? "approval" : "office review"}{b.size ? ` · ${b.size} in the batch` : ""}</span>
          {canDecide && (
            <Button type="button" size="sm" className="h-7 text-xs ml-auto bg-indigo-600 hover:bg-indigo-700 text-white" onClick={() => setOpen({ workOrderId: b.firstId, mode: b.mode })} data-testid={`button-open-batch-${b.masterNo}`}>Open batch</Button>
          )}
        </div>
      ))}
      {open && <BatchDecisionDialog open onOpenChange={(o) => { if (!o) setOpen(null); }} workOrderId={open.workOrderId} mode={open.mode} onDone={onDone} />}
    </div>
  );
}
