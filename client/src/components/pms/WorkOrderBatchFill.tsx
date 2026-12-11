// Work Order Batching, Stage 2 (9-Dec-2026) — the Master work order's form collects, for each Inherited work
// order of its batch, that work order's own details: job experience / notes, uploads, the running hours
// reading and WO Completion RH, and the spares consumed. The shared details (dates, performed by, work
// carried out) are entered once in the Master's own Part B. The server owns the rules and stores each work
// order's details on that work order; this panel only collects them.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { uploadDocumentWithScanFeedback } from "@/lib/documentUploadScan";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ChevronDown, ChevronRight, Loader2, Paperclip, Plus, Save, Trash2, Upload } from "lucide-react";
import { BatchRoleBadge, batchErrorText } from "@/components/pms/WorkOrderBatch";

export interface FillSpareLine {
  partNo: string; partCode?: string; description?: string; quantityConsumed: string | number;
  location?: string; locationId?: number | null; comments?: string; _deductedQty?: number;
}
export interface MemberFill {
  jobExperienceNotes: string; woCompletionRh: string; currentReading: string; currentReadingDate: string;
  consumedSpareParts: FillSpareLine[];
}
export interface BatchFillMember {
  id: string; wouuid: string; workOrderNo: string | null; jobTitle: string | null; component: string | null;
  componentCode: string | null; status: string | null; assignedTo: string | null; maintenanceBasis: string | null;
  readingApplies: boolean; completionRhShown: boolean; completionRhRequired: boolean;
  meterId: string | null; meterName: string | null; meterCurrent: string | null; sameMeterAsMaster: boolean;
  lastDoneRh: string | null; requiredSpareParts: Array<Record<string, unknown>>; fill: MemberFill;
  /** Its own details can still be entered (false once it is submitted / completed). */
  editable?: boolean;
}
export interface BatchFillView {
  role: "master" | "inherited";
  canFill: boolean;
  cannotFillReason: string | null;
  master: { id: string; wouuid: string; workOrderNo: string | null; status: string | null; vesselId: string | null; meterId: string | null;
    shared: Record<"startDateTime" | "completionDateTime" | "dateOfCompletion" | "performedBy" | "executionAssignedTo" | "workCarriedOut", string> };
  members: BatchFillMember[];
}
interface InventoryItem { spare: { id: number; partCode: string; partName: string }; robTotal: number; locations: Array<{ locationId: number; locationName: string; qty: number }> }
interface WoDocument { id: string; documentType: string; fileName: string; fileSize?: number | null }

const API = "/technical/api/work-order-batches";
export const batchFillQueryKey = (workOrderId: string | null | undefined) => [`${API}/fill`, workOrderId ?? ""];

/** What is entered for a batch (null = the work order is not in a batch). */
export function useBatchFill(workOrderId: string | null | undefined, enabled = true) {
  return useQuery<{ fill: BatchFillView | null }>({
    queryKey: batchFillQueryKey(workOrderId),
    queryFn: async () => (await apiRequest("GET", `${API}/fill/${encodeURIComponent(workOrderId as string)}`)).json(),
    enabled: enabled && !!workOrderId,
    staleTime: 10000,
    retry: false,
  });
}

const partKey = (l: FillSpareLine) => String(l.partCode || l.partNo || "").trim();
const lineKey = (l: FillSpareLine) => `${partKey(l)}::${String(l.location || "").trim().toLowerCase()}`;
const qtyOf = (l: FillSpareLine) => { const n = Number(l.quantityConsumed); return Number.isFinite(n) ? n : 0; };

/**
 * 11-Dec-2026 (Jeevan, QA round 1) — "+ Add Spare Part" of an Inherited work order: the same kind of window as
 * on a single work order, with two lists: the spares of this work order's component, and all spares of the vessel.
 */
