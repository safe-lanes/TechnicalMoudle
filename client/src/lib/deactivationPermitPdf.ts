import { formatPermitUtcDate } from "@shared/deactivationPermit";

export interface PdfPermitEntry {
  permit: {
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
    closedUnusedAt?: string | null;
    closedUnusedByName?: string | null;
  };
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
}

/**
 * Append Part P (Critical Equipment Deactivation Permit) to a jsPDF Work Order document.
 * Called ONLY when the Work Order has at least one permit (open or finished) or waiver —
 * a Work Order without a permit or waiver is left 100% unchanged!
 */
export function appendPartPToWorkOrderPdf(
  doc: any,
  autoTable: any,
  permitCtx: {
    permits?: PdfPermitEntry[];
    permit?: PdfPermitEntry["permit"] | null;
    equipment?: { componentName?: string; componentCode?: string };
    submissions?: PdfPermitEntry["submissions"];
    officeActions?: PdfPermitEntry["officeActions"];
    extensions?: PdfPermitEntry["extensions"];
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

  // Point 9: Print ALL permits (oldest first), including finished ones
  const permitList: PdfPermitEntry[] =
    Array.isArray(permitCtx.permits) && permitCtx.permits.length > 0
      ? permitCtx.permits
      : permitCtx.permit
        ? [
            {
              permit: permitCtx.permit,
              submissions: permitCtx.submissions,
              officeActions: permitCtx.officeActions,
              extensions: permitCtx.extensions,
            },
          ]
        : [];

  const hasPermit = permitList.length > 0;
  const hasWaiver = Boolean(permitCtx.waiver || (permitCtx.waiverHistory && permitCtx.waiverHistory.length > 0));
  if (!hasPermit && !hasWaiver) return false;

  doc.addPage();
  let y = 16;
  doc.setFontSize(13);
  doc.setTextColor(30, 58, 95);
  doc.text("Part P — Critical Equipment Deactivation Permit", 14, y);
  y += 7;
  doc.setTextColor(0, 0, 0);

  for (let idx = 0; idx < permitList.length; idx++) {
    const entry = permitList[idx];
    const p = entry.permit;
    if (idx > 0) {
      if (y > 240) {
        doc.addPage();
        y = 16;
      } else {
        y += 4;
      }
    }

    doc.setFontSize(11);
    doc.setTextColor(30, 58, 95);
    doc.text(`Permit ${p.permitNo} (${p.status})`, 14, y);
    y += 4;
    doc.setTextColor(0, 0, 0);

    const summaryRows: string[][] = [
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
    ];
    if (p.closedUnusedAt) {
      summaryRows.push([
        "Closed as Not Used (UTC)",
        `${formatPermitUtcDate(p.closedUnusedAt)}${p.closedUnusedByName ? ` by ${p.closedUnusedByName}` : ""}`,
      ]);
    }

    autoTable(doc, {
      startY: y,
      head: [["Field", "Value"]],
      body: summaryRows,
      styles: { fontSize: 8 },
      headStyles: { fillColor: [30, 58, 95] },
    });
    y = (doc.lastAutoTable?.finalY ?? y) + 7;

    const permitSubs = (entry.submissions ?? []).filter((s) => s.kind === "permit");
    if (permitSubs.length > 0) {
      doc.setFontSize(10);
      doc.text("Permit Versions & Office Decisions", 14, y);
      y += 4;
      autoTable(doc, {
        startY: y,
        head: [["Version", "Submitted (UTC)", "Submitted By", "Decision", "Office Remarks"]],
        body: permitSubs.map((s) => {
          const acts = (entry.officeActions ?? []).filter((a) => a.submissionUuid === s.dpsuuid);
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
      y = (doc.lastAutoTable?.finalY ?? y) + 7;
    }

    const exts = entry.extensions ?? [];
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
      y = (doc.lastAutoTable?.finalY ?? y) + 7;
    }
  }

  const waivers =
    permitCtx.waiverHistory && permitCtx.waiverHistory.length > 0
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
