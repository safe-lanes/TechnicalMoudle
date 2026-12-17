import { formatPermitUtcDate } from "@shared/deactivationPermit";

/**
 * Append Part P (Critical Equipment Deactivation Permit) to a jsPDF Work Order document.
 * Called ONLY when the Work Order has a permit or waiver — a Work Order without a permit
 * or waiver is left 100% unchanged!
 */
export function appendPartPToWorkOrderPdf(
  doc: any,
  autoTable: any,
  permitCtx: {
    permit?: {
      permitNo: string;
      status: string;
      windowFrom?: string | null;
      windowTo?: string | null;
      approvedEndTime?: string | null;
      shutdownAt?: string | null;
      shutdownByName?: string | null;
      shutdownByPosition?: string | null;
      reactivatedAt?: string | null;
      reactivatedMasterName?: string | null;
      reactivatedCeName?: string | null;
    } | null;
    equipment?: { componentName?: string; componentCode?: string };
    submissions?: Array<{
      dpsuuid: string;
      submissionNo: number;
      kind: string;
      submittedAt: string;
      submittedByName?: string | null;
      submittedByPosition?: string | null;
    }>;
    officeActions?: Array<{
      submissionUuid?: string | null;
      action: string;
      remarks?: string | null;
      actedAt: string;
      actorName?: string | null;
    }>;
    extensions?: Array<{
      extensionNo: number;
      newEndTime: string | null;
      reason: string;
      status: string;
      remarks: string | null;
    }>;
    waiver?: {
      reason: string;
      status: string;
      requestedAt: string;
      requestedByName?: string | null;
      decisionRemarks?: string | null;
      decidedByName?: string | null;
      decidedAt?: string | null;
    } | null;
    waiverHistory?: Array<{
      reason: string;
      status: string;
      requestedAt: string;
      decisionRemarks?: string | null;
      decidedByName?: string | null;
      decidedAt?: string | null;
    }>;
  } | null,
): boolean {
  if (!permitCtx) return false;
  const hasPermit = Boolean(permitCtx.permit);
  const hasWaiver = Boolean(permitCtx.waiver || (permitCtx.waiverHistory && permitCtx.waiverHistory.length > 0));
  if (!hasPermit && !hasWaiver) return false;

  doc.addPage();
  let y = 16;
  doc.setFontSize(13);
  doc.setTextColor(30, 58, 95);
  doc.text("Part P — Critical Equipment Deactivation Permit", 14, y);
  y += 6;
  doc.setTextColor(0, 0, 0);

  if (permitCtx.permit) {
    const p = permitCtx.permit;
    autoTable(doc, {
      startY: y,
      head: [["Field", "Value"]],
      body: [
        ["Permit No", p.permitNo],
        ["Status", p.status],
        ["Equipment", `${permitCtx.equipment?.componentName || ""} (${permitCtx.equipment?.componentCode || ""})`],
        ["Approved Window (UTC)", `${formatPermitUtcDate(p.windowFrom)} → ${formatPermitUtcDate(p.approvedEndTime || p.windowTo)}`],
        [
          "Equipment Shutdown (UTC)",
          p.shutdownAt
            ? `${formatPermitUtcDate(p.shutdownAt)} by ${p.shutdownByName || "Crew"}${p.shutdownByPosition ? ` (${p.shutdownByPosition})` : ""}`
            : "Not recorded",
        ],
        [
          "Equipment Reactivation (UTC)",
          p.reactivatedAt
            ? `${formatPermitUtcDate(p.reactivatedAt)} — Master: ${p.reactivatedMasterName || "—"}, CE: ${p.reactivatedCeName || "—"}`
            : "Not recorded",
        ],
      ],
      styles: { fontSize: 8 },
      headStyles: { fillColor: [30, 58, 95] },
    });
    y = (doc.lastAutoTable?.finalY ?? y) + 8;

    const permitSubs = (permitCtx.submissions ?? []).filter((s) => s.kind === "permit");
    if (permitSubs.length > 0) {
      doc.setFontSize(10);
      doc.text("Permit Versions & Office Decisions", 14, y);
      y += 4;
      autoTable(doc, {
        startY: y,
        head: [["Version", "Submitted (UTC)", "Submitted By", "Decision", "Office Remarks"]],
        body: permitSubs.map((s) => {
          const acts = (permitCtx.officeActions ?? []).filter((a) => a.submissionUuid === s.dpsuuid);
          const final =
            acts.find((a) => a.action === "cancelled") ??
            acts.find((a) => a.action === "approved" || a.action === "returned" || a.action === "withdrawn");
          return [
            `v${s.submissionNo}`,
            formatPermitUtcDate(s.submittedAt),
            `${s.submittedByName || "Master"}${s.submittedByPosition ? `, ${s.submittedByPosition}` : ""}`,
            final ? final.action : "waiting",
            final?.remarks ? `${final.remarks}${final.actorName ? ` (${final.actorName})` : ""}` : "—",
          ];
        }),
        styles: { fontSize: 8 },
        headStyles: { fillColor: [82, 186, 243] },
      });
      y = (doc.lastAutoTable?.finalY ?? y) + 8;
    }

    const exts = permitCtx.extensions ?? [];
    if (exts.length > 0) {
      doc.setFontSize(10);
      doc.text("Extensions", 14, y);
      y += 4;
      autoTable(doc, {
        startY: y,
        head: [["#", "New End (UTC)", "Reason", "Status", "Office Remarks"]],
        body: exts.map((e) => [
          String(e.extensionNo),
          formatPermitUtcDate(e.newEndTime),
          e.reason,
          e.status,
          e.remarks || "—",
        ]),
        styles: { fontSize: 8 },
        headStyles: { fillColor: [82, 186, 243] },
      });
      y = (doc.lastAutoTable?.finalY ?? y) + 8;
    }
  }

  const waivers = permitCtx.waiverHistory && permitCtx.waiverHistory.length > 0
    ? permitCtx.waiverHistory
    : permitCtx.waiver
      ? [permitCtx.waiver]
      : [];
  if (waivers.length > 0) {
    doc.setFontSize(10);
    doc.text("Waiver Requests & Decisions", 14, y);
    y += 4;
    autoTable(doc, {
      startY: y,
      head: [["Requested (UTC)", "Reason", "Status", "Office Remarks"]],
      body: waivers.map((w) => [
        formatPermitUtcDate(w.requestedAt),
        w.reason,
        w.status,
        w.decisionRemarks ? `${w.decisionRemarks}${w.decidedByName ? ` (${w.decidedByName})` : ""}` : "—",
      ]),
      styles: { fontSize: 8 },
      headStyles: { fillColor: [82, 186, 243] },
    });
  }

  return true;
}
