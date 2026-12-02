/**
 * Operation Dashboard > Pending Approvals: the Work Order form approvals the signed-in user can act on
 * (Type: Form Approval), with the waiting time. Shown above the work order list; nothing is shown when there are none.
 * Approve / Reject are done in the form itself, opened from the work order (the reviewer must see the form).
 */
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";

interface RunningFormApproval {
  wofuuid: string; workOrderId: string; formId: string; formName: string; vesselId: string;
  canAct: boolean; overridden: boolean; waitingSince: string | null;
}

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
  return <div className="border-b border-gray-200" data-testid="section-form-approvals-pending">
    <div className="px-4 py-2 text-[13px] font-medium text-[#212121]">{mine.length} form{mine.length === 1 ? "" : "s"} awaiting your approval</div>
    <table className="w-full text-left text-xs">
      <thead className="bg-gray-50 uppercase tracking-wide text-gray-500"><tr>
        <th className="px-4 py-2">Type</th><th className="px-4 py-2">Form</th><th className="px-4 py-2">Waiting</th><th className="px-4 py-2">Action</th>
      </tr></thead>
      <tbody className="divide-y">
        {mine.map((r) => { const w = waited(r.waitingSince); return <tr key={r.wofuuid} data-testid={`row-form-approval-${r.formId}`}>
          <td className="px-4 py-2">Form Approval{r.overridden && <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-[10px] text-red-700">Overridden</span>}</td>
          <td className="px-4 py-2">{r.formName} <span className="text-gray-500">{r.formId}</span></td>
          <td className={`px-4 py-2 ${w.late ? "font-semibold text-amber-700" : ""}`}>{w.text}</td>
          <td className="px-4 py-2"><Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setLocation(`/pms/work-order/${r.workOrderId}`)}>Open WO</Button></td>
        </tr>; })}
      </tbody>
    </table>
  </div>;
}
