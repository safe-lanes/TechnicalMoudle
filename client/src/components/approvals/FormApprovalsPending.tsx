/**
 * Operation Dashboard > Pending Approvals: the Work Order form approvals the signed-in user can act on
 * (Type: Form Approval), with the waiting time. Shown above the work order list; nothing is shown when there are none.
 * Approve / Reject are done in the form itself, opened from the work order (the reviewer must see the form).
 */
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Eye } from "lucide-react";

interface RunningFormApproval {
  wofuuid: string; workOrderId: string; formId: string; formName: string; vesselId: string;
  canAct: boolean; overridden: boolean; waitingSince: string | null;
  workOrderNo?: string | null; component?: string | null; jobTitle?: string | null; dueDate?: string | null;
  // Work Order Batching: the server lists the approvals of one batch together, the Master first.
  batchRole?: string | null; batchMasterId?: string | null; batchMasterWouuid?: string | null; batchMasterNo?: string | null;
}

const dueText = (iso?: string | null) => { if (!iso) return "—"; const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }).replace(/ /g, "-"); };

function waited(since: string | null): { text: string; late: boolean } {
  if (!since) return { text: "—", late: false };
  const hours = Math.max(0, (Date.now() - new Date(since).getTime()) / 3600000);
  if (hours < 1) return { text: "less than 1 h", late: false };
  if (hours < 48) return { text: `${Math.floor(hours)} h`, late: hours >= 24 };
  return { text: `${Math.floor(hours / 24)} d`, late: true };
}

export default function FormApprovalsPending({ enabled = true }: { enabled?: boolean }) {
  const [, setLocation] = useLocation();
  const { data } = useQuery<RunningFormApproval[]>({
    queryKey: ["/technical/api/form-approvals/running"],
    enabled, retry: false,
    queryFn: async () => { const res = await fetch("/technical/api/form-approvals/running"); return res.ok ? res.json() : []; },
  });
  const mine = (data ?? []).filter((r) => r.canAct);
  if (mine.length === 0) return null;
  const open = (r: RunningFormApproval) => setLocation(`/pms/work-order/${r.workOrderId}`);
  // Same look as the Pending Approval grid below it (tester round 1, 8-Dec-2026): blue header, type badge, WO link.
  return <div className="border-b border-gray-200" data-testid="section-form-approvals-pending">
    <div className="px-4 py-2 text-[13px] font-medium text-[#212121]">{mine.length} form{mine.length === 1 ? "" : "s"} awaiting your approval</div>
    <table className="w-full text-left text-[13px]">
      <thead style={{ backgroundColor: "#52baf3" }} className="text-white"><tr className="h-11">
        <th className="px-4 font-semibold">Type</th><th className="px-4 font-semibold">WO No</th><th className="px-4 font-semibold">Component</th>
        <th className="px-4 font-semibold">Job Title</th><th className="px-4 font-semibold">Form</th><th className="px-4 font-semibold">Due Date</th>
        <th className="px-4 font-semibold">Waiting</th><th className="px-4 font-semibold">Actions</th>
      </tr></thead>
      <tbody className="divide-y bg-white">
        {mine.map((r, i) => { const w = waited(r.waitingSince);
          const firstOfBatch = !!r.batchMasterWouuid && (i === 0 || mine[i - 1].batchMasterWouuid !== r.batchMasterWouuid);
          const inBatch = mine.filter((x) => x.batchMasterWouuid && x.batchMasterWouuid === r.batchMasterWouuid).length;
          return [firstOfBatch && <tr key={`batch-${r.batchMasterWouuid}`} className="h-9 bg-indigo-50" data-testid={`row-form-approval-batch-${r.batchMasterNo}`}>
            <td colSpan={8} className="px-4 text-[12px] text-indigo-900">
              <span className="font-semibold">Batch of Master {r.batchMasterNo || "work order"}</span> — {inBatch} form {inBatch === 1 ? "copy" : "copies"} waiting.{" "}
              <button type="button" className="text-[#1976d2] hover:underline" onClick={() => setLocation(`/pms/work-order/${r.batchMasterId}`)} data-testid={`link-form-approval-batch-${r.batchMasterNo}`}>Open the Master to approve them together</button>
            </td>
          </tr>, <tr key={r.wofuuid} className="h-12 hover:bg-gray-50" data-testid={`row-form-approval-${r.formId}`}>
          <td className="px-4"><span className="inline-flex items-center rounded bg-indigo-100 px-2 py-0.5 text-xs font-medium text-indigo-800">Form Approval</span>
            {r.batchRole && <span className="ml-2 rounded border border-indigo-300 px-1.5 py-0.5 text-[10px] text-indigo-700">{r.batchRole === 'master' ? 'MASTER' : 'INHERITED'}</span>}
            {r.overridden && <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-[10px] text-red-700">Overridden</span>}</td>
          <td className="px-4"><button type="button" className="text-[#1976d2] hover:underline" onClick={() => open(r)} data-testid={`link-form-approval-wo-${r.formId}`}>{r.workOrderNo || "Open work order"}</button></td>
          <td className="px-4">{r.component || "—"}</td>
          <td className="px-4">{r.jobTitle || "—"}</td>
          <td className="px-4">{r.formName} <span className="text-gray-500">{r.formId}</span></td>
          <td className="px-4">{dueText(r.dueDate)}</td>
          <td className={`px-4 ${w.late ? "font-semibold text-amber-700" : ""}`}>{w.text}</td>
          <td className="px-4"><button type="button" title="Open work order to review the form" aria-label="Open work order" className="text-gray-600 hover:text-[#1976d2]" onClick={() => open(r)}><Eye className="h-4 w-4" /></button></td>
        </tr>]; })}
      </tbody>
    </table>
  </div>;
}
