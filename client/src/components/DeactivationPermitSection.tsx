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
import { DeactivationPermitLifecyclePanels, type ExtensionItem } from "./DeactivationPermitLifecyclePanels";

interface PermitDetailItem {
  permit: NonNullable<PermitContextResponse["permit"]> & {
    isFinished?: boolean;
    closedUnusedByName?: string | null;
  };
  linkedWorkOrders: PermitContextResponse["linkedWorkOrders"];
  submissions: PermitContextResponse["submissions"];
  officeActions: NonNullable<PermitContextResponse["officeActions"]>;
  extensions: ExtensionItem[];
  extensionDraftDocs: Array<{ id: string; fileName: string; fileSize: number }>;
  pendingApproval: PermitContextResponse["pendingApproval"];
  documents: PermitContextResponse["documents"];
}

interface PermitContextResponse {
  enabled: boolean;
  threshold: { enabled: boolean; hours: number | null };
  requirement: PermitRequirement;
  permitGate?: { allowed: boolean; reason: string | null; code: string };
  editableHere: boolean;
  isMaster: boolean;
  isChiefEngineer?: boolean;
  isShip: boolean;
  isInBatch: boolean;
  workOrderSubmitted: boolean;
  wasSentBack?: boolean;
  hasPriorReactivatedPermit?: boolean;
  permits?: PermitDetailItem[];
  extensions?: ExtensionItem[];
  extensionDraftDocs?: Array<{ id: string; fileName: string; fileSize: number }>;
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
    statusCode?: string;
    status: string;
    isClosed?: boolean;
    canEditContents?: boolean;
    hasLateCancellation?: boolean;
    approvedEndTime?: string | null;
    shutdownAt?: string | null;
    shutdownByName?: string | null;
    shutdownByPosition?: string | null;
    reactivatedAt?: string | null;
    reactivatedMasterName?: string | null;
    reactivatedCeName?: string | null;
    closedUnusedAt?: string | null;
  } | null;
  linkedWorkOrders: Array<{
    dpwuuid?: string;
    workOrderId: string;
    workOrderNo: string;
    jobTitle: string;
    isOrigin: boolean;
    linkStatus?: "approved" | "waiting" | "refused";
    linkSubmissionUuid?: string | null;
    canDecideLink?: boolean;
    linkRemarks?: string | null;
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
  officeActions?: Array<{
    dpauuid: string;
    submissionUuid?: string | null;
    waiverUuid?: string | null;
    action: string;
    remarks?: string | null;
    actedAt: string;
    actorName?: string | null;
    actorPosition?: string | null;
  }>;
  pendingApproval?: {
    subjectRef: string;
    canDecide: boolean;
    steps: Array<{
      label: string;
      roleLabel: string;
      status: string;
      decidedAt?: string | null;
      remarks?: string | null;
    }>;
  } | null;
  approverPreview?: {
    hasApprovers: boolean;
    label: string;
  };
  waiver: {
    dpwvuuid: string;
    reason: string;
    documents: Array<{ id: string; fileName: string; fileSize: number; sha256: string }>;
    requestedAt: string;
    requestedByName: string | null;
    requestedByPosition: string | null;
    statusCode?: string;
    status: string;
    decisionRemarks?: string | null;
    decidedByName?: string | null;
    decidedAt?: string | null;
    canDecide?: boolean;
  } | null;
  waiverHistory?: Array<{
    dpwvuuid: string;
    reason: string;
    statusCode: string;
    status: string;
    decisionRemarks?: string | null;
    decidedByName?: string | null;
    decidedAt?: string | null;
    requestedAt: string;
  }>;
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
  const [linkTargetPermitUuid, setLinkTargetPermitUuid] = useState<string | null>(null);
  const [selectedLinkWoId, setSelectedLinkWoId] = useState("");
  const [viewingSubmission, setViewingSubmission] = useState<PermitContextResponse["submissions"][number] | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{
    id: string;
    fileName: string;
    fileType: string;
    fileSize?: number;
  } | null>(null);
  const [uploadedWaiverDocIds, setUploadedWaiverDocIds] = useState<string[]>([]);
  const [decisionRemarks, setDecisionRemarks] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [showCancelForm, setShowCancelForm] = useState(false);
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

  const activeLinkPermitUuid = linkTargetPermitUuid ?? ctx?.permit?.dpuuid ?? null;
  const { data: linkableWos = [] } = useQuery<Array<{ wouuid: string; workOrderNo: string; jobTitle: string; component: string }>>({
    queryKey: ["/technical/api/deactivation-permits/linkable", activeLinkPermitUuid],
    enabled: Boolean(linkDialogOpen && activeLinkPermitUuid),
    queryFn: async () => {
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(activeLinkPermitUuid!)}/linkable-work-orders`);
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
      const targetPermitId = activeLinkPermitUuid;
      if (!targetPermitId) throw new Error("No permit selected for linking.");
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(targetPermitId)}/work-orders`, {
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
      setLinkTargetPermitUuid(null);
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

  const decideMutation = useMutation({
    mutationFn: async (params: { kind: "submission" | "waiver"; id: string; decision: "approve" | "reject"; remarks: string }) => {
      const path = params.kind === "waiver"
        ? `/technical/api/deactivation-permits/waivers/${encodeURIComponent(params.id)}/decide`
        : `/technical/api/deactivation-permits/submissions/${encodeURIComponent(params.id)}/decide`;
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: params.decision, remarks: params.remarks }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Decision failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setDecisionRemarks("");
      setBanner({ kind: "info", text: "Decision recorded." });
      invalidate();
    },
    onError: (e: Error) => setBanner({ kind: "error", text: e.message }),
  });

  const withdrawMutation = useMutation({
    mutationFn: async (params: { subjectType: "deactivation-permit" | "deactivation-extension" | "deactivation-waiver"; subjectRef: string }) => {
      const res = await fetch("/technical/api/deactivation-permits/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Withdrawal failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setBanner({ kind: "info", text: "Withdrawal request sent." });
      invalidate();
    },
    onError: (e: Error) => setBanner({ kind: "error", text: e.message }),
  });

  const cancelApprovalMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(ctx!.permit!.dpuuid)}/cancel-approval`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: cancelReason }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Cancel failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setCancelReason("");
      setShowCancelForm(false);
      setBanner({ kind: "warn", text: "Permit approval cancelled." });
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
  const allPermits = ctx.permits ?? [];
  const finishedPermits = allPermits.filter((item) => Boolean(item.permit.reactivatedAt || item.permit.closedUnusedAt));
  const releasedByFinishedPermit = Boolean(
    !permit &&
      finishedPermits.some((item) => item.permit.statusCode === "reactivated") &&
      ctx.permitGate?.allowed,
  );
  const canEditPermit = Boolean(permit && (permit.canEditContents ?? permit.lastSubmissionNo === 0));
  const formReadOnly = !ctx.editableHere || !canEditPermit;
  const noApproverOnShore = !ctx.isShip && ctx.approverPreview && !ctx.approverPreview.hasApprovers;
  const permitSubs = ctx.submissions.filter((s) => s.kind === "permit");
  const latestPermitSub = permitSubs[permitSubs.length - 1] ?? null;
  const isWaitingPermit = Boolean(
    permit && (permit.statusCode === "awaiting_sync" || permit.statusCode === "awaiting_office" || permit.statusCode === "no_approver"),
  );
  const canLaterLink = Boolean(
    permit &&
      ctx.editableHere &&
      ctx.isMaster &&
      (permit.statusCode === "approved" || permit.statusCode === "deactivated" || permit.statusCode === "window_ended" || permit.statusCode === "reactivated"),
  );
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
          <p className="text-xs text-gray-500 mt-0.5" data-testid="part-p-header-subtitle">
            {releasedByFinishedPermit
              ? "Permit completed"
              : ctx.requirement === "required"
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

      {/* Finished permits (oldest first, read-only cards with full P1–P8, versions, extensions, files, decisions, and linking after reactivation — Point 1) */}
      {finishedPermits.length > 0 && (
        <div className="space-y-4" data-testid="finished-permits-list">
          {finishedPermits.map((fp) => {
            const p = fp.permit;
            const pSubs = fp.submissions.filter((s) => s.kind === "permit");
            const pContents = (p.contents ?? {}) as PermitContents;
            const checklist = Array.isArray(pContents.checklist) ? pContents.checklist : [];
            const canLinkFromFinished = Boolean(
              p.statusCode === "reactivated" && ctx.editableHere && ctx.isMaster,
            );
            return (
              <div
                key={p.dpuuid}
                className="rounded-md border border-gray-200 bg-gray-50/50 p-4 space-y-4"
                data-testid={`finished-permit-card-${p.permitNo}`}
              >
                {/* Finished permit header */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-mono font-semibold text-gray-800 bg-white border border-gray-200 px-2.5 py-1 rounded">
                      {p.permitNo}
                    </span>
                    {p.lastSubmissionNo > 0 && (
                      <span className="text-xs text-gray-600 bg-white border border-gray-200 px-2 py-0.5 rounded">
                        Version {p.lastSubmissionNo}
                      </span>
                    )}
                    <span
                      className={`text-xs font-medium px-2.5 py-0.5 rounded border ${
                        p.isClosed
                          ? "bg-slate-100 text-slate-800 border-slate-300"
                          : p.reactivatedAt
                            ? "bg-green-50 text-green-800 border-green-200"
                            : "bg-gray-100 text-gray-700 border-gray-300"
                      }`}
                      data-testid={`finished-permit-status-${p.permitNo}`}
                    >
                      {p.status}
                    </span>
                  </div>
                  <span className="text-[11px] text-gray-500">Read-only record</span>
                </div>

                {/* P1. Header & Linked Work Orders */}
                <div className="space-y-2 text-xs">
                  <div className="font-semibold text-[#1e3a5f]">P1. Permit Details &amp; Linked Work Orders</div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2 bg-white border border-gray-200 rounded p-2.5">
                    <div><span className="text-gray-500">Vessel:</span> <strong>{ctx.vesselName}</strong></div>
                    <div><span className="text-gray-500">Equipment:</span> <strong>{ctx.equipment.componentName} ({ctx.equipment.componentCode})</strong></div>
                    <div><span className="text-gray-500">Location:</span> <strong>{pContents.vesselLocation === "at_sea" ? "At Sea" : pContents.vesselLocation === "in_port" ? "In Port / Anchorage" : "—"}</strong>{pContents.place ? ` (${pContents.place})` : ""}</div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-gray-500">Linked Work Orders:</span>
                      {fp.linkedWorkOrders.map((lw) => (
                        <span
                          key={lw.workOrderId}
                          className="inline-flex items-center gap-1 bg-white border border-gray-200 rounded px-2 py-0.5 text-gray-700"
                        >
                          <Link2 className="h-3 w-3 text-blue-600" />
                          <span>{lw.workOrderNo}</span>
                          {lw.isOrigin && <span className="text-[10px] text-gray-400">(origin)</span>}
                          {lw.linkStatus === "waiting" && (
                            <span className="text-[10px] text-amber-700 font-medium">(waiting approval)</span>
                          )}
                          {lw.linkStatus === "refused" && (
                            <span className="text-[10px] text-red-700 font-medium">(refused)</span>
                          )}
                          {lw.canDecideLink && lw.linkSubmissionUuid && (
                            <span className="inline-flex items-center gap-1 ml-1">
                              <Button
                                type="button"
                                size="sm"
                                className="h-5 px-1.5 text-[10px] bg-[#22a06b] text-white"
                                onClick={() =>
                                  decideMutation.mutate({
                                    kind: "submission",
                                    id: lw.linkSubmissionUuid!,
                                    decision: "approve",
                                    remarks: "",
                                  })
                                }
                              >
                                Approve
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-5 px-1.5 text-[10px] text-red-700 border-red-200"
                                onClick={() =>
                                  decideMutation.mutate({
                                    kind: "submission",
                                    id: lw.linkSubmissionUuid!,
                                    decision: "reject",
                                    remarks: "Link request refused",
                                  })
                                }
                              >
                                Refuse
                              </Button>
                            </span>
                          )}
                        </span>
                      ))}
                    </div>
                    {canLinkFromFinished && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => {
                          setLinkTargetPermitUuid(p.dpuuid);
                          setLinkDialogOpen(true);
                        }}
                        data-testid={`button-link-wo-finished-${p.permitNo}`}
                      >
                        <Link2 className="h-3 w-3 mr-1" />
                        Link another Work Order
                      </Button>
                    )}
                  </div>
                </div>

                {/* P2. Pre-commencement Checklist */}
                {checklist.length > 0 && (
                  <details className="text-xs bg-white border border-gray-200 rounded p-2.5">
                    <summary className="font-semibold text-[#1e3a5f] cursor-pointer">
                      P2. Pre-commencement Checklist ({checklist.length} items)
                    </summary>
                    <div className="mt-2 divide-y border-t pt-1">
                      {checklist.map((c, idx) => (
                        <div key={c.itemUuid} className="flex justify-between py-1">
                          <span className="text-gray-700">{idx + 1}. {c.itemText}</span>
                          <span className={`font-semibold uppercase ${c.answer === "no" ? "text-red-700" : "text-gray-700"}`}>
                            {c.answer ?? "—"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </details>
                )}

                {/* P3. Information for Office Approval */}
                <div className="space-y-1.5 text-xs bg-white border border-gray-200 rounded p-2.5">
                  <div className="font-semibold text-[#1e3a5f]">P3. Information for Office Approval</div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-gray-700">
                    <div><span className="font-medium text-gray-500">Reason for shutdown:</span> {pContents.reasonForShutdown || "—"}</div>
                    <div><span className="font-medium text-gray-500">Worst case scenario:</span> {pContents.worstCaseScenario || "—"}</div>
                    <div><span className="font-medium text-gray-500">Alternative / backup:</span> {pContents.alternativeBackupEquipment || "—"}</div>
                    <div><span className="font-medium text-gray-500">Recovery &amp; mitigation:</span> {pContents.recoveryAndMitigatingActions || "—"}</div>
                    <div><span className="font-medium text-gray-500">Spares &amp; tools:</span> {pContents.requiredSparesAndToolsOnBoard || "—"}</div>
                    <div><span className="font-medium text-gray-500">Operating / safety changes:</span> {[pContents.changeToOperatingProcedure, pContents.additionalSafetyProcedures].filter(Boolean).join(" · ") || "—"}</div>
                  </div>
                </div>

                {/* P4. Window & Files */}
                <div className="space-y-1.5 text-xs bg-white border border-gray-200 rounded p-2.5">
                  <div className="font-semibold text-[#1e3a5f]">P4. Deactivation Window &amp; Documents</div>
                  <div className="text-gray-700">
                    Approved window (UTC): <strong>{formatPermitUtcDate(p.windowFrom)}</strong> →{" "}
                    <strong>{formatPermitUtcDate(p.approvedEndTime || p.windowTo)}</strong>
                  </div>
                  {fp.documents.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {fp.documents.map((doc) => (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() =>
                            setPreviewDoc({
                              id: doc.id,
                              fileName: doc.fileName,
                              fileType: doc.fileType || "application/pdf",
                              fileSize: doc.fileSize,
                            })
                          }
                          className="inline-flex items-center gap-1 text-xs text-blue-700 bg-blue-50/50 border border-blue-200 rounded px-2 py-0.5 hover:bg-blue-50"
                        >
                          <FileText className="h-3 w-3" />
                          <span>{doc.fileName}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* P5. Versions & Office Decisions */}
                {pSubs.length > 0 && (
                  <div className="space-y-1.5 text-xs">
                    <div className="font-semibold text-[#1e3a5f]">P5. Versions &amp; Office Decisions</div>
                    <div className="border rounded overflow-hidden bg-white">
                      <table className="w-full text-xs">
                        <thead className="bg-gray-50 border-b text-gray-500">
                          <tr>
                            <th className="py-1.5 px-2.5 text-left">VERSION</th>
                            <th className="py-1.5 px-2.5 text-left">SUBMITTED (UTC)</th>
                            <th className="py-1.5 px-2.5 text-left">DECISION</th>
                            <th className="py-1.5 px-2.5 text-left">REMARKS</th>
                            <th className="py-1.5 px-2.5 text-right">SNAPSHOT</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {pSubs.map((s) => {
                            const acts = fp.officeActions.filter((a) => a.submissionUuid === s.dpsuuid);
                            const final =
                              acts.find((a) => a.action === "cancelled") ??
                              acts.find((a) => a.action === "approved" || a.action === "returned" || a.action === "withdrawn");
                            return (
                              <tr key={s.dpsuuid}>
                                <td className="py-1.5 px-2.5 font-medium">v{s.submissionNo}</td>
                                <td className="py-1.5 px-2.5">{formatPermitUtcDate(s.submittedAt)}</td>
                                <td className="py-1.5 px-2.5 capitalize">{final ? final.action : "—"}</td>
                                <td className="py-1.5 px-2.5 text-gray-600">
                                  {final?.remarks ? `${final.remarks}${final.actorName ? ` (${final.actorName})` : ""}` : "—"}
                                </td>
                                <td className="py-1.5 px-2.5 text-right">
                                  <button
                                    type="button"
                                    onClick={() => setViewingSubmission(s)}
                                    className="inline-flex items-center gap-1 text-blue-700 hover:underline"
                                  >
                                    <Eye className="h-3 w-3" />
                                    View
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* P6, P7, P8 read-only summary */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                  <div className="bg-white border border-gray-200 rounded p-2.5">
                    <div className="font-semibold text-[#1e3a5f] mb-1">P6. Equipment Shutdown</div>
                    {p.shutdownAt ? (
                      <div className="text-gray-700">
                        Shut down at <strong>{formatPermitUtcDate(p.shutdownAt)}</strong> by{" "}
                        <strong>{p.shutdownByName || "Crew"}</strong>
                        {p.shutdownByPosition ? ` (${p.shutdownByPosition})` : ""}
                      </div>
                    ) : p.closedUnusedAt ? (
                      <div className="text-gray-700">
                        Closed as not used at <strong>{formatPermitUtcDate(p.closedUnusedAt)}</strong>
                        {p.closedUnusedByName ? ` by ${p.closedUnusedByName}` : ""}
                      </div>
                    ) : (
                      <div className="text-gray-500">Not recorded</div>
                    )}
                  </div>
                  <div className="bg-white border border-gray-200 rounded p-2.5">
                    <div className="font-semibold text-[#1e3a5f] mb-1">P8. Job Completion and Reactivation</div>
                    {p.reactivatedAt ? (
                      <div className="text-green-900">
                        Reactivated at <strong>{formatPermitUtcDate(p.reactivatedAt)}</strong>
                        <div className="text-gray-700 mt-0.5">
                          Master: <strong>{p.reactivatedMasterName || "—"}</strong> · Chief Engineer:{" "}
                          <strong>{p.reactivatedCeName || "—"}</strong>
                        </div>
                      </div>
                    ) : (
                      <div className="text-gray-500">Not applicable</div>
                    )}
                  </div>
                </div>

                {fp.extensions.length > 0 && (
                  <div className="space-y-1.5 text-xs">
                    <div className="font-semibold text-[#1e3a5f]">P7. Extensions</div>
                    <div className="border rounded overflow-hidden bg-white">
                      <table className="w-full text-xs">
                        <thead className="bg-gray-50 border-b text-gray-500">
                          <tr>
                            <th className="py-1.5 px-2.5 text-left">#</th>
                            <th className="py-1.5 px-2.5 text-left">NEW END (UTC)</th>
                            <th className="py-1.5 px-2.5 text-left">REASON</th>
                            <th className="py-1.5 px-2.5 text-left">STATUS</th>
                            <th className="py-1.5 px-2.5 text-left">REMARKS</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {fp.extensions.map((ext) => (
                            <tr key={ext.dpsuuid}>
                              <td className="py-1.5 px-2.5 font-medium">{ext.extensionNo}</td>
                              <td className="py-1.5 px-2.5">{formatPermitUtcDate(ext.newEndTime)}</td>
                              <td className="py-1.5 px-2.5">{ext.reason}</td>
                              <td className="py-1.5 px-2.5 capitalize">{ext.status}</td>
                              <td className="py-1.5 px-2.5 text-gray-600">{ext.remarks || "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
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
          {waiver.decisionRemarks && (
            <div className="rounded border border-gray-200 bg-white px-3 py-2 text-xs text-gray-700">
              <span className="font-semibold">Office remarks: </span>
              {waiver.decisionRemarks}
              {waiver.decidedByName ? ` (${waiver.decidedByName}, ${formatPermitUtcDate(waiver.decidedAt)})` : ""}
            </div>
          )}
          {waiver.canDecide && (
            <div className="rounded-md border border-blue-200 bg-blue-50/40 p-3 space-y-2" data-testid="waiver-decision-controls">
              <Label className="text-xs font-semibold text-gray-700">Office remarks (mandatory to refuse)</Label>
              <Textarea
                value={decisionRemarks}
                onChange={(e) => setDecisionRemarks(e.target.value)}
                placeholder="Add remarks for waiver decision..."
                className="text-xs bg-white min-h-[54px]"
                data-testid="textarea-waiver-remarks"
              />
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="text-red-700 border-red-200"
                  disabled={decideMutation.isPending}
                  onClick={() =>
                    decideMutation.mutate({ kind: "waiver", id: waiver.dpwvuuid, decision: "reject", remarks: decisionRemarks })
                  }
                  data-testid="button-refuse-waiver"
                >
                  Refuse waiver
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="bg-[#22a06b] hover:bg-[#1b8759] text-white"
                  disabled={decideMutation.isPending}
                  onClick={() =>
                    decideMutation.mutate({ kind: "waiver", id: waiver.dpwvuuid, decision: "approve", remarks: decisionRemarks })
                  }
                  data-testid="button-approve-waiver"
                >
                  Approve waiver
                </Button>
              </div>
            </div>
          )}
          {ctx.editableHere && ctx.isMaster && (waiver.statusCode === "awaiting_sync" || waiver.statusCode === "awaiting_office" || waiver.statusCode === "no_approver") && (
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={withdrawMutation.isPending}
                onClick={() => withdrawMutation.mutate({ subjectType: "deactivation-waiver", subjectRef: waiver.dpwvuuid })}
                data-testid="button-withdraw-waiver"
              >
                Withdraw waiver request
              </Button>
            </div>
          )}
          {waiver.statusCode === "waived" && ctx.editableHere && !ctx.workOrderSubmitted && !ctx.isInBatch && (
            <div className="flex items-center justify-between border-t border-amber-200/70 pt-2">
              <span className="text-xs text-green-800 font-medium">
                Waiver approved — no deactivation permit is required. You may still raise a permit if needed.
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => raiseMutation.mutate()}
                disabled={raiseMutation.isPending}
              >
                Raise deactivation permit
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Prior refused/withdrawn waivers */}
      {!waiver && !permit && (ctx.waiverHistory?.length ?? 0) > 0 && (
        <div className="rounded-md border border-gray-200 bg-gray-50 p-3 space-y-1.5 text-xs" data-testid="prior-waiver-history">
          <div className="font-semibold text-gray-700">Previous waiver request(s)</div>
          {ctx.waiverHistory!.map((wh) => (
            <div key={wh.dpwvuuid} className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 pt-1.5">
              <span>
                <span className="font-medium">{wh.status}</span> — {wh.decisionRemarks || wh.reason}
              </span>
              <span className="text-gray-500">{formatPermitUtcDate(wh.decidedAt || wh.requestedAt)}</span>
            </div>
          ))}
        </div>
      )}

      {/* Case 2: No permit and no waiver yet */}
      {!permit && !waiver && (
        <div className="space-y-4">
          {ctx.wasSentBack && ctx.hasPriorReactivatedPermit && ctx.editableHere && !ctx.workOrderSubmitted && !ctx.isInBatch ? (
            <div className="rounded-md border border-blue-200 bg-blue-50/50 p-4 space-y-3" data-testid="sent-back-permit-prompt">
              <p className="text-sm font-medium text-[#1e3a5f]">
                A previous deactivation permit for this Work Order was already reactivated. Will the equipment be taken out of service again?
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setBanner({ kind: "info", text: "Previous reactivated permit counts — no new permit needed." })}
                  data-testid="button-sent-back-no"
                >
                  No
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="bg-[#1e3a5f] hover:bg-[#162d4a] text-white"
                  onClick={() => raiseMutation.mutate()}
                  disabled={raiseMutation.isPending}
                  data-testid="button-sent-back-yes-raise"
                >
                  Yes, raise a new permit
                </Button>
              </div>
            </div>
          ) : releasedByFinishedPermit ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-green-200 bg-green-50/50 px-4 py-2.5" data-testid="permit-completed-summary">
              <span className="text-xs font-medium text-green-900">
                Permit completed — this work order is released for submission.
              </span>
              {ctx.editableHere && !ctx.workOrderSubmitted && !ctx.isInBatch && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => raiseMutation.mutate()}
                  disabled={raiseMutation.isPending}
                  data-testid="button-raise-another-permit"
                >
                  Raise another permit
                </Button>
              )}
            </div>
          ) : ctx.requirement === "required" ? (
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
              {(!formReadOnly || canLaterLink) && (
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
                <div key={lw.workOrderId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-gray-700">{lw.workOrderNo}</span>
                    <span className="text-gray-600">{lw.jobTitle}</span>
                    {lw.isOrigin && (
                      <span className="bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded text-[11px]">Origin</span>
                    )}
                    {!lw.isOrigin && lw.linkStatus && lw.linkStatus !== "approved" && (
                      <span
                        className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${
                          lw.linkStatus === "waiting"
                            ? "bg-amber-50 text-amber-800 border border-amber-200"
                            : "bg-red-50 text-red-700 border border-red-200"
                        }`}
                      >
                        {lw.linkStatus === "waiting" ? "Waiting for approval" : "Refused"}
                      </span>
                    )}
                    {lw.linkRemarks && <span className="text-gray-500">({lw.linkRemarks})</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    {lw.canDecideLink && lw.linkSubmissionUuid && (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          className="h-6 text-xs bg-[#22a06b] hover:bg-[#1b8759] text-white"
                          onClick={() =>
                            decideMutation.mutate({
                              kind: "submission",
                              id: lw.linkSubmissionUuid!,
                              decision: "approve",
                              remarks: decisionRemarks || "Link approved",
                            })
                          }
                          disabled={decideMutation.isPending}
                        >
                          Accept link
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-6 text-xs text-red-600 border-red-200"
                          onClick={() =>
                            decideMutation.mutate({
                              kind: "submission",
                              id: lw.linkSubmissionUuid!,
                              decision: "reject",
                              remarks: decisionRemarks,
                            })
                          }
                          disabled={decideMutation.isPending}
                        >
                          Refuse
                        </Button>
                      </>
                    )}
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
                </div>
              ))}
            </div>
          </div>

          {/* P5. Office Approval */}
          <div className="space-y-3 border-t border-gray-200 pt-4" data-testid="part-p5-office-approval">
            <div className="border-b border-gray-100 pb-1.5">
              <h3 className="text-sm font-semibold text-[#1e3a5f]">P5. Office Approval</h3>
              <p className="text-xs text-gray-500">
                Decided in the approval workflow; only the assigned office approver sees decision buttons
              </p>
            </div>

            {permit.hasLateCancellation && (
              <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                The cancellation arrived too late, the equipment was already stopped.
                {!ctx.isShip ? " Contact the vessel." : ""}
              </div>
            )}

            {/* Pre-submission approver preview */}
            {canEditPermit && ctx.approverPreview && (
              <div className="space-y-2">
                <div className="rounded-md border border-gray-200 bg-gray-50/70 px-3 py-2 text-xs flex flex-wrap items-center gap-2">
                  <span className="text-gray-500">Will be submitted to</span>
                  <span className={`font-semibold ${noApproverOnShore ? "text-red-700" : "text-gray-900"}`}>
                    {ctx.approverPreview.label}
                  </span>
                </div>
                {noApproverOnShore && (
                  <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800" data-testid="p5-no-approver-warning">
                    No approver assigned. This permit cannot be submitted until your office assigns an approver. Your draft is saved.
                  </div>
                )}
              </div>
            )}

            {/* Active submission summary + office decision buttons */}
            {latestPermitSub && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="rounded-md border border-gray-200 bg-gray-50/50 p-3 text-xs space-y-1">
                    <div className="text-[11px] font-semibold uppercase text-gray-500">Submitted</div>
                    <div className="font-semibold text-gray-900">
                      {latestPermitSub.submittedByName || "Master"}
                      {latestPermitSub.submittedByPosition ? `, ${latestPermitSub.submittedByPosition}` : ""}
                    </div>
                    <div className="text-gray-500">
                      {formatPermitUtcDate(latestPermitSub.submittedAt)} · Version {latestPermitSub.submissionNo}
                    </div>
                  </div>
                  <div className="rounded-md border border-gray-200 bg-white p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase text-gray-500">Office Status</span>
                      <span className="font-medium text-[#1e3a5f]">{permit.status}</span>
                    </div>
                    {ctx.pendingApproval && ctx.pendingApproval.steps.length > 0 && (
                      <div className="space-y-1 pt-1">
                        {ctx.pendingApproval.steps.map((st, idx) => (
                          <div key={idx} className="flex items-center justify-between text-gray-700">
                            <span>{st.roleLabel}</span>
                            <span className="capitalize text-gray-500">{st.status}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Highlight "No" checklist answers to the approver */}
                {ctx.pendingApproval?.canDecide && (latestPermitSub.snapshot?.noAnswerWarnings?.length ?? 0) > 0 && (
                  <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>Checklist items answered "No" in this submission:</span>
                    </div>
                    <ul className="list-disc pl-5 space-y-0.5">
                      {latestPermitSub.snapshot.noAnswerWarnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Decision controls — shown ONLY to someone who may decide now */}
                {ctx.pendingApproval?.canDecide && (
                  <div className="rounded-md border border-blue-200 bg-blue-50/40 p-3 space-y-2" data-testid="p5-decision-controls">
                    <Label className="text-xs font-semibold text-gray-700">
                      Office remarks (mandatory to return)
                    </Label>
                    <Textarea
                      value={decisionRemarks}
                      onChange={(e) => setDecisionRemarks(e.target.value)}
                      placeholder="Add approval notes or required corrections..."
                      className="text-xs bg-white min-h-[60px]"
                      data-testid="textarea-p5-remarks"
                    />
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="text-red-700 border-red-200 hover:bg-red-50"
                        disabled={decideMutation.isPending}
                        onClick={() =>
                          decideMutation.mutate({
                            kind: "submission",
                            id: ctx.pendingApproval!.subjectRef,
                            decision: "reject",
                            remarks: decisionRemarks,
                          })
                        }
                        data-testid="button-p5-return"
                      >
                        Return to vessel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        className="bg-[#22a06b] hover:bg-[#1b8759] text-white"
                        disabled={decideMutation.isPending}
                        onClick={() =>
                          decideMutation.mutate({
                            kind: "submission",
                            id: ctx.pendingApproval!.subjectRef,
                            decision: "approve",
                            remarks: decisionRemarks,
                          })
                        }
                        data-testid="button-p5-approve"
                      >
                        Approve permit
                      </Button>
                    </div>
                  </div>
                )}

                {/* Master withdrawal while waiting */}
                {isWaitingPermit && ctx.editableHere && ctx.isMaster && (
                  <div className="flex items-center justify-between rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-xs">
                    <span className="text-gray-600">Any Master of this vessel can withdraw while it awaits office approval.</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={withdrawMutation.isPending}
                      onClick={() =>
                        withdrawMutation.mutate({
                          subjectType: "deactivation-permit",
                          subjectRef: latestPermitSub.dpsuuid,
                        })
                      }
                      data-testid="button-p5-withdraw"
                    >
                      Withdraw request
                    </Button>
                  </div>
                )}

                {/* Office cancel approval before shutdown */}
                {!ctx.isShip && permit.statusCode === "approved" && (
                  <div className="space-y-2">
                    {!showCancelForm ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="text-red-700 border-red-200"
                        onClick={() => setShowCancelForm(true)}
                        data-testid="button-p5-cancel-approval"
                      >
                        Cancel approval
                      </Button>
                    ) : (
                      <div className="rounded-md border border-red-200 bg-red-50/40 p-3 space-y-2">
                        <Label className="text-xs font-semibold text-red-900">Reason for cancelling approval *</Label>
                        <Textarea
                          value={cancelReason}
                          onChange={(e) => setCancelReason(e.target.value)}
                          className="text-xs bg-white min-h-[54px]"
                          placeholder="Explain why this approval is being cancelled..."
                        />
                        <div className="flex justify-end gap-2">
                          <Button type="button" size="sm" variant="outline" onClick={() => setShowCancelForm(false)}>
                            Close
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={!cancelReason.trim() || cancelApprovalMutation.isPending}
                            onClick={() => cancelApprovalMutation.mutate()}
                          >
                            Confirm cancellation
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Version History (oldest first) */}
            {permitSubs.length > 0 && (
              <div className="space-y-2 pt-2" data-testid="permit-submissions-history">
                <h4 className="text-xs font-semibold text-[#1e3a5f]">Version history</h4>
                <div className="border rounded-md overflow-hidden">
                  <table className="w-full text-xs">
                    <thead className="bg-gray-50 border-b text-gray-500">
                      <tr>
                        <th className="py-2 px-3 text-left">VERSION</th>
                        <th className="py-2 px-3 text-left">SUBMITTED</th>
                        <th className="py-2 px-3 text-left">OUTCOME</th>
                        <th className="py-2 px-3 text-left">OFFICE REMARKS</th>
                        <th className="py-2 px-3 text-right">VIEW</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {permitSubs.map((sub) => {
                        const subActions = (ctx.officeActions ?? []).filter((a) => a.submissionUuid === sub.dpsuuid);
                        const outcomeAction =
                          subActions.find((a) => a.action === "cancelled") ??
                          subActions.find((a) => a.action === "approved" || a.action === "returned" || a.action === "withdrawn");
                        const outcomeText = outcomeAction
                          ? outcomeAction.action === "approved"
                            ? "Approved"
                            : outcomeAction.action === "returned"
                              ? "Returned"
                              : outcomeAction.action === "cancelled"
                                ? "Cancelled"
                                : "Withdrawn"
                          : "Waiting";
                        return (
                          <tr key={sub.dpsuuid}>
                            <td className="py-2 px-3 font-medium">{sub.submissionNo}</td>
                            <td className="py-2 px-3">{formatPermitUtcDate(sub.submittedAt)}</td>
                            <td className="py-2 px-3">
                              <span
                                className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                                  outcomeText === "Approved"
                                    ? "bg-green-50 text-green-700"
                                    : outcomeText === "Returned" || outcomeText === "Cancelled"
                                      ? "bg-amber-50 text-amber-800"
                                      : "bg-gray-100 text-gray-700"
                                }`}
                              >
                                {outcomeText}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-gray-700">
                              {outcomeAction?.remarks || "—"}
                              {outcomeAction?.actorName ? ` (${outcomeAction.actorName}, ${formatPermitUtcDate(outcomeAction.actedAt)})` : ""}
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
                                View version {sub.submissionNo}
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* P6 Shutdown, P7 Extensions, P8 Reactivation, and Emailed Approval Evidence */}
          <DeactivationPermitLifecyclePanels
            permit={permit}
            editableHere={ctx.editableHere}
            isMaster={ctx.isMaster}
            isChiefEngineer={Boolean(ctx.isChiefEngineer)}
            extensions={ctx.extensions ?? []}
            extensionDraftDocs={ctx.extensionDraftDocs ?? []}
            emailEvidenceDocs={ctx.documents.filter((d) => d.documentType === "permitEmailEvidence")}
            onInvalidate={invalidate}
            onBanner={setBanner}
            onDecideExtension={(dpsuuid, decision, remarks) =>
              decideMutation.mutate({ kind: "submission", id: dpsuuid, decision, remarks })
            }
            onWithdrawExtension={(dpsuuid) =>
              withdrawMutation.mutate({ subjectType: "deactivation-extension", subjectRef: dpsuuid })
            }
          />

          {/* Action Buttons */}
          {!formReadOnly && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 pt-4">
              {permit.lastSubmissionNo === 0 ? (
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
              ) : (
                <span className="text-xs text-gray-500">Revising permit — will submit as Version {permit.lastSubmissionNo + 1}</span>
              )}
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
                    disabled={submitMutation.isPending || saveDraftMutation.isPending || Boolean(noApproverOnShore)}
                    data-testid="button-submit-permit-to-office"
                  >
                    {submitMutation.isPending ? "Submitting..." : "Submit to office"}
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Link another Work Order Dialog */}
      <Dialog
        open={linkDialogOpen}
        onOpenChange={(open) => {
          setLinkDialogOpen(open);
          if (!open) setLinkTargetPermitUuid(null);
        }}
      >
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

export function DeactivationPermitPartBLockBanner({ workOrderId }: { workOrderId?: string | null }) {
  const { data: settings } = useDeactivationPermitSettings();
  const { data: ctx } = useQuery<PermitContextResponse>({
    queryKey: ["/technical/api/work-orders", workOrderId, "deactivation-permit"],
    enabled: Boolean(settings?.enabled && workOrderId),
    retry: false,
    queryFn: async () => {
      const res = await fetch(`/technical/api/work-orders/${encodeURIComponent(workOrderId!)}/deactivation-permit`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  });

  if (!settings?.enabled || !ctx || ctx.workOrderSubmitted || !ctx.permitGate || ctx.permitGate.allowed) {
    return null;
  }

  return (
    <div
      className="mt-3 flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
      data-testid="part-b-permit-lock-banner"
    >
      <Lock className="h-3.5 w-3.5 shrink-0 text-amber-700" />
      <span>{ctx.permitGate.reason}</span>
    </div>
  );
}
