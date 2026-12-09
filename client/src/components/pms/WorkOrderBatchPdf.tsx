// Work Order Batching (10-Dec-2026) — one PDF for the whole batch: a summary of the batch, then the full
// record of every work order (Part A job details, Part B completion record, spares, forms, uploads, approval).
// Built in the browser like the Work History export; the server only supplies the records.
import { useState } from "react";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { FileDown, Loader2 } from "lucide-react";

interface DocWorkOrder {
  role: "master" | "inherited"; workOrder: Record<string, unknown>;
  forms: Array<{ formId: string; formName: string; section: string; whenNeeded: string; state: string; approvalStatus: string }>;
  documents: Array<{ documentType: string; fileName: string }>;
}
interface BatchDocument { vesselName: string | null; generatedAt: string; master: DocWorkOrder; members: DocWorkOrder[] }

const text = (v: unknown): string => (v === null || v === undefined || v === "" ? "—" : String(v));
const dateTime = (v: unknown): string => {
  if (!v) return "—";
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return String(v);
  const p = (n: number) => String(n).padStart(2, "0");
  const hasTime = /T\d{2}:\d{2}/.test(String(v)) && !/T00:00:00/.test(String(v));
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}${hasTime ? ` ${p(d.getHours())}:${p(d.getMinutes())}` : ""}`;
};
const LEVELS: Record<string, string> = {
  office_approval: "Office Approval Before Starting Work", attach_before_start: "Attach Before Starting Work",
  attach_before_submit: "Attach Before Submitting Work", optional: "Optional",
};
const DOC_TYPES: Record<string, string> = { riskAssessment: "Risk Assessment", safetyChecklist: "Safety Checklist", operationalForm: "Operational Form", other: "Work carried out" };

const partA = (w: Record<string, unknown>): Array<[string, string]> => [
  ["Work Order No", text(w.workOrderNo)], ["Job Title", text(w.jobTitle)],
  ["Component", `${text(w.component)} (${text(w.componentCode)})`], ["Department", text(w.department)],
  ["Maintenance Basis", text(w.maintenanceBasis)], ["Frequency", `${text(w.frequencyValue)} ${w.frequencyUnit ? String(w.frequencyUnit) : ""}`.trim()],
  ["Task Type", text(w.taskType ?? w.maintenanceType)], ["Assigned To (Rank)", text(w.assignedTo)],
  ["Approver (Rank)", text(w.approver)], ["Job Priority", text(w.jobPriority)],
  ["Criticality", text(w.criticality)], ["Class Related", text(w.classRelated)],
  ["Due Date", dateTime(w.nextDueDate ?? w.dueDate)], ["Next Due Reading", text(w.nextDueReading)],
  ["Brief Work Description", text(w.briefWorkDescription)],
];
const partB = (w: Record<string, unknown>): Array<[string, string]> => [
  ["Status", `${text(w.status)}${w.wasRejected ? " (rejected, in rework)" : ""}`],
  ["Risk Assessment Completed", text(w.riskAssessmentStatus)], ["Safety Checklists Completed", text(w.safetyChecklistsStatus)], ["Operational Forms Completed", text(w.operationalFormsStatus)],
  ["Start Date / Time", dateTime(w.startDateTime)], ["Completion Date / Time", dateTime(w.completionDateTime ?? w.dateCompleted)],
  ["Performed By", text(w.performedBy ?? w.executionAssignedTo)],
  ["No of Persons", text(w.noOfPersons)], ["Total Time Taken (Hours)", text(w.totalTimeHours)], ["Manhours", text(w.manhours)],
  ["Work Carried Out", text(w.workCarriedOut)], ["Job Experience / Notes", text(w.jobExperienceNotes)],
  ["WO Completion RH", text(w.woCompletionRh)], ["Current Reading", text(w.runningHours ?? w.currentReading)], ["Current Reading Date", dateTime(w.currentReadingDate)],
  ["Submitted On", dateTime(w.submittedDate)], ["Approved On", dateTime(w.approvalDate)],
  ["Approval Remarks", text(w.ceApprovalRemarks)], ["Skipped Cycles Justification", text(w.skippedCyclesJustification)],
  ["Rejection Comments", text(w.rejectionComments)], ["Office Reviewer Comments", text(w.reviewerComments)], ["Remarks", text(w.remarks)],
];
const spares = (w: Record<string, unknown>): string[][] => {
  const list = Array.isArray(w.consumedSpareParts) ? (w.consumedSpareParts as Array<Record<string, unknown>>) : [];
  return list.filter((l) => l && (l.partCode || l.partNo)).map((l) => [text(l.partCode ?? l.partNo), text(l.description), text(l.quantityConsumed), text(l.location), text(l.comments)]);
};

/** Builds and downloads the PDF of a batch. Throws with a plain message when the work order is not in a batch. */
export async function downloadBatchPdf(workOrderId: string): Promise<void> {
  const body = await (await apiRequest("GET", `/technical/api/work-order-batches/document/${encodeURIComponent(workOrderId)}`)).json();
  const data: BatchDocument | null = body?.document ?? null;
  if (!data) throw new Error("This work order is not in a batch.");
  const { default: jsPDF } = await import("jspdf");
  const { default: autoTable } = await import("jspdf-autotable");
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const all = [data.master, ...data.members];
  const masterNo = text(data.master.workOrder.workOrderNo);
  const left = 14; const width = 182; const HEAD: [number, number, number] = [31, 78, 121];
  const lastY = () => ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 20);
  const heading = (t: string, y: number, size = 11) => { doc.setFont("helvetica", "bold"); doc.setFontSize(size); doc.setTextColor(31, 78, 121); doc.text(t, left, y); doc.setTextColor(0, 0, 0); doc.setFont("helvetica", "normal"); };
  const keyValues = (rows: Array<[string, string]>, startY: number) => autoTable(doc, {
    startY, body: rows, theme: "grid", margin: { left, right: 14 }, styles: { fontSize: 8, cellPadding: 1.4, overflow: "linebreak", valign: "top" },
    columnStyles: { 0: { cellWidth: 52, fontStyle: "bold", fillColor: [243, 246, 250] }, 1: { cellWidth: width - 52 } },
  });
  const table = (head: string[], rows: string[][], startY: number) => autoTable(doc, {
    startY, head: [head], body: rows, theme: "grid", margin: { left, right: 14 }, styles: { fontSize: 8, cellPadding: 1.4, overflow: "linebreak", valign: "top" },
    headStyles: { fillColor: HEAD, textColor: 255, fontStyle: "bold" },
  });

  // ── page 1: the batch ──
  heading("Work Order Batch", 16, 16);
  doc.setFontSize(9);
  doc.text(`Master work order: ${masterNo}`, left, 23);
  doc.text(`Vessel: ${text(data.vesselName)}     Work orders in the batch: ${all.length}     Printed: ${dateTime(data.generatedAt)}`, left, 28);
  heading("Completion details entered on the Master", 37);
  const m = data.master.workOrder;
  keyValues([
    ["Start Date / Time", dateTime(m.startDateTime)], ["Completion Date / Time", dateTime(m.completionDateTime ?? m.dateCompleted)],
    ["Performed By", text(m.performedBy ?? m.executionAssignedTo)], ["No of Persons / Time / Manhours", `${text(m.noOfPersons)} / ${text(m.totalTimeHours)} h / ${text(m.manhours)}`],
    ["Work Carried Out", text(m.workCarriedOut)],
  ], 40);
  heading("Work orders of the batch", lastY() + 9);
  table(["", "Work Order No", "Component", "Job Title", "Basis", "Status", "Notes"],
    all.map((x) => [x.role === "master" ? "MASTER" : "INHERITED", text(x.workOrder.workOrderNo), text(x.workOrder.component), text(x.workOrder.jobTitle), text(x.workOrder.maintenanceBasis),
      `${text(x.workOrder.status)}${x.workOrder.wasRejected ? " (rejected)" : ""}`, text(x.workOrder.jobExperienceNotes)]), lastY() + 12);
  doc.setFontSize(7.5); doc.setTextColor(90, 90, 90);
  doc.text("Persons, total time and manhours are recorded on the Master; they are 0 on the Inherited work orders.", left, lastY() + 6);
  doc.setTextColor(0, 0, 0);

  // ── one section per work order: the full record ──
  for (const x of all) {
    doc.addPage();
    const w = x.workOrder;
    heading(`${x.role === "master" ? "MASTER" : "INHERITED"}  ${text(w.workOrderNo)}`, 16, 13);
    doc.setFontSize(9); doc.text(`${text(w.component)} — ${text(w.jobTitle)}${x.role === "inherited" ? `     Completed together with Master ${masterNo}` : ""}`, left, 22);
    heading("Part A - Job Details", 30); keyValues(partA(w), 33);
    heading("Part B - Work Completion Record", lastY() + 9); keyValues(partB(w), lastY() + 12);
    heading("Spares Consumed", lastY() + 9);
    const sp = spares(w);
    table(["Part", "Description", "Qty", "Location", "Comments"], sp.length ? sp : [["—", "No spares consumed", "", "", ""]], lastY() + 12);
    heading("Forms", lastY() + 9);
    table(["Form ID", "Form", "Section", "When needed", "State", "Office approval"],
      x.forms.length ? x.forms.map((f) => [f.formId, f.formName, f.section === "safety" ? "Safety" : "Operational", LEVELS[f.whenNeeded] ?? f.whenNeeded, f.state, f.approvalStatus === "none" ? "—" : f.approvalStatus])
        : [["—", "No forms on this work order", "", "", "", ""]], lastY() + 12);
    heading("Uploaded Files", lastY() + 9);
    table(["Type", "File"], x.documents.length ? x.documents.map((d) => [DOC_TYPES[d.documentType] ?? d.documentType, d.fileName]) : [["—", "No files uploaded"]], lastY() + 12);
  }
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFontSize(7.5); doc.setTextColor(120, 120, 120); doc.text(`Batch of Master ${masterNo}     Page ${i} of ${pages}`, left, 290); }
  doc.save(`Batch_${masterNo.replace(/[^A-Za-z0-9._-]+/g, "_")}.pdf`);
}

export function BatchPdfButton({ workOrderId, className = "" }: { workOrderId: string; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setError(null);
    try { await downloadBatchPdf(workOrderId); }
    catch (e) { setError(e instanceof Error ? e.message.replace(/^\d{3}:\s*/, "") : "The PDF could not be made."); }
    finally { setBusy(false); }
  };
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <Button type="button" variant="outline" size="sm" onClick={run} disabled={busy} title="One PDF for the whole batch: a summary, then the full record of every work order" data-testid="button-batch-pdf">
        {busy ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <FileDown className="h-4 w-4 mr-1" />}Batch PDF
      </Button>
      {error && <span className="text-xs text-red-700" data-testid="text-batch-pdf-error">{error}</span>}
    </span>
  );
}
