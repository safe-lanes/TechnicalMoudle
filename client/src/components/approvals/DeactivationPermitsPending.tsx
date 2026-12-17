import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Eye } from "lucide-react";
import { useDeactivationPermitSettings } from "@/hooks/useDeactivationPermitSettings";

interface PendingDeactivationItem {
  subjectRef: string;
  requestUuid: string;
  type: "Permit" | "Extension" | "Link" | "Waiver";
  permitNo: string | null;
  workOrderId: string;
  workOrderNo: string;
  vesselId: string;
  vesselName: string;
  component: string;
  jobTitle: string;
  waitingSince: string;
  canAct: boolean;
}

function waited(since: string | null): { text: string; late: boolean } {
  if (!since) return { text: "—", late: false };
  const hours = Math.max(0, (Date.now() - new Date(since).getTime()) / 3600000);
  if (hours < 1) return { text: "less than 1 h", late: false };
  if (hours < 48) return { text: `${Math.floor(hours)} h`, late: hours >= 24 };
  return { text: `${Math.floor(hours / 24)} d`, late: true };
}

export default function DeactivationPermitsPending({ enabled = true }: { enabled?: boolean }) {
  const [, setLocation] = useLocation();
  const { data: settings } = useDeactivationPermitSettings();
  const { data } = useQuery<PendingDeactivationItem[]>({
    queryKey: ["/technical/api/deactivation-permits/pending"],
    enabled: Boolean(enabled && settings?.enabled),
    retry: false,
    queryFn: async () => {
      const res = await fetch("/technical/api/deactivation-permits/pending");
      return res.ok ? res.json() : [];
    },
  });

  const mine = (data ?? []).filter((r) => r.canAct);
  if (!settings?.enabled || mine.length === 0) return null;

  return (
    <div className="border-b border-gray-200" data-testid="section-deactivation-permits-pending">
      <div className="px-4 py-2 text-[13px] font-medium text-[#212121]">
        {mine.length} deactivation permit item{mine.length === 1 ? "" : "s"} awaiting your approval
      </div>
      <table className="w-full text-left text-[13px]">
        <thead style={{ backgroundColor: "#52baf3" }} className="text-white">
          <tr className="h-11">
            <th className="px-4 font-semibold">Type</th>
            <th className="px-4 font-semibold">Vessel</th>
            <th className="px-4 font-semibold">Permit / WO</th>
            <th className="px-4 font-semibold">Component</th>
            <th className="px-4 font-semibold">Job Title</th>
            <th className="px-4 font-semibold">Waiting</th>
            <th className="px-4 font-semibold">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y bg-white">
          {mine.map((r) => {
            const w = waited(r.waitingSince);
            return (
              <tr key={r.subjectRef} className="h-12 hover:bg-gray-50" data-testid={`row-dp-pending-${r.subjectRef}`}>
                <td className="px-4">
                  <span className="inline-flex items-center rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">
                    Deactivation {r.type}
                  </span>
                </td>
                <td className="px-4">{r.vesselName}</td>
                <td className="px-4">
                  <button
                    type="button"
                    className="text-[#1976d2] hover:underline"
                    onClick={() => setLocation(`/pms/work-order/${r.workOrderId}`)}
                  >
                    {r.permitNo ? `${r.permitNo} (${r.workOrderNo})` : r.workOrderNo || "Open work order"}
                  </button>
                </td>
                <td className="px-4">{r.component || "—"}</td>
                <td className="px-4">{r.jobTitle || "—"}</td>
                <td className={`px-4 ${w.late ? "font-semibold text-amber-700" : ""}`}>{w.text}</td>
                <td className="px-4">
                  <button
                    type="button"
                    title="Open work order to review"
                    aria-label="Open work order"
                    className="text-gray-600 hover:text-[#1976d2]"
                    onClick={() => setLocation(`/pms/work-order/${r.workOrderId}`)}
                  >
                    <Eye className="h-4 w-4" />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
