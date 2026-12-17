import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Eye,
  FileText,
  Link2,
  Lock,
  Plus,
  ShieldAlert,
  Trash2,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DocumentPreviewModal } from "@/components/DocumentPreviewModal";
import { useDeactivationPermitSettings } from "@/hooks/useDeactivationPermitSettings";
import {
  formatPermitUtcDate,
  type ChecklistAnswerValue,
  type PermitChecklistAnswer,
  type PermitContents,
  type PermitRequirement,
  type PermitSubmissionSnapshot,
} from "@shared/deactivationPermit";

interface PermitContextResponse {
  enabled: boolean;
  threshold: { enabled: boolean; hours: number | null };
  requirement: PermitRequirement;
  editableHere: boolean;
  isMaster: boolean;
  isShip: boolean;
  isInBatch: boolean;
  workOrderSubmitted: boolean;
  vesselName: string;
  equipment: {
    componentId: string;
    componentCode: string;
    componentName: string;
    critical: boolean;
  };
  maintenanceCase: string;
  permit: {
    dpuuid: string;
    permitNo: string;
    voluntary: boolean;
    contents: PermitContents;
    windowFrom: string | null;
    windowTo: string | null;
    lastSubmissionNo: number;
    createdAt: string;
    status: string;
  } | null;
  linkedWorkOrders: Array<{
    workOrderId: string;
    workOrderNo: string;
    jobTitle: string;
    isOrigin: boolean;
  }>;
  submissions: Array<{
    dpsuuid: string;
    submissionNo: number;
    kind: string;
    snapshot: PermitSubmissionSnapshot;
    submittedAt: string;
    submittedByName: string | null;
    submittedByPosition: string | null;
  }>;
  waiver: {
    dpwvuuid: string;
    reason: string;
    documents: Array<{ id: string; fileName: string; fileSize: number; sha256: string }>;
    requestedAt: string;
    requestedByName: string | null;
    requestedByPosition: string | null;
    status: string;
  } | null;
  documents: Array<{
    id: string;
    documentType: string;
    fileName: string;
    fileType?: string;
    fileSize: number;
  }>;
}

