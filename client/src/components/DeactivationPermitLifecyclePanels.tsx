import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AlertTriangle, CheckCircle2, FileText, Mail, Power, RotateCcw, Trash2, Upload } from "lucide-react";
import { formatPermitUtcDate, type PermitDocumentRef } from "@shared/deactivationPermit";

export interface ExtensionItem {
  dpsuuid: string;
  extensionNo: number;
  newEndTime: string | null;
  reason: string;
  documents: PermitDocumentRef[];
  submittedAt: string;
  submittedByName: string | null;
  status: "waiting" | "approved" | "refused" | "withdrawn";
  remarks: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  canDecide: boolean;
}

interface Props {
  permit: {
    dpuuid: string;
    permitNo: string;
    statusCode?: string;
    status: string;
    lastSubmissionNo: number;
    shutdownAt?: string | null;
    shutdownByName?: string | null;
    shutdownByPosition?: string | null;
    reactivatedAt?: string | null;
    reactivatedMasterName?: string | null;
    reactivatedCeName?: string | null;
    closedUnusedAt?: string | null;
    approvedEndTime?: string | null;
    contents?: { extensionDraft?: { newEndTime?: string | null; reason?: string; documentIds?: string[] } | null };
  };
  editableHere: boolean;
  isMaster: boolean;
  isChiefEngineer: boolean;
  extensions: ExtensionItem[];
  extensionDraftDocs: Array<{ id: string; fileName: string; fileSize: number }>;
  emailEvidenceDocs: Array<{ id: string; fileName: string; fileSize: number }>;
  onInvalidate: () => void;
  onBanner: (b: { kind: "info" | "warn" | "error"; text: string }) => void;
  onDecideExtension: (dpsuuid: string, decision: "approve" | "reject", remarks: string) => void;
  onWithdrawExtension: (dpsuuid: string) => void;
}

function nowUtcDatetimeLocal(): string {
  return new Date().toISOString().slice(0, 16);
}