interface ComponentSpareItem { spare: { id?: number; partCode?: string | null; partNumber?: string | null; partName?: string | null; location?: string | null; location2?: string | null; robLocationA?: number | null; robLocationB?: number | null } }
interface PickState { selected: boolean; qty: string; location: string; comments: string }
function BatchSpareDialog({ member, vesselId, inventory, onAdd, onClose }: {
  member: BatchFillMember; vesselId: string; inventory: InventoryItem[];
  onAdd: (lines: FillSpareLine[]) => void; onClose: () => void;
}) {
  const [tab, setTab] = useState<"component" | "vessel">(member.componentCode ? "component" : "vessel");
  const [search, setSearch] = useState("");
  const [picks, setPicks] = useState<Record<string, PickState>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const { data: componentData, isLoading: loadingComponent } = useQuery<{ success?: boolean; data?: ComponentSpareItem[] }>({
    queryKey: [`/technical/api/inventory/spares-by-component-code/${vesselId}/${encodeURIComponent(member.componentCode ?? "")}`],
    enabled: !!vesselId && !!member.componentCode,
    staleTime: 60000,
    retry: false,
  });
  const componentItems: InventoryItem[] = useMemo(() => {
    const out: InventoryItem[] = [];
    for (const c of componentData?.data ?? []) {
      const code = String(c.spare.partCode || c.spare.partNumber || "").trim();
      if (!code) continue;
      const known = inventory.find((i) => i.spare.partCode === code);
      if (known) { out.push(known); continue; }
      const locations = [
        c.spare.location ? { locationId: 0, locationName: c.spare.location, qty: Number(c.spare.robLocationA ?? 0) } : null,
        c.spare.location2 ? { locationId: 0, locationName: c.spare.location2, qty: Number(c.spare.robLocationB ?? 0) } : null,
      ].filter(Boolean) as InventoryItem["locations"];
      out.push({ spare: { id: Number(c.spare.id ?? 0), partCode: code, partName: String(c.spare.partName ?? "") }, robTotal: locations.reduce((n, l) => n + l.qty, 0), locations });
    }
    return out;
  }, [componentData, inventory]);
  const needle = search.trim().toLowerCase();
  const listed = (tab === "component" ? componentItems : inventory).filter((i) => !needle || `${i.spare.partCode} ${i.spare.partName}`.toLowerCase().includes(needle));
  const shown = listed.slice(0, 200);
  const pick = (code: string): PickState => picks[code] ?? { selected: false, qty: "", location: "", comments: "" };
  const setPick = (code: string, patch: Partial<PickState>) => setPicks((prev) => ({ ...prev, [code]: { ...pick(code), ...patch } }));
  const chosen = Object.entries(picks).filter(([, v]) => v.selected);

  const add = () => {
    const lines: FillSpareLine[] = [];
    for (const [code, v] of chosen) {
      const item = inventory.find((i) => i.spare.partCode === code) ?? componentItems.find((i) => i.spare.partCode === code);
      const qty = Number(v.qty);
      if (!Number.isFinite(qty) || qty <= 0) { setProblem(`Enter the quantity used for ${code}.`); return; }
      if (!v.location) { setProblem(`Select the location for ${code}.`); return; }
      const loc = item?.locations.find((l) => l.locationName === v.location);
      if (loc && qty > Number(loc.qty)) { setProblem(`The quantity for ${code} (${qty}) is more than the stock at ${v.location} (${loc.qty}).`); return; }
      lines.push({ partNo: code, partCode: code, description: item?.spare.partName ?? "", quantityConsumed: String(v.qty), location: v.location, locationId: loc?.locationId || null, comments: v.comments });
    }
    if (lines.length === 0) { setProblem("Select at least one spare part."); return; }
    onAdd(lines);
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-[85vw] max-h-[85vh] overflow-hidden flex flex-col" data-testid="dialog-batch-spares">
        <DialogHeader>
          <DialogTitle>Select Spare Parts for {member.workOrderNo}</DialogTitle>
          <DialogDescription>{[member.component, member.jobTitle].filter(Boolean).join(" — ")}. Select the spare parts consumed on this work order and enter the quantity used from each location.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2 border-b pb-2">
          <button type="button" onClick={() => setTab("component")} data-testid="tab-batch-spares-component"
            className={`px-3 py-1.5 text-sm rounded-t border-b-2 ${tab === "component" ? "border-blue-600 text-blue-700 font-semibold" : "border-transparent text-gray-600 hover:text-gray-900"}`}>
            Spares of the component{member.componentCode ? ` (${componentItems.length})` : ""}
          </button>
          <button type="button" onClick={() => setTab("vessel")} data-testid="tab-batch-spares-vessel"
            className={`px-3 py-1.5 text-sm rounded-t border-b-2 ${tab === "vessel" ? "border-blue-600 text-blue-700 font-semibold" : "border-transparent text-gray-600 hover:text-gray-900"}`}>
            All vessel spares ({inventory.length})
          </button>
          <Input className="ml-auto h-8 w-72" placeholder="Search part code or name" value={search} onChange={(e) => setSearch(e.target.value)} data-testid="input-batch-spares-search" />
        </div>
        <div className="flex-1 overflow-auto">
          {tab === "component" && loadingComponent ? (
            <div className="py-8 text-center text-gray-500"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading spare parts...</div>
          ) : shown.length === 0 ? (
            <div className="py-8 text-center text-gray-500" data-testid="text-batch-spares-empty">
              {tab === "component" ? (member.componentCode ? "No spare parts are linked to this component. Use the tab All vessel spares." : "This work order has no component code. Use the tab All vessel spares.") : "No spare found."}
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 sticky top-0 text-xs text-gray-600">
                <tr>
                  <th className="text-left py-2 px-2 w-12">Select</th><th className="text-left py-2 px-2">Part Code</th><th className="text-left py-2 px-2">Description</th>
                  <th className="text-left py-2 px-2">ROB by location</th><th className="text-left py-2 px-2 w-24">Qty to Use</th><th className="text-left py-2 px-2 w-44">From Location</th><th className="text-left py-2 px-2">Comments</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((item) => {
                  const code = item.spare.partCode; const v = pick(code);
                  return (
                    <tr key={`${tab}-${code}`} className="border-t hover:bg-gray-50" data-testid={`row-batch-spare-pick-${code}`}>
                      <td className="py-1.5 px-2"><input type="checkbox" checked={v.selected} onChange={(e) => setPick(code, { selected: e.target.checked })} data-testid={`checkbox-batch-spare-pick-${code}`} /></td>
                      <td className="py-1.5 px-2 font-mono text-xs">{code}</td>
                      <td className="py-1.5 px-2">{item.spare.partName || "—"}</td>
                      <td className="py-1.5 px-2 text-gray-700">{item.locations.length ? item.locations.map((l) => `${l.locationName}: ${l.qty}`).join(" · ") : "—"}</td>
                      <td className="py-1.5 px-2"><Input type="number" min="0" className="h-8 w-20" placeholder="0" value={v.qty} data-testid={`input-batch-spare-pick-qty-${code}`}
                        onChange={(e) => { const first = item.locations.find((l) => Number(l.qty) > 0) ?? item.locations[0]; setPick(code, { qty: e.target.value, selected: e.target.value ? true : v.selected, location: v.location || first?.locationName || "" }); }} /></td>
                      <td className="py-1.5 px-2">
                        <select className="border rounded px-1 py-1 text-sm w-full bg-white" value={v.location} onChange={(e) => setPick(code, { location: e.target.value })} data-testid={`select-batch-spare-pick-location-${code}`}>
                          <option value="">Select</option>
                          {item.locations.map((l) => <option key={`${l.locationId}-${l.locationName}`} value={l.locationName}>{l.locationName} ({l.qty})</option>)}
                        </select>
                      </td>
                      <td className="py-1.5 px-2"><Input className="h-8" placeholder="Comments..." value={v.comments} onChange={(e) => setPick(code, { comments: e.target.value })} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {listed.length > shown.length && <div className="text-xs text-gray-500 px-2 py-2">Showing the first {shown.length} of {listed.length}. Type in the search box to narrow the list.</div>}
        </div>
        {problem && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2" data-testid="text-batch-spares-problem">{problem}</div>}
        <DialogFooter className="pt-3 border-t">
          <span className="mr-auto text-xs text-gray-500 self-center">{chosen.length} selected</span>
          <Button type="button" variant="outline" onClick={onClose} data-testid="button-batch-spares-cancel">Cancel</Button>
          <Button type="button" onClick={add} disabled={chosen.length === 0} data-testid="button-batch-spares-add">Add Selected Spares</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Uploads of one Inherited work order (kept on that work order, document type "other" as in section B2). */
function MemberUploads({ member, vesselId, disabled }: { member: BatchFillMember; vesselId: string; disabled: boolean }) {
  const key = [`/technical/api/work-orders/${member.id}/documents`];
  const { data } = useQuery<WoDocument[]>({ queryKey: key, queryFn: async () => (await apiRequest("GET", key[0])).json(), staleTime: 10000, retry: false });
  const docs = (Array.isArray(data) ? data : []).filter((d) => d.documentType === "other");
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const upload = async (file: File) => {
    setBusy(true); setError(null);
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("The file is larger than 5 MB.");
      const form = new FormData();
      form.append("file", file); form.append("documentType", "other"); form.append("vesselId", vesselId);
      const res = await uploadDocumentWithScanFeedback(`/technical/api/work-orders/${member.id}/documents`, { method: "POST", body: form });
      if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
      queryClient.invalidateQueries({ queryKey: key });
    } catch (e) { setError(batchErrorText(e)); } finally { setBusy(false); if (input.current) input.current.value = ""; }
  };
  const remove = async (doc: WoDocument) => {
    setBusy(true); setError(null);
    try { await apiRequest("DELETE", `/technical/api/work-order-documents/${doc.id}`); queryClient.invalidateQueries({ queryKey: key }); }
    catch (e) { setError(batchErrorText(e)); } finally { setBusy(false); }
  };
  const view = async (doc: WoDocument) => {
    try {
      const body = await (await apiRequest("GET", `/technical/api/work-order-documents/${doc.id}/download`)).json();
      if (body?.dataUrl) { const a = document.createElement("a"); a.href = body.dataUrl; a.download = body.fileName || doc.fileName; document.body.appendChild(a); a.click(); a.remove(); }
    } catch (e) { setError(batchErrorText(e)); }
  };
  return (
    <div data-testid={`batch-uploads-${member.workOrderNo}`}>
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium text-gray-700">Uploads</span>
        <span className="text-xs text-gray-400">{docs.length}/5</span>
        {!disabled && docs.length < 5 && (
          <>
            <input ref={input} type="file" className="hidden" accept=".pdf,.jpg,.jpeg,.png,.xlsx,.xls,.csv,.doc,.docx"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); }} data-testid={`input-batch-upload-${member.workOrderNo}`} />
            <Button type="button" variant="outline" size="sm" className="h-7" disabled={busy} onClick={() => input.current?.click()} data-testid={`button-batch-upload-${member.workOrderNo}`}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Upload className="h-3.5 w-3.5 mr-1" />}Upload
            </Button>
          </>
        )}
      </div>
      {docs.length > 0 && (
        <ul className="mt-1 space-y-1">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center gap-2 text-sm">
              <Paperclip className="h-3.5 w-3.5 text-gray-400" />
              <button type="button" className="text-blue-600 hover:underline truncate" onClick={() => view(d)} data-testid={`link-batch-doc-${d.fileName}`}>{d.fileName}</button>
              {!disabled && <button type="button" className="text-red-600 hover:text-red-800" title="Remove this file" onClick={() => remove(d)} disabled={busy}><Trash2 className="h-3.5 w-3.5" /></button>}
            </li>
          ))}
        </ul>
      )}
      {error && <div className="text-xs text-red-700 mt-1">{error}</div>}
    </div>
  );
}

