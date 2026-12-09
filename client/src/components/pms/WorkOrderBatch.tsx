// Work Order Batching (9-Dec-2026) — shared pieces for the Work Order Planner and the Work Order form:
// the batch of a work order, the "Link WO" list, and the Manage Batch window. The server owns every rule
// (who can be linked, the limit, the lock after submit); these screens only show what it says.
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Link2, Loader2, Search, Unlink, X } from "lucide-react";
import { BatchPdfButton } from "@/components/pms/WorkOrderBatchPdf";

export interface BatchWorkOrder {
  id: string; wouuid: string; workOrderNo: string | null; jobTitle: string | null;
  component: string | null; componentCode: string | null; status: string | null;
  assignedTo: string | null; department: string | null; maintenanceBasis: string | null; workOrderType: string | null;
}
export interface BatchMember extends BatchWorkOrder { linkId: string; createdFrom: string; linkedAt: string | null; linkedByName: string | null }
export interface BatchView {
  role: "master" | "inherited";
  master: BatchWorkOrder;
  members: BatchMember[];
  canChange: boolean;
  cannotChangeReason: string | null;
  maxInherited: number;
}
export interface BatchCandidate extends BatchWorkOrder { related: boolean; eligible: boolean; reason: string | null }

const API = "/technical/api/work-order-batches";
export const batchQueryKey = (workOrderId: string | null | undefined) => [`${API}/of`, workOrderId ?? ""];

/** The server's message out of a failed request ("400: {json}"), in plain words. */
export function batchErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const body = raw.replace(/^\d{3}:\s*/, "");
  try {
    const parsed = JSON.parse(body);
    if (parsed?.reason === "ROLE_UNCONFIGURED") return "No access has been configured for your role. Please contact your administrator.";
    if (typeof parsed?.error === "string" && /^Forbidden/i.test(parsed.error)) return "Your role does not have the right to change work orders (Edit on Work Orders in Access Control).";
    if (typeof parsed?.error === "string") return parsed.error;
  } catch { /* not json */ }
  return body || "The request failed. Please try again.";
}

export function refreshBatchViews() {
  queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith(API) });
  queryClient.invalidateQueries({ queryKey: ["/technical/api/work-orders/planner"] });
}

/** The batch a work order is part of (null = none). `enabled` false skips the request. */
export function useWorkOrderBatch(workOrderId: string | null | undefined, enabled = true) {
  return useQuery<{ batch: BatchView | null }>({
    queryKey: batchQueryKey(workOrderId),
    queryFn: async () => (await apiRequest("GET", `${API}/of/${encodeURIComponent(workOrderId as string)}`)).json(),
    enabled: enabled && !!workOrderId,
    staleTime: 15000,
    retry: false,
  });
}

export function BatchRoleBadge({ role, className = "" }: { role: "master" | "inherited" | null | undefined; className?: string }) {
  if (!role) return null;
  return role === "master"
    ? <Badge className={`bg-indigo-600 text-white text-[10px] px-1.5 py-0 ${className}`} data-testid="badge-batch-master">MASTER</Badge>
    : <Badge variant="outline" className={`border-indigo-400 text-indigo-700 text-[10px] px-1.5 py-0 ${className}`} data-testid="badge-batch-inherited">INHERITED</Badge>;
}

const woLine = (wo: BatchWorkOrder) => [wo.component, wo.jobTitle].filter(Boolean).join(" — ");

/**
 * The "Link WO" list: open work orders of the same vessel and department as the Master.
 * Related ones (same Job or same parent component) are shown first; the rest under "All work orders".
 */