export function DeactivationPermitLifecyclePanels({
  permit,
  editableHere,
  isMaster,
  isChiefEngineer,
  extensions,
  extensionDraftDocs,
  emailEvidenceDocs,
  onInvalidate,
  onBanner,
  onDecideExtension,
  onWithdrawExtension,
}: Props) {
  const status = permit.statusCode ?? "";
  const [shutdownAtLocal, setShutdownAtLocal] = useState(nowUtcDatetimeLocal());
  const [earlyWarning, setEarlyWarning] = useState<string | null>(null);

  const [extEndLocal, setExtEndLocal] = useState(
    permit.contents?.extensionDraft?.newEndTime ? permit.contents.extensionDraft.newEndTime.slice(0, 16) : "",
  );
  const [extReason, setExtReason] = useState(permit.contents?.extensionDraft?.reason ?? "");
  const [extDecideRemarks, setExtDecideRemarks] = useState("");
  const extFileRef = useRef<HTMLInputElement>(null);
  const emailFileRef = useRef<HTMLInputElement>(null);

  const [reactivatedAtLocal, setReactivatedAtLocal] = useState(nowUtcDatetimeLocal());
  const [otherOfficerName, setOtherOfficerName] = useState("");

  const shutdownMutation = useMutation({
    mutationFn: async (confirmEarly: boolean) => {
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(permit.dpuuid)}/shutdown`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shutdownAt: `${shutdownAtLocal}:00Z`, confirmEarly }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Shutdown failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: (res) => {
      if (res?.requiresEarlyConfirmation) {
        setEarlyWarning(res.warning || "Earlier than the approved start. Continue?");
        return;
      }
      setEarlyWarning(null);
      onBanner({ kind: "info", text: "Equipment shutdown recorded." });
      onInvalidate();
    },
    onError: (e: Error) => onBanner({ kind: "error", text: e.message }),
  });

  const closeUnusedMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(permit.dpuuid)}/close-unused`, {
        method: "POST",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Close unused failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      onBanner({ kind: "info", text: "Permit closed as not used." });
      onInvalidate();
    },
    onError: (e: Error) => onBanner({ kind: "error", text: e.message }),
  });

  const uploadExtDocMutation = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(permit.dpuuid)}/extension-documents`, {
        method: "POST",
        body: fd,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Upload failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      onBanner({ kind: "info", text: "Extension risk assessment file uploaded." });
      onInvalidate();
    },
    onError: (e: Error) => onBanner({ kind: "error", text: e.message }),
  });

  const removeExtDocMutation = useMutation({
    mutationFn: async (docId: string) => {
      const res = await fetch(
        `/technical/api/deactivation-permits/${encodeURIComponent(permit.dpuuid)}/documents/${encodeURIComponent(docId)}`,
        { method: "DELETE" },
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Remove failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      onBanner({ kind: "info", text: "Extension draft file removed." });
      onInvalidate();
    },
    onError: (e: Error) => onBanner({ kind: "error", text: e.message }),
  });

  const submitExtMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(permit.dpuuid)}/extensions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newEndTime: extEndLocal ? `${extEndLocal}:00Z` : undefined, reason: extReason }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Extension failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setExtEndLocal("");
      setExtReason("");
      onBanner({ kind: "info", text: "Extension request submitted to office." });
      onInvalidate();
    },
    onError: (e: Error) => onBanner({ kind: "error", text: e.message }),
  });

  const reactivateMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(permit.dpuuid)}/reactivate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reactivatedAt: `${reactivatedAtLocal}:00Z`, otherOfficerName }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Reactivation failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setOtherOfficerName("");
      onBanner({ kind: "info", text: "Job completion and equipment reactivation recorded." });
      onInvalidate();
    },
    onError: (e: Error) => onBanner({ kind: "error", text: e.message }),
  });

  const uploadEmailEvidenceMutation = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("documentType", "permitEmailEvidence");
      const res = await fetch(`/technical/api/deactivation-permits/${encodeURIComponent(permit.dpuuid)}/documents`, {
        method: "POST",
        body: fd,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Upload failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      onBanner({ kind: "info", text: "Emailed approval evidence attached for the record (does not unlock submission)." });
      onInvalidate();
    },
    onError: (e: Error) => onBanner({ kind: "error", text: e.message }),
  });

  const isWaitingApproval = status === "awaiting_sync" || status === "awaiting_office" || status === "no_approver";
  const hasWaitingExt = extensions.some((e) => e.status === "waiting");
  const canCloseUnused =
    editableHere &&
    isMaster &&
    permit.lastSubmissionNo > 0 &&
    !permit.shutdownAt &&
    !permit.closedUnusedAt &&
    !isWaitingApproval;

  return (
    <div className="space-y-5">
      {/* Emailed approval evidence (Section 9) — shown while waiting for approval or when files exist */}
      {(isWaitingApproval || emailEvidenceDocs.length > 0) && (
        <div className="rounded-md border border-gray-200 bg-gray-50/70 p-3 space-y-2" data-testid="permit-email-evidence-box">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-700">
              <Mail className="h-3.5 w-3.5 text-blue-600" />
              <span>Emailed approval evidence (record only — does not unlock submission)</span>
            </div>
            {editableHere && isWaitingApproval && (
              <>
                <input
                  ref={emailFileRef}
                  type="file"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) uploadEmailEvidenceMutation.mutate(f);
                    e.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => emailFileRef.current?.click()}
                  disabled={uploadEmailEvidenceMutation.isPending}
                  data-testid="button-upload-email-evidence"
                >
                  <Upload className="h-3 w-3 mr-1" />
                  Attach emailed approval
                </Button>
              </>
            )}
          </div>
          {emailEvidenceDocs.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {emailEvidenceDocs.map((d) => (
                <span key={d.id} className="inline-flex items-center gap-1 text-xs bg-white border rounded px-2 py-0.5">
                  <FileText className="h-3 w-3 text-blue-600" />
                  {d.fileName}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* P6. Shutdown & Close as not used */}
      {(status === "approved" || status === "expired_unused" || Boolean(permit.shutdownAt) || canCloseUnused) && (
        <div className="space-y-3 border-t border-gray-200 pt-4" data-testid="part-p6-shutdown">
          <div className="flex items-center justify-between border-b border-gray-100 pb-1.5">
            <div>
              <h3 className="text-sm font-semibold text-[#1e3a5f]">P6. Equipment Shutdown</h3>
              <p className="text-xs text-gray-500">Record actual deactivation time (UTC) once approved by the office</p>
            </div>
            {canCloseUnused && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="text-gray-700"
                disabled={closeUnusedMutation.isPending}
                onClick={() => closeUnusedMutation.mutate()}
                data-testid="button-close-permit-unused"
              >
                Close as not used
              </Button>
            )}
          </div>

          {permit.shutdownAt ? (
            <div className="rounded-md border border-blue-200 bg-blue-50/50 p-3 text-xs flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-blue-900">
                <Power className="h-4 w-4" />
                <span>
                  Shut down at <strong>{formatPermitUtcDate(permit.shutdownAt)}</strong> by{" "}
                  <strong>{permit.shutdownByName || "Crew"}</strong>
                  {permit.shutdownByPosition ? ` (${permit.shutdownByPosition})` : ""}
                </span>
              </div>
              {permit.approvedEndTime && (
                <span className="text-blue-800">
                  Approved end: <strong>{formatPermitUtcDate(permit.approvedEndTime)}</strong>
                </span>
              )}
            </div>
          ) : status === "approved" && editableHere ? (
            <div className="space-y-2 rounded-md border border-gray-200 bg-gray-50/50 p-3">
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1">
                  <Label className="text-xs text-gray-600">Actual shutdown time (UTC) *</Label>
                  <Input
                    type="datetime-local"
                    value={shutdownAtLocal}
                    onChange={(e) => setShutdownAtLocal(e.target.value)}
                    className="text-xs bg-white w-56"
                    data-testid="input-p6-shutdown-at"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  className="bg-[#1e3a5f] hover:bg-[#162d4a] text-white"
                  disabled={!shutdownAtLocal || shutdownMutation.isPending}
                  onClick={() => shutdownMutation.mutate(false)}
                  data-testid="button-record-shutdown"
                >
                  Record shutdown
                </Button>
              </div>
              {earlyWarning && (
                <div className="rounded border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {earlyWarning}
                  </span>
                  <div className="flex gap-2">
                    <Button type="button" size="sm" variant="outline" className="h-6 text-xs" onClick={() => setEarlyWarning(null)}>
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="h-6 text-xs bg-amber-600 hover:bg-amber-700 text-white"
                      onClick={() => shutdownMutation.mutate(true)}
                      data-testid="button-confirm-early-shutdown"
                    >
                      Continue
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* P7. Extensions */}
      {(status === "deactivated" || status === "window_ended" || extensions.length > 0) && (
        <div className="space-y-3 border-t border-gray-200 pt-4" data-testid="part-p7-extensions">
          <div className="border-b border-gray-100 pb-1.5">
            <h3 className="text-sm font-semibold text-[#1e3a5f]">P7. Extensions</h3>
            <p className="text-xs text-gray-500">Request an extension with a new risk assessment file if more time is needed</p>
          </div>

          {extensions.length > 0 && (
            <div className="border rounded-md overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 border-b text-gray-500">
                  <tr>
                    <th className="py-2 px-3 text-left">#</th>
                    <th className="py-2 px-3 text-left">NEW END (UTC)</th>
                    <th className="py-2 px-3 text-left">REASON</th>
                    <th className="py-2 px-3 text-left">STATUS</th>
                    <th className="py-2 px-3 text-left">REMARKS / ACTIONS</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {extensions.map((ext) => (
                    <tr key={ext.dpsuuid}>
                      <td className="py-2 px-3 font-medium">{ext.extensionNo}</td>
                      <td className="py-2 px-3">{formatPermitUtcDate(ext.newEndTime)}</td>
                      <td className="py-2 px-3 text-gray-700">{ext.reason}</td>
                      <td className="py-2 px-3 capitalize font-medium">{ext.status}</td>
                      <td className="py-2 px-3 space-y-1.5">
                        {ext.remarks && <div>{ext.remarks}</div>}
                        {ext.status === "waiting" && editableHere && isMaster && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 text-xs"
                            onClick={() => onWithdrawExtension(ext.dpsuuid)}
                          >
                            Withdraw
                          </Button>
                        )}
                        {ext.status === "waiting" && ext.canDecide && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Input
                              value={extDecideRemarks}
                              onChange={(e) => setExtDecideRemarks(e.target.value)}
                              placeholder="Remarks..."
                              className="h-7 text-xs w-40"
                            />
                            <Button
                              type="button"
                              size="sm"
                              className="h-7 text-xs bg-[#22a06b] text-white"
                              onClick={() => onDecideExtension(ext.dpsuuid, "approve", extDecideRemarks)}
                            >
                              Approve
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs text-red-700 border-red-200"
                              onClick={() => onDecideExtension(ext.dpsuuid, "reject", extDecideRemarks)}
                            >
                              Refuse
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {(status === "deactivated" || status === "window_ended") && editableHere && isMaster && !hasWaitingExt && (
            <div className="rounded-md border border-gray-200 bg-gray-50/50 p-3 space-y-3" data-testid="p7-extension-form">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs text-gray-600">New requested end time (UTC) *</Label>
                  <Input
                    type="datetime-local"
                    value={extEndLocal}
                    onChange={(e) => setExtEndLocal(e.target.value)}
                    className="text-xs bg-white"
                    data-testid="input-p7-new-end-time"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-gray-600">New Risk Assessment file *</Label>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={extFileRef}
                      type="file"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) uploadExtDocMutation.mutate(f);
                        e.target.value = "";
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs"
                      onClick={() => extFileRef.current?.click()}
                      disabled={uploadExtDocMutation.isPending}
                      data-testid="button-upload-ext-ra"
                    >
                      <Upload className="h-3.5 w-3.5 mr-1" />
                      Upload file
                    </Button>
                    {extensionDraftDocs.map((d) => (
                      <span key={d.id} className="inline-flex items-center gap-1 text-xs bg-white border rounded px-2 py-0.5">
                        <FileText className="h-3 w-3 text-blue-600" />
                        <span>{d.fileName}</span>
                        <button
                          type="button"
                          onClick={() => removeExtDocMutation.mutate(d.id)}
                          disabled={removeExtDocMutation.isPending}
                          className="ml-1 text-gray-400 hover:text-red-600"
                          title="Remove file"
                          data-testid={`button-remove-ext-doc-${d.id}`}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-gray-600">Reason for extension *</Label>
                <Textarea
                  value={extReason}
                  onChange={(e) => setExtReason(e.target.value)}
                  className="text-xs bg-white min-h-[54px]"
                  placeholder="Explain why the deactivation window needs to be extended..."
                  data-testid="textarea-p7-reason"
                />
              </div>
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  className="bg-[#1e3a5f] text-white"
                  disabled={!extEndLocal || !extReason.trim() || extensionDraftDocs.length === 0 || submitExtMutation.isPending}
                  onClick={() => submitExtMutation.mutate()}
                  data-testid="button-submit-extension"
                >
                  Request extension
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* P8. Job Completion and Reactivation */}
      {(status === "deactivated" || status === "window_ended" || Boolean(permit.reactivatedAt)) && (
        <div className="space-y-3 border-t border-gray-200 pt-4" data-testid="part-p8-reactivation">
          <div className="border-b border-gray-100 pb-1.5">
            <h3 className="text-sm font-semibold text-[#1e3a5f]">P8. Job Completion and Reactivation</h3>
            <p className="text-xs text-gray-500">Reported by Master or Chief Engineer once equipment is safely back in service</p>
          </div>

          {permit.reactivatedAt ? (
            <div className="rounded-md border border-green-200 bg-green-50/60 p-3 text-xs text-green-900 space-y-1">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 className="h-4 w-4 text-green-700" />
                <span>Equipment reactivated at {formatPermitUtcDate(permit.reactivatedAt)}</span>
              </div>
              <div>
                Master: <strong>{permit.reactivatedMasterName || "—"}</strong> · Chief Engineer:{" "}
                <strong>{permit.reactivatedCeName || "—"}</strong>
              </div>
            </div>
          ) : editableHere && (isMaster || isChiefEngineer) ? (
            <div className="rounded-md border border-gray-200 bg-gray-50/50 p-3 space-y-3" data-testid="p8-reactivation-form">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs text-gray-600">Reactivated at (UTC) *</Label>
                  <Input
                    type="datetime-local"
                    value={reactivatedAtLocal}
                    onChange={(e) => setReactivatedAtLocal(e.target.value)}
                    className="text-xs bg-white"
                    data-testid="input-p8-reactivated-at"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-gray-600">
                    {isMaster ? "Chief Engineer name *" : "Master name *"}
                  </Label>
                  <Input
                    value={otherOfficerName}
                    onChange={(e) => setOtherOfficerName(e.target.value)}
                    placeholder={isMaster ? "Enter Chief Engineer full name" : "Enter Master full name"}
                    className="text-xs bg-white"
                    data-testid="input-p8-other-officer"
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  className="bg-[#22a06b] hover:bg-[#1b8759] text-white"
                  disabled={!reactivatedAtLocal || !otherOfficerName.trim() || reactivateMutation.isPending}
                  onClick={() => reactivateMutation.mutate()}
                  data-testid="button-report-reactivation"
                >
                  <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
                  Report job completion and reactivation
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-xs text-gray-500">Only the Master or Chief Engineer can report job completion and reactivation.</p>
          )}
        </div>
      )}
    </div>
  );
}