export function BatchFillSection({ workOrderId, vesselId, disabled = false, masterSpareLines = [], registerSave, submitErrors = [] }: {
  workOrderId: string; vesselId: string; disabled?: boolean; masterSpareLines?: FillSpareLine[];
  /** What the batch submit found wrong, per work order. */
  submitErrors?: Array<{ workOrderId: string; workOrderNo: string | null; role?: string; message: string }>;
  /** The form's own Save Draft calls this, so one press saves the Master and the Inherited details. */
  registerSave?: (save: (() => Promise<boolean>) | null) => void;
}) {
  const { data, isLoading, error: loadError } = useBatchFill(workOrderId);
  const fill = data?.fill ?? null;
  const [edits, setEdits] = useState<Record<string, MemberFill>>({});
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [addFor, setAddFor] = useState<string | null>(null);

  const { data: inventoryData } = useQuery<{ data: InventoryItem[] }>({
    queryKey: [`/technical/api/inventory/spares-with-inventory/${vesselId}`],
    enabled: !!vesselId && !!fill && fill.role === "master",
    staleTime: 60000,
  });
  const inventory = inventoryData?.data ?? [];
  const stockAt = useCallback((line: FillSpareLine): number | null => {
    const item = inventory.find((i) => i.spare.partCode === partKey(line));
    if (!item) return null;
    const loc = item.locations.find((l) => l.locationName.trim().toLowerCase() === String(line.location || "").trim().toLowerCase());
    return loc ? Number(loc.qty) : null;
  }, [inventory]);

  // Take the server's values whenever they arrive, unless the user has unsaved changes.
  useEffect(() => {
    if (!fill || dirty) return;
    setEdits(Object.fromEntries(fill.members.map((m) => [m.wouuid, { ...m.fill, consumedSpareParts: m.fill.consumedSpareParts.map((l) => ({ ...l })) }])));
    setOpen((prev) => (Object.keys(prev).length ? prev : Object.fromEntries(fill.members.map((m, i) => [m.wouuid, i === 0]))));
  }, [fill, dirty]);

  const members = fill?.members ?? [];
  const canEditBatch = !!fill && fill.role === "master" && fill.canFill && !disabled;
  // Open the panel of every work order the submit complained about.
  useEffect(() => {
    if (submitErrors.length === 0 || !fill) return;
    const bad = new Set(submitErrors.map((e) => e.workOrderId));
    setOpen((prev) => ({ ...prev, ...Object.fromEntries(fill.members.filter((m) => bad.has(m.id)).map((m) => [m.wouuid, true])) }));
  }, [submitErrors, fill]);
  const masterErrors = submitErrors.filter((e) => !!fill && e.workOrderId === fill.master.id);
  const change = (wouuid: string, patch: Partial<MemberFill>) => { setDirty(true); setSavedAt(null); setEdits((prev) => ({ ...prev, [wouuid]: { ...prev[wouuid], ...patch } })); };
  const changeLine = (wouuid: string, index: number, patch: Partial<FillSpareLine>) =>
    change(wouuid, { consumedSpareParts: (edits[wouuid]?.consumedSpareParts ?? []).map((l, i) => (i === index ? { ...l, ...patch } : l)) });

  /** The first work order of each meter carries the reading; the others on that meter follow it. */
  const meterLeader = useMemo(() => {
    const leader = new Map<string, BatchFillMember>();
    for (const m of members) if (m.readingApplies && m.meterId && !m.sameMeterAsMaster && !leader.has(m.meterId)) leader.set(m.meterId, m);
    return leader;
  }, [members]);

  /** Total quantity of one spare at one location across the whole batch (Master + every Inherited work order). */
  const batchTotals = useMemo(() => {
    const totals = new Map<string, { qty: number; users: Set<string> }>();
    const add = (line: FillSpareLine, who: string) => {
      if (!partKey(line) || !line.location) return;
      const t = totals.get(lineKey(line)) ?? { qty: 0, users: new Set<string>() };
      t.qty += qtyOf(line); t.users.add(who); totals.set(lineKey(line), t);
    };
    masterSpareLines.forEach((l) => add(l, "the Master"));
    members.forEach((m) => (edits[m.wouuid]?.consumedSpareParts ?? []).forEach((l) => add(l, m.workOrderNo ?? m.id)));
    return totals;
  }, [edits, members, masterSpareLines]);

  const problems = useMemo(() => {
    const out: string[] = [];
    for (const m of members) {
      for (const line of edits[m.wouuid]?.consumedSpareParts ?? []) {
        const q = Number(line.quantityConsumed);
        if (!Number.isInteger(q) || q < 1) out.push(`${m.workOrderNo}: quantity of ${partKey(line)} must be a whole number of at least 1.`);
        if (!line.location) out.push(`${m.workOrderNo}: choose a location for ${partKey(line)}.`);
        const stock = stockAt(line); const total = batchTotals.get(lineKey(line));
        if (stock !== null && total && total.qty > stock) out.push(`${partKey(line)} at ${line.location}: ${total.qty} are used in this batch but only ${stock} are in stock.`);
      }
    }
    return Array.from(new Set(out));
  }, [edits, members, stockAt, batchTotals]);

  const save = useCallback(async (): Promise<boolean> => {
    if (!fill || fill.role !== "master" || !dirty) return true;
    if (problems.length > 0) { setError(problems[0]); return false; }
    setSaving(true); setError(null);
    try {
      const payload: Record<string, MemberFill> = {};
      for (const m of members) {
        const e = edits[m.wouuid]; if (!e) continue;
        const follows = !!m.meterId && meterLeader.get(m.meterId)?.wouuid !== m.wouuid;
        const leader = m.meterId ? meterLeader.get(m.meterId) : undefined;
        const lead = leader ? edits[leader.wouuid] : undefined;
        payload[m.wouuid] = follows && lead ? { ...e, currentReading: lead.currentReading, currentReadingDate: lead.currentReadingDate } : e;
      }
      await apiRequest("POST", `${API}/${encodeURIComponent(fill.master.wouuid)}/fill`, { members: payload });
      setDirty(false); setSavedAt(new Date().toLocaleTimeString());
      queryClient.invalidateQueries({ queryKey: batchFillQueryKey(workOrderId) });
      return true;
    } catch (e) { setError(batchErrorText(e)); return false; } finally { setSaving(false); }
  }, [fill, dirty, problems, members, edits, meterLeader, workOrderId]);

  useEffect(() => { registerSave?.(fill?.role === "master" ? save : null); return () => registerSave?.(null); }, [registerSave, save, fill?.role]);

  if (isLoading) return <div className="text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading the Inherited work orders...</div>;
  if (loadError) return <div className="text-sm text-gray-500" data-testid="text-batch-fill-error">{batchErrorText(loadError)}</div>;
  if (!fill || fill.role !== "master") return null;

  const addSpareLines = (wouuid: string, lines: FillSpareLine[]) => {
    change(wouuid, { consumedSpareParts: [...(edits[wouuid]?.consumedSpareParts ?? []), ...lines] });
    setAddFor(null);
  };
  const addRequired = (m: BatchFillMember) => {
    const have = new Set((edits[m.wouuid]?.consumedSpareParts ?? []).map(partKey));
    const lines: FillSpareLine[] = [];
    for (const r of m.requiredSpareParts) {
      const codeOfReq = String(r.partCode ?? r.partNo ?? r.code ?? "").trim();
      if (!codeOfReq || have.has(codeOfReq)) continue;
      const item = inventory.find((i) => i.spare.partCode === codeOfReq);
      const loc = item?.locations.find((l) => Number(l.qty) > 0) ?? item?.locations[0];
      lines.push({ partNo: codeOfReq, partCode: codeOfReq, description: String(r.partName ?? r.description ?? item?.spare.partName ?? ""),
        quantityConsumed: String(r.quantity ?? r.qty ?? "1"), location: loc?.locationName ?? "", locationId: loc?.locationId ?? null, comments: "" });
    }
    if (lines.length) change(m.wouuid, { consumedSpareParts: [...(edits[m.wouuid]?.consumedSpareParts ?? []), ...lines] });
  };

  return (
    <div className="space-y-3" data-testid="panel-batch-fill">
      <p className="text-sm text-gray-600">
        Start and completion date, performed by and work carried out are entered once above and apply to every work order of this batch.
        Enter here what belongs to each Inherited work order only. Persons, total time and manhours are recorded on the Master; they are 0 on the Inherited work orders.
      </p>
      {!fill.canFill && fill.cannotFillReason && <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2" data-testid="text-batch-fill-locked">{fill.cannotFillReason}</div>}
      {members.map((m) => {
        const e = edits[m.wouuid] ?? m.fill;
        const isOpen = !!open[m.wouuid];
        const leader = m.meterId ? meterLeader.get(m.meterId) : undefined;
        const followsOther = !!leader && leader.wouuid !== m.wouuid;
        const showRh = m.readingApplies || m.completionRhShown;
        const canEdit = canEditBatch && m.editable !== false;
        const memberErrors = submitErrors.filter((x) => x.workOrderId === m.id);
        return (
          <div key={m.wouuid} className="border rounded-md" data-testid={`batch-fill-member-${m.workOrderNo}`}>
            <button type="button" className="w-full flex items-center gap-2 px-3 py-2 text-left bg-gray-50 hover:bg-gray-100 rounded-t-md" onClick={() => setOpen((p) => ({ ...p, [m.wouuid]: !isOpen }))} data-testid={`button-batch-fill-toggle-${m.workOrderNo}`}>
              {isOpen ? <ChevronDown className="h-4 w-4 text-gray-500" /> : <ChevronRight className="h-4 w-4 text-gray-500" />}
              <BatchRoleBadge role="inherited" />
              <span className="font-medium text-gray-900 text-sm">{m.workOrderNo}</span>
              <span className="text-sm text-gray-600 truncate">{[m.component, m.jobTitle].filter(Boolean).join(" — ")}</span>
              {memberErrors.length > 0 && <span className="text-xs font-medium text-red-700 whitespace-nowrap" data-testid={`text-batch-fill-has-error-${m.workOrderNo}`}>Needs correction</span>}
              {m.editable === false && <span className="text-xs text-gray-500 whitespace-nowrap">{m.status}</span>}
              <span className="ml-auto text-xs text-gray-500 whitespace-nowrap">
                {e.jobExperienceNotes ? "Notes · " : ""}{showRh ? "Running hours · " : ""}{e.consumedSpareParts.length} spare line{e.consumedSpareParts.length === 1 ? "" : "s"}
              </span>
            </button>
            {isOpen && (
              <div className="p-3 space-y-4">
                {memberErrors.length > 0 && (
                  <ul className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 list-disc pl-6" data-testid={`list-batch-submit-errors-${m.workOrderNo}`}>
                    {memberErrors.map((x, i) => <li key={i}>{x.message}</li>)}
                  </ul>
                )}
                <div>
                  <label className="text-sm font-medium text-gray-700">Job experience / notes</label>
                  <Textarea value={e.jobExperienceNotes} disabled={!canEdit} maxLength={2000} rows={2} className="mt-1"
                    onChange={(ev) => change(m.wouuid, { jobExperienceNotes: ev.target.value })} data-testid={`textarea-batch-notes-${m.workOrderNo}`} />
                  <div className="text-xs text-gray-400 text-right">{e.jobExperienceNotes.length} / 2000</div>
                </div>
                <MemberUploads member={m} vesselId={vesselId} disabled={!canEdit} />
                {showRh && (
                  <div data-testid={`batch-rh-${m.workOrderNo}`}>
                    <div className="text-sm font-medium text-gray-700 mb-1">Running hours</div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      {m.readingApplies && (m.sameMeterAsMaster ? (
                        <div className="md:col-span-2 text-sm text-gray-600 bg-gray-50 border rounded px-3 py-2" data-testid={`text-batch-rh-master-meter-${m.workOrderNo}`}>
                          Same meter as the Master work order ({m.meterName}). The Master's Current Reading in section B3 is used; the counter is updated once.
                        </div>
                      ) : followsOther ? (
                        <div className="md:col-span-2 text-sm text-gray-600 bg-gray-50 border rounded px-3 py-2" data-testid={`text-batch-rh-follows-${m.workOrderNo}`}>
                          Same meter as {leader?.workOrderNo} ({m.meterName}). The reading entered there is used
                          {edits[leader!.wouuid]?.currentReading ? `: ${edits[leader!.wouuid].currentReading}` : ""}; the counter is updated once.
                        </div>
                      ) : (
                        <>
                          <div>
                            <label className="text-xs text-gray-600">Current reading{m.maintenanceBasis === "Running Hours" ? " *" : ""}</label>
                            <Input value={e.currentReading} disabled={!canEdit} inputMode="decimal" onChange={(ev) => change(m.wouuid, { currentReading: ev.target.value })} data-testid={`input-batch-reading-${m.workOrderNo}`} />
                            <div className="text-xs text-gray-400">Meter: {m.meterName ?? "—"} · now {m.meterCurrent ?? "—"}</div>
                          </div>
                          <div>
                            <label className="text-xs text-gray-600">Reading date</label>
                            <Input type="date" value={e.currentReadingDate ? e.currentReadingDate.slice(0, 10) : ""} disabled={!canEdit} max={new Date().toISOString().slice(0, 10)}
                              onChange={(ev) => change(m.wouuid, { currentReadingDate: ev.target.value })} data-testid={`input-batch-reading-date-${m.workOrderNo}`} />
                          </div>
                        </>
                      ))}
                      {m.completionRhShown && (
                        <div>
                          <label className="text-xs text-gray-600">WO Completion RH{m.completionRhRequired ? " *" : ""}</label>
                          <Input value={e.woCompletionRh} disabled={!canEdit} inputMode="decimal" onChange={(ev) => change(m.wouuid, { woCompletionRh: ev.target.value })} data-testid={`input-batch-completion-rh-${m.workOrderNo}`} />
                          <div className="text-xs text-gray-400">Last completed at {m.lastDoneRh ?? "—"} RH</div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
                <div data-testid={`batch-spares-${m.workOrderNo}`}>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm font-medium text-gray-700">Spares consumed</span>
                    {canEdit && (
                      <>
                        <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => setAddFor(m.wouuid)} data-testid={`button-batch-add-spare-${m.workOrderNo}`}>
                          <Plus className="h-3.5 w-3.5 mr-1" />Add Spare Part
                        </Button>
                        {m.requiredSpareParts.length > 0 && (
                          <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => addRequired(m)} data-testid={`button-batch-add-required-${m.workOrderNo}`}>Add the required spares ({m.requiredSpareParts.length})</Button>
                        )}
                      </>
                    )}
                  </div>
                  {addFor === m.wouuid && (
                    <BatchSpareDialog member={m} vesselId={vesselId} inventory={inventory} onAdd={(lines) => addSpareLines(m.wouuid, lines)} onClose={() => setAddFor(null)} />
                  )}
                  {e.consumedSpareParts.length === 0 ? (
                    <div className="text-sm text-gray-400">No spares entered for this work order.</div>
                  ) : (
                    <table className="w-full text-sm border rounded">
                      <thead className="bg-gray-50 text-xs text-gray-600">
                        <tr><th className="text-left px-2 py-1">Part</th><th className="text-left px-2 py-1">Location</th><th className="text-left px-2 py-1 w-20">In stock</th><th className="text-left px-2 py-1 w-24">Quantity</th><th className="text-left px-2 py-1">Comments</th><th className="w-8" /></tr>
                      </thead>
                      <tbody>
                        {e.consumedSpareParts.map((line, index) => {
                          const item = inventory.find((i) => i.spare.partCode === partKey(line));
                          const stock = stockAt(line); const total = batchTotals.get(lineKey(line));
                          const shared = !!total && total.users.size > 1;
                          return (
                            <tr key={`${partKey(line)}-${index}`} className="border-t align-top" data-testid={`row-batch-spare-${m.workOrderNo}-${index}`}>
                              <td className="px-2 py-1"><div className="font-medium">{partKey(line)}</div><div className="text-xs text-gray-500">{line.description}</div></td>
                              <td className="px-2 py-1">
                                <select className="border rounded px-1 py-1 text-sm w-full bg-white" value={line.location ?? ""} disabled={!canEdit}
                                  onChange={(ev) => { const loc = item?.locations.find((l) => l.locationName === ev.target.value); changeLine(m.wouuid, index, { location: ev.target.value, locationId: loc?.locationId ?? null }); }}
                                  data-testid={`select-batch-spare-location-${m.workOrderNo}-${index}`}>
                                  <option value="">Select a location</option>
                                  {(item?.locations ?? []).map((l) => <option key={l.locationId} value={l.locationName}>{l.locationName} ({l.qty})</option>)}
                                  {line.location && !(item?.locations ?? []).some((l) => l.locationName === line.location) && <option value={line.location}>{line.location}</option>}
                                </select>
                              </td>
                              <td className="px-2 py-1 text-gray-700">{stock ?? "—"}</td>
                              <td className="px-2 py-1">
                                <Input value={String(line.quantityConsumed ?? "")} disabled={!canEdit} inputMode="numeric" className="h-8"
                                  onChange={(ev) => changeLine(m.wouuid, index, { quantityConsumed: ev.target.value })} data-testid={`input-batch-spare-qty-${m.workOrderNo}-${index}`} />
                                {shared && <div className="text-xs text-amber-700" data-testid={`text-batch-spare-duplicate-${m.workOrderNo}-${index}`}>Also used by {Array.from(total!.users).filter((u) => u !== (m.workOrderNo ?? m.id)).join(", ")}: {total!.qty} in this batch{stock !== null ? ` of ${stock} in stock` : ""}.</div>}
                              </td>
                              <td className="px-2 py-1"><Input value={line.comments ?? ""} disabled={!canEdit} className="h-8" onChange={(ev) => changeLine(m.wouuid, index, { comments: ev.target.value })} /></td>
                              <td className="px-1 py-1">{canEdit && <button type="button" className="text-red-600 hover:text-red-800 mt-1.5" title="Remove this line"
                                onClick={() => change(m.wouuid, { consumedSpareParts: e.consumedSpareParts.filter((_, i) => i !== index) })} data-testid={`button-batch-spare-remove-${m.workOrderNo}-${index}`}><Trash2 className="h-4 w-4" /></button>}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
      {problems.length > 0 && (
        <ul className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 list-disc pl-6" data-testid="list-batch-fill-problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
      )}
      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2" data-testid="text-batch-fill-save-error">{error}</div>}
      {masterErrors.length > 0 && (
        <ul className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 list-disc pl-6" data-testid="list-batch-submit-errors-master">
          {masterErrors.map((x, i) => <li key={i}>Master work order: {x.message}</li>)}
        </ul>
      )}
      {canEditBatch && (
        <div className="flex items-center gap-3">
          <span className="text-sm text-gray-500 mr-auto" data-testid="text-batch-fill-state">
            {dirty ? "There are unsaved details." : savedAt ? `Saved at ${savedAt}.` : "All details are saved."} Stock is reduced when the batch is submitted.
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => save()} disabled={!dirty || saving || problems.length > 0} data-testid="button-batch-fill-save">
            {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}Save details of Inherited work orders
          </Button>
        </div>
      )}
    </div>
  );
}