export function LinkWorkOrdersDialog({ open, onOpenChange, masterId, masterNo, source, currentCount = 0, onLinked }: {
  open: boolean; onOpenChange: (open: boolean) => void; masterId: string; masterNo?: string | null;
  source: "planner" | "wo_form"; currentCount?: number; onLinked?: (batch: BatchView) => void;
}) {
  const [tab, setTab] = useState<"related" | "all">("related");
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const { data, isLoading, error: loadError } = useQuery<{ candidates: BatchCandidate[]; maxInherited: number }>({
    queryKey: [`${API}/candidates`, masterId],
    queryFn: async () => (await apiRequest("GET", `${API}/candidates/${encodeURIComponent(masterId)}`)).json(),
    enabled: open && !!masterId,
    staleTime: 0,
    retry: false,
  });
  const max = data?.maxInherited ?? 20;
  const candidates = data?.candidates ?? [];
  const relatedCount = candidates.filter((c) => c.related).length;
  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return candidates
      .filter((c) => (tab === "related" ? c.related : true))
      .filter((c) => !term || [c.workOrderNo, c.jobTitle, c.component, c.componentCode, c.assignedTo].some((v) => String(v ?? "").toLowerCase().includes(term)));
  }, [candidates, tab, search]);
  const room = max - currentCount;

  const link = useMutation({
    mutationFn: async () => (await apiRequest("POST", API, { masterId, workOrderIds: Array.from(picked), source })).json() as Promise<{ batch: BatchView }>,
    onSuccess: (res) => { refreshBatchViews(); setPicked(new Set()); setError(null); onLinked?.(res.batch); onOpenChange(false); },
    onError: (e) => setError(batchErrorText(e)),
  });
  const toggle = (id: string) => setPicked((prev) => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next; });

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setPicked(new Set()); setError(null); setSearch(""); } onOpenChange(o); }}>
      <DialogContent className="sm:max-w-3xl" data-testid="dialog-link-work-orders">
        <DialogHeader>
          <DialogTitle>Link work orders{masterNo ? ` to ${masterNo}` : ""}</DialogTitle>
          <DialogDescription>
            The selected work orders become Inherited work orders of this Master. Only open work orders of the same vessel and department can be linked (at most {max}).
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Button size="sm" variant={tab === "related" ? "default" : "outline"} onClick={() => setTab("related")} data-testid="tab-link-related">Related ({relatedCount})</Button>
          <Button size="sm" variant={tab === "all" ? "default" : "outline"} onClick={() => setTab("all")} data-testid="tab-link-all">All work orders ({candidates.length})</Button>
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
            <Input className="pl-8 h-9" placeholder="Search work order, component, job..." value={search} onChange={(e) => setSearch(e.target.value)} data-testid="input-link-search" />
          </div>
        </div>
        <div className="border rounded-md max-h-[46vh] overflow-auto" data-testid="list-link-candidates">
          {isLoading ? (
            <div className="p-6 text-center text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading work orders...</div>
          ) : loadError ? (
            <div className="p-4 text-sm text-red-700" data-testid="text-link-load-error">{batchErrorText(loadError)}</div>
          ) : shown.length === 0 ? (
            <div className="p-6 text-center text-sm text-gray-500">
              {tab === "related" ? "No related open work orders. Look under All work orders." : "No open work orders of this department can be linked."}
            </div>
          ) : shown.map((c) => {
            const checked = picked.has(c.wouuid);
            const full = !checked && picked.size >= room;
            const disabled = !c.eligible || full;
            return (
              <label key={c.wouuid} className={`flex items-start gap-3 px-3 py-2 border-b last:border-b-0 text-sm ${disabled ? "opacity-60" : "cursor-pointer hover:bg-gray-50"}`} data-testid={`row-link-${c.workOrderNo}`}>
                <Checkbox checked={checked} disabled={disabled} onCheckedChange={() => toggle(c.wouuid)} className="mt-0.5" />
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-gray-900">{c.workOrderNo} <span className="font-normal text-gray-500">· {c.status}{c.assignedTo ? ` · ${c.assignedTo}` : ""}</span></div>
                  <div className="text-gray-600 truncate">{woLine(c)}</div>
                  {!c.eligible && c.reason && <div className="text-xs text-amber-700" data-testid={`text-link-reason-${c.workOrderNo}`}>Cannot be linked: {c.reason}</div>}
                  {c.eligible && full && <div className="text-xs text-amber-700">The batch is full ({max} Inherited work orders).</div>}
                </div>
              </label>
            );
          })}
        </div>
        {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2" data-testid="text-link-error">{error}</div>}
        <DialogFooter className="items-center">
          <span className="text-sm text-gray-500 mr-auto" data-testid="text-link-count">{picked.size} selected · {currentCount} already in the batch · limit {max}</span>
          <Button variant="outline" onClick={() => onOpenChange(false)} data-testid="button-link-cancel">Cancel</Button>
          <Button onClick={() => link.mutate()} disabled={picked.size === 0 || link.isPending} data-testid="button-link-confirm">
            {link.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Link2 className="h-4 w-4 mr-1" />}
            Link {picked.size > 0 ? picked.size : ""} work order{picked.size === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The members of a batch with Remove / Add / Cancel batch. Used inside the Manage window and in section A5. */
export function BatchMembersPanel({ batch, source, readOnly = false, onOpenWorkOrder }: {
  batch: BatchView; source: "planner" | "wo_form"; readOnly?: boolean; onOpenWorkOrder?: (wo: BatchWorkOrder) => void;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canChange = batch.canChange && !readOnly;

  const remove = useMutation({
    mutationFn: async (wo: BatchWorkOrder) => (await apiRequest("POST", `${API}/${encodeURIComponent(batch.master.wouuid)}/remove`, { workOrderId: wo.wouuid })).json(),
    onSuccess: () => { setError(null); refreshBatchViews(); },
    onError: (e) => setError(batchErrorText(e)),
  });
  const cancel = useMutation({
    mutationFn: async () => (await apiRequest("POST", `${API}/${encodeURIComponent(batch.master.wouuid)}/cancel`, {})).json(),
    onSuccess: () => { setError(null); setConfirmCancel(false); refreshBatchViews(); },
    onError: (e) => { setConfirmCancel(false); setError(batchErrorText(e)); },
  });
  const open = (wo: BatchWorkOrder) => onOpenWorkOrder
    ? <button type="button" className="text-blue-600 hover:underline font-medium" onClick={() => onOpenWorkOrder(wo)} data-testid={`link-batch-wo-${wo.workOrderNo}`}>{wo.workOrderNo}</button>
    : <span className="font-medium text-gray-900">{wo.workOrderNo}</span>;

  return (
    <div className="space-y-3" data-testid="panel-batch-members">
      <div className="border rounded-md overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-gray-600 text-xs uppercase">
            <tr><th className="text-left px-3 py-2 w-28">Role</th><th className="text-left px-3 py-2">Work order</th><th className="text-left px-3 py-2">Component — Job</th><th className="text-left px-3 py-2 w-32">Assigned to</th><th className="text-left px-3 py-2 w-32">Status</th><th className="px-3 py-2 w-24" /></tr>
          </thead>
          <tbody>
            <tr className="border-t bg-indigo-50/40" data-testid="row-batch-master">
              <td className="px-3 py-2"><BatchRoleBadge role="master" /></td>
              <td className="px-3 py-2">{open(batch.master)}</td>
              <td className="px-3 py-2 text-gray-700">{woLine(batch.master)}</td>
              <td className="px-3 py-2 text-gray-700">{batch.master.assignedTo || "—"}</td>
              <td className="px-3 py-2 text-gray-700">{batch.master.status}</td>
              <td />
            </tr>
            {batch.members.map((m) => (
              <tr key={m.linkId} className="border-t" data-testid={`row-batch-member-${m.workOrderNo}`}>
                <td className="px-3 py-2"><BatchRoleBadge role="inherited" /></td>
                <td className="px-3 py-2">{open(m)}</td>
                <td className="px-3 py-2 text-gray-700">{woLine(m)}</td>
                <td className="px-3 py-2 text-gray-700">{m.assignedTo || "—"}</td>
                <td className="px-3 py-2 text-gray-700">{m.status}</td>
                <td className="px-3 py-2 text-right">
                  {canChange && (
                    <Button variant="ghost" size="sm" className="h-7 text-red-700 hover:text-red-800" disabled={remove.isPending} onClick={() => remove.mutate(m)} data-testid={`button-batch-remove-${m.workOrderNo}`}>
                      <Unlink className="h-3.5 w-3.5 mr-1" />Remove
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!batch.canChange && batch.cannotChangeReason && (
        <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2" data-testid="text-batch-locked">{batch.cannotChangeReason}</div>
      )}
      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2" data-testid="text-batch-error">{error}</div>}
      <div className="flex items-center gap-2">
        <span className="text-sm text-gray-500 mr-auto" data-testid="text-batch-size">{batch.members.length} Inherited work order{batch.members.length === 1 ? "" : "s"} · limit {batch.maxInherited}</span>
        {canChange && (
          <>
            <Button variant="outline" size="sm" onClick={() => setLinkOpen(true)} disabled={batch.members.length >= batch.maxInherited} data-testid="button-batch-add">
              <Link2 className="h-4 w-4 mr-1" />Link more work orders
            </Button>
            {confirmCancel ? (
              <>
                <span className="text-sm text-red-700">Release all {batch.members.length} work orders?</span>
                <Button size="sm" variant="destructive" onClick={() => cancel.mutate()} disabled={cancel.isPending} data-testid="button-batch-cancel-confirm">Yes, cancel batch</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(false)}>No</Button>
              </>
            ) : (
              <Button variant="ghost" size="sm" className="text-red-700" onClick={() => setConfirmCancel(true)} data-testid="button-batch-cancel"><X className="h-4 w-4 mr-1" />Cancel batch</Button>
            )}
          </>
        )}
      </div>
      {linkOpen && (
        <LinkWorkOrdersDialog open={linkOpen} onOpenChange={setLinkOpen} masterId={batch.master.wouuid} masterNo={batch.master.workOrderNo}
          source={source} currentCount={batch.members.length} />
      )}
    </div>
  );
}

/** The Manage Batch window (Work Order Planner, Work Orders list). */
export function ManageBatchDialog({ open, onOpenChange, workOrderId, source, onOpenWorkOrder }: {
  open: boolean; onOpenChange: (open: boolean) => void; workOrderId: string | null; source: "planner" | "wo_form";
  onOpenWorkOrder?: (wo: BatchWorkOrder) => void;
}) {
  const { data, isLoading, error } = useWorkOrderBatch(workOrderId, open);
  const batch = data?.batch ?? null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl" data-testid="dialog-manage-batch">
        <DialogHeader>
          <DialogTitle>Batch of {batch?.master.workOrderNo ?? "work order"}</DialogTitle>
          <DialogDescription>
            The Master work order is filled once; its Inherited work orders are completed together with it. Each work order keeps its own record.
          </DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <div className="p-6 text-center text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading batch...</div>
        ) : error ? (
          <div className="text-sm text-red-700" data-testid="text-manage-batch-error">{batchErrorText(error)}</div>
        ) : !batch ? (
          <div className="p-4 text-sm text-gray-600" data-testid="text-manage-batch-none">This work order is not in a batch any more.</div>
        ) : (
          <BatchMembersPanel batch={batch} source={source} onOpenWorkOrder={onOpenWorkOrder} />
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} data-testid="button-manage-batch-close">Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Work Order form, section A5 "Linked Work Orders": the batch of this work order, or the Link WO button
 * when it is not in one. `open` = the work order can still be worked on (not submitted / completed).
 */
export function LinkedWorkOrdersSection({ workOrderId, workOrderNo, isOpen, onOpenWorkOrder }: {
  workOrderId: string; workOrderNo?: string | null; isOpen: boolean; onOpenWorkOrder?: (wo: BatchWorkOrder) => void;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const { data, isLoading, error } = useWorkOrderBatch(workOrderId);
  const batch = data?.batch ?? null;

  if (isLoading) return <div className="text-sm text-gray-500" data-testid="text-linked-loading"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading linked work orders...</div>;
  if (error) return <div className="text-sm text-gray-500" data-testid="text-linked-error">{batchErrorText(error)}</div>;

  if (!batch) {
    return (
      <div className="flex items-center gap-3" data-testid="panel-linked-none">
        <span className="text-sm text-gray-600 mr-auto">
          This work order is not linked to other work orders. Link related work orders to complete them together: this one becomes the Master and is filled once.
        </span>
        {isOpen ? (
          <Button variant="outline" size="sm" onClick={() => setLinkOpen(true)} data-testid="button-link-wo">
            <Link2 className="h-4 w-4 mr-1" />Link WO
          </Button>
        ) : (
          <span className="text-xs text-gray-500" data-testid="text-link-wo-closed">Work orders can be linked only while this work order is open.</span>
        )}
        {linkOpen && (
          <LinkWorkOrdersDialog open={linkOpen} onOpenChange={setLinkOpen} masterId={workOrderId} masterNo={workOrderNo} source="wo_form" />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid={`panel-linked-${batch.role}`}>
      <div className="flex justify-end"><BatchPdfButton workOrderId={workOrderId} /></div>
      <div className="text-sm text-gray-700">
        {batch.role === "master" ? (
          <>This is the <BatchRoleBadge role="master" className="mx-1" /> work order of a batch. Its completion record is filled once and copied to the Inherited work orders below.</>
        ) : (
          <>This is an <BatchRoleBadge role="inherited" className="mx-1" /> work order. It is completed together with its Master{" "}
            {onOpenWorkOrder
              ? <button type="button" className="text-blue-600 hover:underline font-medium" onClick={() => onOpenWorkOrder(batch.master)} data-testid="link-open-master">{batch.master.workOrderNo}</button>
              : <span className="font-medium">{batch.master.workOrderNo}</span>}
            . The batch is managed from the Master work order.</>
        )}
      </div>
      <BatchMembersPanel batch={batch} source="wo_form" readOnly={batch.role === "inherited"} onOpenWorkOrder={onOpenWorkOrder} />
    </div>
  );
}