function toUtcDatetimeLocal(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function fromUtcDatetimeLocal(val: string): string | null {
  if (!val.trim()) return null;
  const iso = val.endsWith("Z") ? val : `${val}:00.000Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function DeactivationPermitSection({ workOrderId }: { workOrderId?: string | null }) {
  const queryClient = useQueryClient();
  const { data: settings } = useDeactivationPermitSettings();

  const ctxKey = ["/technical/api/deactivation-permits/work-order", workOrderId];
  const { data: ctx, isLoading } = useQuery<PermitContextResponse>({
    queryKey: ctxKey,
    enabled: Boolean(settings?.enabled && workOrderId),
    queryFn: async () => {
      const res = await fetch(`/technical/api/deactivation-permits/work-order/${encodeURIComponent(workOrderId!)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    retry: false,
  });

  const [contents, setContents] = useState<PermitContents>({});
  const [windowFromLocal, setWindowFromLocal] = useState("");
  const [windowToLocal, setWindowToLocal] = useState("");
  const [banner, setBanner] = useState<{ kind: "info" | "warn" | "error"; text: string } | null>(null);
  const [submitWarnings, setSubmitWarnings] = useState<string[]>([]);
  const [showWaiverForm, setShowWaiverForm] = useState(false);
  const [waiverReason, setWaiverReason] = useState("");
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [selectedLinkWoId, setSelectedLinkWoId] = useState("");
  const [viewingSubmission, setViewingSubmission] = useState<PermitContextResponse["submissions"][number] | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{
    id: string;
    fileName: string;
    fileType: string;
    fileSize?: number;
  } | null>(null);
  const [uploadedWaiverDocIds, setUploadedWaiverDocIds] = useState<string[]>([]);
  const raFileInputRef = useRef<HTMLInputElement>(null);
  const waiverFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (ctx?.permit) {
      setContents(ctx.permit.contents ?? {});
      setWindowFromLocal(toUtcDatetimeLocal(ctx.permit.windowFrom));
      setWindowToLocal(toUtcDatetimeLocal(ctx.permit.windowTo));
    }
  }, [ctx?.permit?.dpuuid, ctx?.permit?.lastSubmissionNo]);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ctxKey });
  };

  const { data: linkableWos = [] } = useQuery<Array<{ wouuid: string; workOrderNo: string; jobTitle: string; component: string }>>({
    queryKey: ["/technical/api/deactivation-permits/linkable", ctx?.permit?.dpuuid],
    enabled: Boolean(linkDialogOpen && ctx?.permit?.dpuuid),
    queryFn: async () => {
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(ctx!.permit!.dpuuid)}/linkable-work-orders`);
      if (!res.ok) return [];
      return res.json();
    },
  });

  const raiseMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/technical/api/deactivation-permits/work-order/${encodeURIComponent(workOrderId!)}/raise`, {
        method: "POST",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setBanner({ kind: "info", text: "Deactivation permit draft created." });
      setShowWaiverForm(false);
      invalidate();
    },
    onError: (e: Error) => setBanner({ kind: "error", text: e.message }),
  });

  const saveDraftMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(ctx!.permit!.dpuuid)}/draft`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents,
          windowFrom: fromUtcDatetimeLocal(windowFromLocal),
          windowTo: fromUtcDatetimeLocal(windowToLocal),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setBanner({ kind: "info", text: "Permit draft saved." });
      invalidate();
    },
    onError: (e: Error) => setBanner({ kind: "error", text: e.message }),
  });

  const submitMutation = useMutation({
    mutationFn: async () => {
      // Save latest local edits into draft first, then submit atomically
      const saveRes = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(ctx!.permit!.dpuuid)}/draft`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents,
          windowFrom: fromUtcDatetimeLocal(windowFromLocal),
          windowTo: fromUtcDatetimeLocal(windowToLocal),
        }),
      });
      if (!saveRes.ok) {
        const b = await saveRes.json().catch(() => ({}));
        throw new Error(b?.error || b?.message || `Save failed (HTTP ${saveRes.status})`);
      }

      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(ctx!.permit!.dpuuid)}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedSubmissionNo: ctx!.permit!.lastSubmissionNo }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Submit failed (HTTP ${res.status})`);
      return body as { warnings?: string[] };
    },
    onSuccess: (res) => {
      const warns = res.warnings ?? [];
      setSubmitWarnings(warns);
      setBanner({
        kind: warns.length > 0 ? "warn" : "info",
        text: warns.length > 0
          ? `Permit submitted to office with ${warns.length} checklist "No" warning(s).`
          : "Permit submitted to office.",
      });
      invalidate();
    },
    onError: (e: Error) => setBanner({ kind: "error", text: e.message }),
  });

  const deleteDraftMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(ctx!.permit!.dpuuid)}`, {
        method: "DELETE",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Delete failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setBanner({ kind: "info", text: "Permit draft deleted." });
      invalidate();
    },
    onError: (e: Error) => setBanner({ kind: "error", text: e.message }),
  });

  const uploadRaMutation = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("documentType", "permitRiskAssessment");
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(ctx!.permit!.dpuuid)}/documents`, {
        method: "POST",
        body: fd,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Upload failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setBanner({ kind: "info", text: "Risk assessment file uploaded." });
      invalidate();
    },
    onError: (e: Error) => setBanner({ kind: "error", text: e.message }),
  });

  const deleteDocMutation = useMutation({
    mutationFn: async (docId: string) => {
      const url = ctx?.permit
        ? `/technical/api/deactivation-permits/${encodeURIComponent(ctx.permit.dpuuid)}/documents/${encodeURIComponent(docId)}`
        : `/technical/api/work-order-documents/${encodeURIComponent(docId)}`;
      const res = await fetch(url, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Delete failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => invalidate(),
    onError: (e: Error) => setBanner({ kind: "error", text: e.message }),
  });

  const linkWoMutation = useMutation({
    mutationFn: async (targetWoId: string) => {
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(ctx!.permit!.dpuuid)}/work-orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workOrderId: targetWoId }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Link failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setLinkDialogOpen(false);
      setSelectedLinkWoId("");
      invalidate();
    },
    onError: (e: Error) => setBanner({ kind: "error", text: e.message }),
  });

  const unlinkWoMutation = useMutation({
    mutationFn: async (targetWoId: string) => {
      const res = await fetch(
        `/technical/api/deactivation-permits/${encodeURIComponent(ctx!.permit!.dpuuid)}/work-orders/${encodeURIComponent(targetWoId)}`,
        { method: "DELETE" },
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Unlink failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => invalidate(),
    onError: (e: Error) => setBanner({ kind: "error", text: e.message }),
  });

  const uploadWaiverDocMutation = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/technical/api/deactivation-permits/work-order/${encodeURIComponent(workOrderId!)}/waiver-documents`, {
        method: "POST",
        body: fd,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Upload failed (HTTP ${res.status})`);
      return body as { id: string };
    },
    onSuccess: (doc) => {
      if (doc?.id) setUploadedWaiverDocIds((prev) => Array.from(new Set([...prev, doc.id])));
      invalidate();
    },
    onError: (e: Error) => setBanner({ kind: "error", text: e.message }),
  });

  const requestWaiverMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/technical/api/deactivation-permits/work-order/${encodeURIComponent(workOrderId!)}/waiver`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: waiverReason, documentIds: uploadedWaiverDocIds }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Waiver failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setShowWaiverForm(false);
      setWaiverReason("");
      setUploadedWaiverDocIds([]);
      setBanner({ kind: "info", text: "Permit waiver request sent to office." });
      invalidate();
    },
    onError: (e: Error) => setBanner({ kind: "error", text: e.message }),
  });

  // Shown ONLY when the switch is on and the component is critical
  if (!settings?.enabled || !workOrderId || isLoading || !ctx || !ctx.equipment.critical) {
    return null;
  }

  const permit = ctx.permit;
  const waiver = ctx.waiver;
  const isSubmitted = Boolean(permit && permit.lastSubmissionNo > 0);
  const formReadOnly = !ctx.editableHere || isSubmitted;
  const raDocs = ctx.documents.filter((d) => d.documentType === "permitRiskAssessment");
  const waiverDocs = ctx.documents.filter((d) => d.documentType === "permitWaiverDocument");

  const setChecklistAnswer = (itemUuid: string, answer: ChecklistAnswerValue) => {
    const list: PermitChecklistAnswer[] = Array.isArray(contents.checklist) ? contents.checklist : [];
    setContents({
      ...contents,
      checklist: list.map((c) => (c.itemUuid === itemUuid ? { ...c, answer } : c)),
    });
  };

  return (
    <div
      id="part-p"
      data-testid="part-p-deactivation-permit"
      className="bg-white border border-gray-200 shadow-sm rounded-lg p-6 space-y-6"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-gray-200 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-[#1e3a5f]">
            Part P - Critical Equipment Deactivation Permit
          </h2>
          <p className="text-xs text-gray-500 mt-0.5">
            {ctx.requirement === "required"
              ? "Required for this critical equipment work order."
              : ctx.requirement === "ask_crew"
                ? "Answer the out-of-service question in Part A, or raise a permit directly."
                : "Not required for this job based on current settings."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {permit && (
            <>
              <span className="text-xs font-mono font-semibold text-gray-700 bg-gray-100 px-2.5 py-1 rounded" data-testid="permit-number-badge">
                {permit.permitNo}
              </span>
              {permit.lastSubmissionNo > 0 && (
                <span className="text-xs text-gray-600 bg-gray-100 px-2 py-1 rounded">
                  Version {permit.lastSubmissionNo}
                </span>
              )}
              <span
                className={`text-xs font-medium px-2.5 py-1 rounded ${
                  permit.status === "Draft"
                    ? "bg-blue-50 text-blue-700 border border-blue-200"
                    : "bg-amber-50 text-amber-800 border border-amber-200"
                }`}
                data-testid="permit-status-badge"
              >
                {permit.status}
              </span>
            </>
          )}
          {waiver && (
            <span className="text-xs font-medium px-2.5 py-1 rounded bg-amber-50 text-amber-800 border border-amber-200" data-testid="waiver-status-badge">
              Waiver — {waiver.status}
            </span>
          )}
        </div>
      </div>

      {!ctx.editableHere && (
        <div className="flex items-center gap-2 rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span>This permit is filled on the vessel. It is shown read-only here.</span>
        </div>
      )}

      {banner && (
        <div
          className={`rounded-md px-3 py-2 text-xs border ${
            banner.kind === "error"
              ? "bg-red-50 border-red-200 text-red-800"
              : banner.kind === "warn"
                ? "bg-amber-50 border-amber-200 text-amber-900"
                : "bg-green-50 border-green-200 text-green-800"
          }`}
          data-testid="part-p-banner"
        >
          {banner.text}
        </div>
      )}

      {submitWarnings.length > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>Submitted with checklist warnings:</span>
          </div>
          <ul className="list-disc pl-5 space-y-0.5">
            {submitWarnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Case 1: Waiver already exists */}
      {waiver && !permit && (
        <div className="space-y-3 rounded-md border border-amber-200 bg-amber-50/40 p-4" data-testid="waiver-summary-card">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#1e3a5f]">Permit Waiver Requested</h3>
            <span className="text-xs text-gray-500">
              Requested {formatPermitUtcDate(waiver.requestedAt)} by {waiver.requestedByName || "Master"}
            </span>
          </div>
          <p className="text-sm text-gray-800 whitespace-pre-wrap">{waiver.reason}</p>
          {waiver.documents.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs font-medium text-gray-600">Supporting documents:</p>
              <ul className="text-xs text-blue-700 space-y-1">
                {waiver.documents.map((doc) => (
                  <li key={doc.id} className="flex items-center gap-2">
                    <FileText className="h-3.5 w-3.5" />
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewDoc({
                          id: doc.id,
                          fileName: doc.fileName,
                          fileType: "application/pdf",
                          fileSize: doc.fileSize,
                        })
                      }
                      className="underline text-left hover:text-blue-900"
                    >
                      {doc.fileName}
                    </button>
                    <span className="text-gray-400">({Math.max(1, Math.round(doc.fileSize / 1024))} KB)</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Case 2: No permit and no waiver yet */}
      {!permit && !waiver && (
        <div className="space-y-4">
          {ctx.requirement === "required" ? (
            <div className="rounded-md border border-amber-200 bg-amber-50/50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm text-amber-900">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  <span>A Critical Equipment Deactivation Permit is required for this work order.</span>
                </div>
                {ctx.editableHere && !ctx.workOrderSubmitted && !ctx.isInBatch && (
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      onClick={() => raiseMutation.mutate()}
                      disabled={raiseMutation.isPending}
                      data-testid="button-raise-deactivation-permit"
                    >
                      Raise deactivation permit
                    </Button>
                    {ctx.isMaster && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setShowWaiverForm((v) => !v)}
                        data-testid="button-request-permit-waiver"
                      >
                        Request permit waiver
                      </Button>
                    )}
                  </div>
                )}
              </div>

              {showWaiverForm && ctx.isMaster && (
                <div className="border-t border-amber-200 pt-3 space-y-3" data-testid="waiver-request-form">
                  <div className="space-y-1">
                    <Label className="text-xs font-semibold text-gray-700">Reason for waiver *</Label>
                    <Textarea
                      value={waiverReason}
                      onChange={(e) => setWaiverReason(e.target.value)}
                      placeholder="Explain why a deactivation permit is not needed for this work..."
                      className="text-sm bg-white"
                      data-testid="textarea-waiver-reason"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs font-semibold text-gray-700">Supporting documents (optional)</Label>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        ref={waiverFileInputRef}
                        type="file"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) uploadWaiverDocMutation.mutate(f);
                          e.target.value = "";
                        }}
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => waiverFileInputRef.current?.click()}
                        disabled={uploadWaiverDocMutation.isPending}
                      >
                        <Upload className="h-3.5 w-3.5 mr-1.5" />
                        Upload file
                      </Button>
                      {waiverDocs.map((d) => (
                        <span key={d.id} className="inline-flex items-center gap-1 text-xs bg-white border rounded px-2 py-1">
                          <FileText className="h-3 w-3 text-blue-600" />
                          {d.fileName}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="outline" onClick={() => setShowWaiverForm(false)}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => requestWaiverMutation.mutate()}
                      disabled={!waiverReason.trim() || requestWaiverMutation.isPending}
                      data-testid="button-submit-waiver"
                    >
                      {requestWaiverMutation.isPending ? "Sending..." : "Send waiver request"}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-md border border-dashed border-gray-300 bg-gray-50/50 p-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-gray-700">
                A deactivation permit is not required for this job. Raise one if you expect the equipment to be out of service longer.
              </p>
              {ctx.editableHere && !ctx.workOrderSubmitted && !ctx.isInBatch && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => raiseMutation.mutate()}
                  disabled={raiseMutation.isPending}
                  data-testid="button-raise-deactivation-permit"
                >
                  Raise deactivation permit
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Case 3: Active Permit Form (P1 to P4 + Linked WOs + Actions + Submissions) */}
      {permit && (
        <div className="space-y-6">
          {/* P1. Permit Details */}
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-[#1e3a5f] border-b border-gray-100 pb-1.5">
              P1. Permit Details
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-1">
                <Label className="text-xs text-gray-500">Vessel</Label>
                <Input value={ctx.vesselName} readOnly disabled className="text-sm bg-gray-50" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-500">Place</Label>
                <Input
                  value={contents.place ?? ""}
                  disabled={formReadOnly}
                  onChange={(e) => setContents({ ...contents, place: e.target.value })}
                  placeholder="e.g. Fujairah Anchorage"
                  className="text-sm"
                  data-testid="input-permit-place"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-500">Date / Time raised (UTC)</Label>
                <Input value={formatPermitUtcDate(permit.createdAt)} readOnly disabled className="text-sm bg-gray-50" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-500">Equipment / System</Label>
                <Input
                  value={`${ctx.equipment.componentName} (${ctx.equipment.componentCode})`}
                  readOnly
                  disabled
                  className="text-sm bg-gray-50"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-500">Case</Label>
                <Input value={ctx.maintenanceCase} readOnly disabled className="text-sm bg-gray-50" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-500">Vessel Location *</Label>
                <div className="flex items-center gap-4 pt-1.5">
                  <label className="inline-flex items-center gap-1.5 text-sm">
                    <input
                      type="radio"
                      name={`vessel-loc-${permit.dpuuid}`}
                      checked={contents.vesselLocation === "at_sea"}
                      disabled={formReadOnly}
                      onChange={() => setContents({ ...contents, vesselLocation: "at_sea" })}
                    />
                    At Sea
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-sm">
                    <input
                      type="radio"
                      name={`vessel-loc-${permit.dpuuid}`}
                      checked={contents.vesselLocation === "in_port"}
                      disabled={formReadOnly}
                      onChange={() => setContents({ ...contents, vesselLocation: "in_port" })}
                    />
                    In Port / Anchorage
                  </label>
                </div>
              </div>
            </div>
          </div>

          {/* P2. Pre-commencement Checklist */}
          <div className="space-y-2">
            <div className="flex items-center justify-between border-b border-gray-100 pb-1.5">
              <h3 className="text-sm font-semibold text-[#1e3a5f]">P2. Pre-commencement Checklist</h3>
              <span className="text-xs text-gray-400">Items set by your company in Admin</span>
            </div>
            <div className="border rounded-md overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b text-xs text-gray-500">
                  <tr>
                    <th className="py-2 px-3 text-left w-10">#</th>
                    <th className="py-2 px-3 text-left">ITEM</th>
                    <th className="py-2 px-3 text-center w-16">YES</th>
                    <th className="py-2 px-3 text-center w-16">NO</th>
                    <th className="py-2 px-3 text-center w-16">NA</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {(contents.checklist ?? []).map((item, idx) => (
                    <tr key={item.itemUuid} className="hover:bg-gray-50/50">
                      <td className="py-2 px-3 text-gray-400 text-xs">{idx + 1}</td>
                      <td className="py-2 px-3 text-gray-800">{item.itemText}</td>
                      {(["yes", "no", "na"] as const).map((opt) => (
                        <td key={opt} className="py-2 px-3 text-center">
                          <input
                            type="radio"
                            name={`chk-${permit.dpuuid}-${item.itemUuid}`}
                            checked={item.answer === opt}
                            disabled={formReadOnly}
                            onChange={() => setChecklistAnswer(item.itemUuid, opt)}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* P3. Risk Assessment */}
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-[#1e3a5f] border-b border-gray-100 pb-1.5">
              P3. Risk Assessment *
            </h3>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" size="sm" variant="outline" disabled className="text-gray-400">
                Link from RA module
              </Button>
              <span className="text-xs text-gray-400">Available once the RA module is connected · or</span>
              <input
                ref={raFileInputRef}
                type="file"
                accept=".pdf,.doc,.docx,.xls,.xlsx"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) uploadRaMutation.mutate(f);
                  e.target.value = "";
                }}
              />
              {!formReadOnly && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => raFileInputRef.current?.click()}
                  disabled={uploadRaMutation.isPending}
                  data-testid="button-upload-permit-ra"
                >
                  <Upload className="h-3.5 w-3.5 mr-1.5" />
                  {uploadRaMutation.isPending ? "Uploading..." : "Upload file"}
                </Button>
              )}
              {raDocs.map((doc) => (
                <span
                  key={doc.id}
                  className="inline-flex items-center gap-1.5 text-xs bg-blue-50 text-blue-800 border border-blue-200 rounded px-2.5 py-1"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewDoc({
                        id: doc.id,
                        fileName: doc.fileName,
                        fileType: doc.fileType || "application/pdf",
                        fileSize: doc.fileSize,
                      })
                    }
                    className="underline hover:text-blue-950"
                  >
                    {doc.fileName}
                  </button>
                  {!formReadOnly && (
                    <button
                      type="button"
                      onClick={() => deleteDocMutation.mutate(doc.id)}
                      className="text-red-600 hover:text-red-800 ml-1"
                      title="Delete file"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          </div>

          {/* P4. Information for Office Approval */}
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-[#1e3a5f] border-b border-gray-100 pb-1.5">
              P4. Information for Office Approval
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label className="text-xs text-gray-600">Reason for shutdown *</Label>
                <Textarea
                  value={contents.reasonForShutdown ?? ""}
                  disabled={formReadOnly}
                  onChange={(e) => setContents({ ...contents, reasonForShutdown: e.target.value })}
                  className="text-sm min-h-[68px]"
                  data-testid="input-permit-reason"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-600">Worst case scenario *</Label>
                <Textarea
                  value={contents.worstCaseScenario ?? ""}
                  disabled={formReadOnly}
                  onChange={(e) => setContents({ ...contents, worstCaseScenario: e.target.value })}
                  className="text-sm min-h-[68px]"
                  data-testid="input-permit-worst-case"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-600">Alternative backup equipment / systems *</Label>
                <Textarea
                  value={contents.alternativeBackupEquipment ?? ""}
                  disabled={formReadOnly}
                  onChange={(e) => setContents({ ...contents, alternativeBackupEquipment: e.target.value })}
                  className="text-sm min-h-[68px]"
                  data-testid="input-permit-backup"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-600">Recovery and mitigating actions *</Label>
                <Textarea
                  value={contents.recoveryAndMitigatingActions ?? ""}
                  disabled={formReadOnly}
                  onChange={(e) => setContents({ ...contents, recoveryAndMitigatingActions: e.target.value })}
                  className="text-sm min-h-[68px]"
                  data-testid="input-permit-recovery"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-600">Change to operating procedure</Label>
                <Textarea
                  value={contents.changeToOperatingProcedure ?? ""}
                  disabled={formReadOnly}
                  onChange={(e) => setContents({ ...contents, changeToOperatingProcedure: e.target.value })}
                  className="text-sm min-h-[68px]"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-600">Additional safety / emergency procedures</Label>
                <Textarea
                  value={contents.additionalSafetyProcedures ?? ""}
                  disabled={formReadOnly}
                  onChange={(e) => setContents({ ...contents, additionalSafetyProcedures: e.target.value })}
                  className="text-sm min-h-[68px]"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-600">Required spares and tools on board? *</Label>
                <Textarea
                  value={contents.requiredSparesAndToolsOnBoard ?? ""}
                  disabled={formReadOnly}
                  onChange={(e) => setContents({ ...contents, requiredSparesAndToolsOnBoard: e.target.value })}
                  className="text-sm min-h-[68px]"
                  data-testid="input-permit-spares"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-600">Requested shutdown window (UTC) *</Label>
                {formReadOnly ? (
                  <div className="text-sm bg-gray-50 border rounded-md px-3 py-2 text-gray-800">
                    From {formatPermitUtcDate(permit.windowFrom)} &nbsp;·&nbsp; To {formatPermitUtcDate(permit.windowTo)}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <span className="text-[11px] text-gray-400">From (UTC)</span>
                      <Input
                        type="datetime-local"
                        value={windowFromLocal}
                        onChange={(e) => setWindowFromLocal(e.target.value)}
                        className="text-xs"
                        data-testid="input-permit-window-from"
                      />
                    </div>
                    <div>
                      <span className="text-[11px] text-gray-400">To (UTC)</span>
                      <Input
                        type="datetime-local"
                        value={windowToLocal}
                        onChange={(e) => setWindowToLocal(e.target.value)}
                        className="text-xs"
                        data-testid="input-permit-window-to"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Linked Work Orders */}
          <div className="space-y-2 border-t border-gray-100 pt-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#1e3a5f]">Linked Work Orders ({ctx.linkedWorkOrders.length})</h3>
              {!formReadOnly && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setLinkDialogOpen(true)}
                  data-testid="button-link-another-wo"
                >
                  <Link2 className="h-3.5 w-3.5 mr-1.5" />
                  Link another Work Order
                </Button>
              )}
            </div>
            <div className="divide-y border rounded-md">
              {ctx.linkedWorkOrders.map((lw) => (
                <div key={lw.workOrderId} className="flex items-center justify-between px-3 py-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-gray-700">{lw.workOrderNo}</span>
                    <span className="text-gray-600">{lw.jobTitle}</span>
                    {lw.isOrigin && (
                      <span className="bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded text-[11px]">Origin</span>
                    )}
                  </div>
                  {!formReadOnly && !lw.isOrigin && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 text-xs text-red-600 hover:text-red-700"
                      onClick={() => unlinkWoMutation.mutate(lw.workOrderId)}
                    >
                      Unlink
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Action Buttons */}
          {!formReadOnly && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 pt-4">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="text-red-600 border-red-200 hover:bg-red-50"
                onClick={() => deleteDraftMutation.mutate()}
                disabled={deleteDraftMutation.isPending}
                data-testid="button-delete-permit-draft"
              >
                <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                Delete draft
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => saveDraftMutation.mutate()}
                  disabled={saveDraftMutation.isPending || submitMutation.isPending}
                  data-testid="button-save-permit-draft"
                >
                  {saveDraftMutation.isPending ? "Saving..." : "Save permit draft"}
                </Button>
                {ctx.isMaster && (
                  <Button
                    type="button"
                    size="sm"
                    className="bg-[#22a06b] hover:bg-[#1b8759] text-white"
                    onClick={() => submitMutation.mutate()}
                    disabled={submitMutation.isPending || saveDraftMutation.isPending}
                    data-testid="button-submit-permit-to-office"
                  >
                    {submitMutation.isPending ? "Submitting..." : "Submit to office"}
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Submissions History (oldest first) */}
          {ctx.submissions.length > 0 && (
            <div className="space-y-2 border-t border-gray-200 pt-4" data-testid="permit-submissions-history">
              <h3 className="text-sm font-semibold text-[#1e3a5f]">Submission History</h3>
              <div className="border rounded-md overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-gray-50 border-b text-gray-500">
                    <tr>
                      <th className="py-2 px-3 text-left">VERSION</th>
                      <th className="py-2 px-3 text-left">SUBMITTED (UTC)</th>
                      <th className="py-2 px-3 text-left">SUBMITTED BY</th>
                      <th className="py-2 px-3 text-left">WARNINGS</th>
                      <th className="py-2 px-3 text-right">VIEW</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {ctx.submissions.map((sub) => (
                      <tr key={sub.dpsuuid}>
                        <td className="py-2 px-3 font-medium">Version {sub.submissionNo}</td>
                        <td className="py-2 px-3">{formatPermitUtcDate(sub.submittedAt)}</td>
                        <td className="py-2 px-3">
                          {sub.submittedByName || "—"}
                          {sub.submittedByPosition ? `, ${sub.submittedByPosition}` : ""}
                        </td>
                        <td className="py-2 px-3">
                          {(sub.snapshot?.noAnswerWarnings?.length ?? 0) > 0
                            ? `${sub.snapshot.noAnswerWarnings.length} "No" answer(s)`
                            : "None"}
                        </td>
                        <td className="py-2 px-3 text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-6 text-xs text-blue-600"
                            onClick={() => setViewingSubmission(sub)}
                          >
                            <Eye className="h-3.5 w-3.5 mr-1" />
                            View as sent
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Link another Work Order Dialog */}
      <Dialog open={linkDialogOpen} onOpenChange={setLinkDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Link another Work Order</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <Select value={selectedLinkWoId} onValueChange={setSelectedLinkWoId}>
              <SelectTrigger>
                <SelectValue placeholder="Choose an open work order on this vessel..." />
              </SelectTrigger>
              <SelectContent>
                {linkableWos.map((w) => (
                  <SelectItem key={w.wouuid} value={w.wouuid}>
                    {w.workOrderNo} — {w.jobTitle}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setLinkDialogOpen(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={!selectedLinkWoId || linkWoMutation.isPending}
                onClick={() => linkWoMutation.mutate(selectedLinkWoId)}
              >
                <Plus className="h-3.5 w-3.5 mr-1" />
                Link
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* View Submission As Sent Dialog */}
      <Dialog open={!!viewingSubmission} onOpenChange={(o) => !o && setViewingSubmission(null)}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {viewingSubmission?.snapshot?.permitNo} — Version {viewingSubmission?.submissionNo} (as sent)
            </DialogTitle>
          </DialogHeader>
          {viewingSubmission && (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-2 bg-gray-50 p-3 rounded border">
                <div><strong>Submitted:</strong> {formatPermitUtcDate(viewingSubmission.submittedAt)}</div>
                <div><strong>By:</strong> {viewingSubmission.submittedByName} ({viewingSubmission.submittedByPosition || "Master"})</div>
                <div><strong>Window From:</strong> {formatPermitUtcDate(viewingSubmission.snapshot.windowFrom)}</div>
                <div><strong>Window To:</strong> {formatPermitUtcDate(viewingSubmission.snapshot.windowTo)}</div>
                <div><strong>Place:</strong> {viewingSubmission.snapshot.contents.place || "—"}</div>
                <div><strong>Location:</strong> {viewingSubmission.snapshot.contents.vesselLocation === "at_sea" ? "At Sea" : "In Port / Anchorage"}</div>
              </div>

              <div className="space-y-1">
                <h4 className="font-semibold text-sm text-[#1e3a5f]">Checklist as sent</h4>
                <div className="border rounded divide-y">
                  {(viewingSubmission.snapshot.contents.checklist ?? []).map((c, idx) => (
                    <div key={c.itemUuid} className="flex justify-between px-2.5 py-1.5">
                      <span>{idx + 1}. {c.itemText}</span>
                      <span className={`font-semibold uppercase ${c.answer === "no" ? "text-red-700" : "text-gray-700"}`}>
                        {c.answer ?? "—"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <h4 className="font-semibold text-sm text-[#1e3a5f]">Information for Office Approval</h4>
                <div><strong>Reason for shutdown:</strong> {viewingSubmission.snapshot.contents.reasonForShutdown}</div>
                <div><strong>Worst case scenario:</strong> {viewingSubmission.snapshot.contents.worstCaseScenario}</div>
                <div><strong>Alternative backup:</strong> {viewingSubmission.snapshot.contents.alternativeBackupEquipment}</div>
                <div><strong>Recovery &amp; mitigation:</strong> {viewingSubmission.snapshot.contents.recoveryAndMitigatingActions}</div>
                <div><strong>Spares &amp; tools:</strong> {viewingSubmission.snapshot.contents.requiredSparesAndToolsOnBoard}</div>
              </div>

              <div className="space-y-1">
                <h4 className="font-semibold text-sm text-[#1e3a5f]">Documents (SHA-256)</h4>
                {(viewingSubmission.snapshot.documents ?? []).map((d) => (
                  <div key={d.id} className="flex justify-between gap-2 bg-gray-50 px-2.5 py-1.5 rounded border">
                    <span>{d.fileName} ({Math.max(1, Math.round(d.fileSize / 1024))} KB)</span>
                    <span className="font-mono text-[10px] text-gray-500">{d.sha256.slice(0, 16)}…</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      {/* Document Preview Modal (JSON dataUrl via /technical/api/work-order-documents/:id/download) */}
      <DocumentPreviewModal
        open={!!previewDoc}
        onOpenChange={(open) => {
          if (!open) setPreviewDoc(null);
        }}
        documentId={previewDoc?.id ?? null}
        fileName={previewDoc?.fileName ?? ""}
        fileType={previewDoc?.fileType ?? "application/pdf"}
        fileSize={previewDoc?.fileSize}
        fetchUrl={previewDoc ? `/technical/api/work-order-documents/${encodeURIComponent(previewDoc.id)}/download` : undefined}
      />
    </div>
  );
}
