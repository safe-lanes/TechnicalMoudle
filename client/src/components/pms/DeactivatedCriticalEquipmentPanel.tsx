import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { AlertTriangle, ShieldAlert } from "lucide-react";
import { formatPermitUtcDate } from "@shared/deactivationPermit";
import { useDeactivationPermitSettings } from "@/hooks/useDeactivationPermitSettings";

interface DeactivatedRow {
  permitUuid: string;
  permitNo: string;
  vesselId: string;
  vesselName: string;
  equipmentName: string;
  equipmentCode: string;
  workOrders: Array<{ workOrderId: string; workOrderNo: string }>;
  windowFrom: string | null;
  approvedEndTime: string | null;
  shutdownAt: string;
  timeLeftMinutes: number | null;
  extensionStatus: "none" | "waiting" | "approved" | "refused";
  lastSyncAt: string | null;
}

interface DashboardSummary {
  enabled: boolean;
  isShip: boolean;
  deactivated: DeactivatedRow[];
  counts: {
    alreadyOutOfServiceUnplannedCritical: number;
    waiversApproved: number;
    waiversWaiting: number;
  };
}

function formatTimeLeft(mins: number | null, isShip: boolean): { text: string; overdue: boolean } {
  if (mins === null) return { text: "—", overdue: false };
  if (mins >= 0) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return { text: h > 0 ? `${h}h ${m}m left` : `${m}m left`, overdue: false };
  }
  const abs = Math.abs(mins);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return {
    text: isShip ? `Overdue by ${h}h ${m}m` : `Window ended ${h}h ${m}m ago`,
    overdue: true,
  };
}

export default function DeactivatedCriticalEquipmentPanel() {
  const [, setLocation] = useLocation();
  const { data: settings } = useDeactivationPermitSettings();
  const { data } = useQuery<DashboardSummary>({
    queryKey: ["/technical/api/deactivation-permits/dashboard"],
    enabled: Boolean(settings?.enabled),
    retry: false,
    queryFn: async () => {
      const res = await fetch("/technical/api/deactivation-permits/dashboard");
      return res.ok ? res.json() : { enabled: false, isShip: false, deactivated: [], counts: { alreadyOutOfServiceUnplannedCritical: 0, waiversApproved: 0, waiversWaiting: 0 } };
    },
  });

  if (!settings?.enabled || !data?.enabled) return null;

  return (
    <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden" data-testid="panel-deactivated-critical-equipment">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-gray-200 bg-gray-50/70">
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-[#1e3a5f]" />
          <h3 className="text-sm font-semibold text-[#1e3a5f]">Deactivated critical equipment</h3>
          <span className="text-xs rounded-full bg-blue-50 text-blue-800 px-2 py-0.5 font-medium">
            {data.deactivated.length} active
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="rounded border border-gray-200 bg-white px-2.5 py-1 text-gray-700" data-testid="count-already-oos">
            Already out of service (Unplanned critical): <strong>{data.counts.alreadyOutOfServiceUnplannedCritical}</strong>
          </span>
          <span className="rounded border border-green-200 bg-green-50 px-2.5 py-1 text-green-800" data-testid="count-waivers-approved">
            Approved waivers: <strong>{data.counts.waiversApproved}</strong>
          </span>
          <span className="rounded border border-amber-200 bg-amber-50 px-2.5 py-1 text-amber-800" data-testid="count-waivers-waiting">
            Waivers waiting: <strong>{data.counts.waiversWaiting}</strong>
          </span>
        </div>
      </div>

      {data.deactivated.length === 0 ? (
        <div className="px-4 py-4 text-xs text-gray-500">No critical equipment is currently deactivated under a permit.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-gray-50 border-b text-gray-600">
              <tr className="h-9">
                <th className="px-3 font-semibold">Vessel</th>
                <th className="px-3 font-semibold">Equipment</th>
                <th className="px-3 font-semibold">Permit No</th>
                <th className="px-3 font-semibold">Work Orders</th>
                <th className="px-3 font-semibold">Approved Window (UTC)</th>
                <th className="px-3 font-semibold">Time Left / Status</th>
                <th className="px-3 font-semibold">Extension</th>
                <th className="px-3 font-semibold">Last Sync (UTC)</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.deactivated.map((row) => {
                const tl = formatTimeLeft(row.timeLeftMinutes, data.isShip);
                return (
                  <tr key={row.permitUuid} className="h-10 hover:bg-gray-50">
                    <td className="px-3 font-medium text-gray-800">{row.vesselName}</td>
                    <td className="px-3">
                      {row.equipmentName} {row.equipmentCode ? `(${row.equipmentCode})` : ""}
                    </td>
                    <td className="px-3 font-mono font-semibold text-[#1e3a5f]">{row.permitNo}</td>
                    <td className="px-3">
                      <div className="flex flex-wrap gap-1.5">
                        {row.workOrders.map((w) => (
                          <button
                            key={w.workOrderId}
                            type="button"
                            className="text-[#1976d2] hover:underline font-mono"
                            onClick={() => setLocation(`/pms/work-order/${w.workOrderId}`)}
                          >
                            {w.workOrderNo}
                          </button>
                        ))}
                      </div>
                    </td>
                    <td className="px-3 text-gray-600">
                      {formatPermitUtcDate(row.windowFrom)} → {formatPermitUtcDate(row.approvedEndTime)}
                    </td>
                    <td className={`px-3 font-medium ${tl.overdue ? "text-red-700" : "text-green-700"}`}>
                      <span className="inline-flex items-center gap-1">
                        {tl.overdue && <AlertTriangle className="h-3.5 w-3.5" />}
                        {tl.text}
                      </span>
                    </td>
                    <td className="px-3 capitalize text-gray-700">{row.extensionStatus}</td>
                    <td className="px-3 text-gray-500">{row.lastSyncAt ? formatPermitUtcDate(row.lastSyncAt) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
