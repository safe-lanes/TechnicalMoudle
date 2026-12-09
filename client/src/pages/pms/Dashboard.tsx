import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import FormApprovalsPending from "@/components/approvals/FormApprovalsPending";
import { BatchPendingStrip } from "@/components/pms/WorkOrderBatchDecision";
import { useLocation } from "wouter";
import { useQuery, useQueries, useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { useVessel } from "@/contexts/VesselContext";
import { useUIRole } from "@/contexts/UIRoleContext";
import { useAuth } from "@/contexts/AuthContext";
import { useResolvedUserName } from "@/hooks/useResolvedUserName";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, invalidateByUrlPrefix } from "@/lib/queryClient";
import {
  CheckCircle,
  XCircle,
  Eye,
  ClipboardList,
  Pencil,
  RefreshCw,
  Download,
  TrendingUp,
  TrendingDown,
  LayoutGrid,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Loader2,
  Filter,
  BarChart3,
  Info
} from "lucide-react";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, PieChart, Pie, Cell, Legend, BarChart, Bar } from "recharts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip as UITooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { WorkOrder, ChangeRequest } from "@shared/schema";
import { getEffectiveStatus } from "@shared/utils/workOrderFilters";
import WOAgGridTable from "@/components/WOAgGridTable";
import type { ColDef, SelectionChangedEvent } from "ag-grid-community";
import {
  WoStatusBadgeCell,
  WoCriticalityBadgeCell,
  WoActionButton,
} from "@/components/wo/woCellRenderers";
import { RejectionHistoryBadge } from "@/components/wo/RejectionHistoryBadge";
import { useVessels } from "@/hooks/useVessels";
import { useLocalApprovers } from "@/hooks/useExternalMasterData";
import { PeriodFilter, type PeriodFilterValue, periodFilterToDateRange, getPeriodLabel } from "@/components/filters/PeriodFilter";
import { SemiCircleGauge } from "@/components/SemiCircleGauge";
import { ComplianceAnomalyPanel } from "./ComplianceAnomalyPanel";
import { WorkOrdersListModal } from "./WorkOrdersListModal";
import { SparesListModal } from "./SparesListModal";
import ApproveRejectModal from "@/pages/change-requests/ApproveRejectModal";
import WorkOrderForm from "@/components/WorkOrderForm";
import { pdfReportGenerator } from "@/lib/pdfReportGenerator";
import type { TableColumn } from "@/lib/pdfReportGenerator";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { useApprovalChain, resolveCanAct, ApprovalNotStartedNote, ApprovalChainProgress } from "@/components/approvals/ApprovalChainProgress";
import { ApprovalProcessSection, useChangeRequestApprovalProcess, useWorkOrderApprovalProcess } from "@/components/approvals/ApprovalProcessSection";
import { OfficeReviewProgress, useWorkOrderOfficeReview } from "@/components/approvals/OfficeReviewProgress";
import { anyLevelMatches } from "@shared/approvals/level";
import { useApprovalScopeConfig } from "@/hooks/useApprovalScopeConfig";

interface Spare {
  id: number;
  partNumber: string;
  partName: string;
  partCode?: string;
  rob: number;
  min: number;
  critical: string;
  componentName?: string;
  vesselId?: string;
}

interface StoresItem {
  id: number;
  itemCode: string;
  itemName: string;
  rob: number;
  min: number;
  itemType: string;
}

interface Component {
  id: string;
  code: string;
  name: string;
  parentId?: string;
  isActive?: boolean;
}

interface RHParentComponent {
  id: string;
  componentCode: string;
  name: string;
  runningHours: string | number | null;
  currentCumulativeRH: string | number | null;
  rhCounterType: string | null;
  lastUpdated: string | null;
  inheritedCount: number;
}

interface SparesHistoryItem {
  id: number;
  timestampUTC: string;
  vesselId: string;
  eventType: string;
  qtyChange: number;
  partName: string;
}

type EnrichedWorkOrder = WorkOrder & { computedStatus?: string; criticality?: string; jobPriority?: string; plannedDate?: string | null };

type SortField = 'vessel' | 'overduePercent' | 'outstandingPercent' | 'compliancePercent' | 'lowStockItems' | 'overdueCount';
type SortDir = 'asc' | 'desc';

interface VesselKPI {
  vesselId: string;
  vesselName: string;
  overduePercent: number;
  outstandingPercent: number;
  compliancePercent: number;
  lowStockItems: number;
  overdueCount: number;
  totalWOs: number;
  totalPlanned: number;
  completedPlanned: number;
}

function getFleetStatus(overduePercent: number): { label: string; color: string; bgColor: string } {
  if (overduePercent > 40) return { label: 'Critical', color: 'text-red-700', bgColor: 'bg-red-100 border-red-300' };
  if (overduePercent >= 20) return { label: 'At Risk', color: 'text-amber-700', bgColor: 'bg-amber-100 border-amber-300' };
  return { label: 'Good', color: 'text-green-700', bgColor: 'bg-green-100 border-green-300' };
}

function getBarColor(value: number, invert: boolean = false): string {
  if (invert) {
    if (value >= 80) return 'bg-green-500';
    if (value >= 50) return 'bg-amber-500';
    return 'bg-red-500';
  }
  if (value > 40) return 'bg-red-500';
  if (value >= 20) return 'bg-amber-500';
  return 'bg-green-500';
}

const FleetView = ({ vessels, onSelectVessel }: { vessels: { id: string; name: string }[]; onSelectVessel: (id: string) => void }) => {
  const [sortField, setSortField] = useState<SortField>('overduePercent');
  const [sortDir, setSortDir] = useState<SortDir>('desc');

  const woQueries = useQueries({
    queries: vessels.map(vessel => ({
      queryKey: ['/technical/api/work-orders', vessel.id],
      queryFn: async () => {
        const response = await fetch(`/technical/api/work-orders?vesselId=${vessel.id}`);
        if (!response.ok) return [];
        return response.json();
      },
    })),
  });

  const sparesQueries = useQueries({
    queries: vessels.map(vessel => ({
      queryKey: ['/technical/api/spares', vessel.id],
      queryFn: async () => {
        const response = await fetch(`/technical/api/spares/${vessel.id}`);
        if (!response.ok) return [];
        return response.json();
      },
    })),
  });

  const isLoading = woQueries.some(q => q.isLoading) || sparesQueries.some(q => q.isLoading);

  const vesselKPIs: VesselKPI[] = useMemo(() => {
    return vessels.map((vessel, idx) => {
      const workOrders = (woQueries[idx]?.data || []).filter((wo: any) => wo !== null && wo !== undefined);
      const sparesArr = sparesQueries[idx]?.data || [];

      const nonExecWOs = workOrders.filter((wo: any) => !wo.isExecution);
      const totalWOs = nonExecWOs.length;
      const overdueWOs = nonExecWOs.filter((wo: any) => (wo as any).computedStatus === 'Overdue');
      const overdueCount = overdueWOs.length;
      const overduePercent = totalWOs > 0 ? Math.round((overdueCount / totalWOs) * 100) : 0;

      const now = new Date();
      const currentMonth = now.getMonth();
      const currentYear = now.getFullYear();
      const monthlyPlanned = nonExecWOs.filter((wo: any) => {
        const dueDate = wo.dueDate ? new Date(wo.dueDate) : null;
        if (!dueDate || isNaN(dueDate.getTime())) return false;
        return dueDate.getMonth() === currentMonth && dueDate.getFullYear() === currentYear;
      });
      const totalPlanned = monthlyPlanned.length;
      const completedPlanned = monthlyPlanned.filter((wo: any) => (wo as any).computedStatus === 'Completed').length;
      const outstandingPlanned = totalPlanned - completedPlanned;
      const outstandingPercent = totalPlanned > 0 ? Math.round((outstandingPlanned / totalPlanned) * 100) : 0;
      const compliancePercent = totalPlanned > 0 ? Math.round((completedPlanned / totalPlanned) * 100) : 0;

      const lowStockItems = sparesArr.filter((s: any) => {
        const rob = typeof s.rob === 'number' ? s.rob : parseInt(s.rob) || 0;
        const min = typeof s.min === 'number' ? s.min : parseInt(s.min) || 0;
        return rob <= min && min > 0;
      }).length;

      return {
        vesselId: vessel.id,
        vesselName: vessel.name,
        overduePercent,
        outstandingPercent,
        compliancePercent,
        lowStockItems,
        overdueCount,
        totalWOs,
        totalPlanned,
        completedPlanned,
      };
    });
  }, [vessels, woQueries.map(q => q.data), sparesQueries.map(q => q.data)]);

  const sorted = useMemo(() => {
    const list = [...vesselKPIs];
    list.sort((a, b) => {
      let cmp = 0;
      if (sortField === 'vessel') cmp = a.vesselName.localeCompare(b.vesselName);
      else cmp = (a[sortField] as number) - (b[sortField] as number);
      return sortDir === 'desc' ? -cmp : cmp;
    });
    return list;
  }, [vesselKPIs, sortField, sortDir]);

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDir(field === 'vessel' ? 'asc' : 'desc');
    }
  };

  const SortIcon = ({ field }: { field: SortField }) => {
    if (sortField !== field) return <ArrowUpDown className="w-3 h-3 ml-1 opacity-40" />;
    return sortDir === 'asc' ? <ArrowUp className="w-3 h-3 ml-1" /> : <ArrowDown className="w-3 h-3 ml-1" />;
  };

  const InlineBar = ({ value, maxValue = 100, colorClass }: { value: number; maxValue?: number; colorClass: string }) => {
    const width = Math.min((value / maxValue) * 100, 100);
    return (
      <div className="relative flex items-center gap-2">
        <div className="flex-1 h-5 bg-gray-100 dark:bg-gray-800 rounded-sm overflow-hidden">
          <div className={`h-full rounded-sm transition-all ${colorClass}`} style={{ width: `${width}%` }} />
        </div>
      </div>
    );
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-8 h-8 animate-spin text-gray-400" />
        <span className="ml-3 text-gray-500">Loading fleet data...</span>
      </div>
    );
  }

  const columns: { field: SortField; label: string }[] = [
    { field: 'vessel', label: 'Vessel' },
    { field: 'overduePercent', label: 'Overdue %' },
    { field: 'outstandingPercent', label: 'Outstanding %' },
    { field: 'compliancePercent', label: 'Compliance %' },
    { field: 'lowStockItems', label: 'Low Stock Items' },
  ];

  return (
    <div style={{ background: '#FFFFFF', borderRadius: '8px', boxShadow: '0 1px 4px rgba(0,0,0,0.08)' }} data-testid="card-fleet-view">
      <div className="px-4 py-3" style={{ borderBottom: '1px solid #E0E0E0' }}>
        <div className="flex items-center gap-2">
          <LayoutGrid className="w-5 h-5" style={{ color: '#1565C0' }} />
          <span style={{ color: '#1565C0', fontSize: '12px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Fleet Comparison — Vessel Benchmarking</span>
        </div>
        <div className="text-xs mt-0.5" style={{ color: '#9E9E9E' }}>
          All vessels ranked by maintenance KPIs. Click a vessel name to view its dashboard.
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm" data-testid="table-fleet-comparison">
          <thead>
            <tr>
              {columns.map(col => (
                <th
                  key={col.field}
                  className="text-left py-2.5 px-3 cursor-pointer select-none whitespace-nowrap"
                  style={{ background: '#1565C0', color: '#FFFFFF', fontWeight: 700, fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.03em' }}
                  onClick={() => handleSort(col.field)}
                  data-testid={`th-sort-${col.field}`}
                >
                  <span className="flex items-center">
                    {col.label}
                    <SortIcon field={col.field} />
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((v, idx) => {
              const status = getFleetStatus(v.overduePercent);
              return (
                <tr
                  key={v.vesselId}
                  style={{ background: idx % 2 === 0 ? '#FFFFFF' : '#F9FAFB' }}
                  data-testid={`row-fleet-vessel-${v.vesselId}`}
                >
                  <td className="py-3 px-3">
                    <button
                      className="font-medium hover:underline text-left"
                      style={{ color: '#1565C0' }}
                      onClick={() => onSelectVessel(v.vesselId)}
                      data-testid={`button-select-vessel-${v.vesselId}`}
                    >
                      {v.vesselName}
                    </button>
                  </td>
                  <td className="py-3 px-3" data-testid={`cell-overdue-percent-${v.vesselId}`}>
                    <div className="flex items-center gap-2 min-w-[120px]">
                      <span className="w-10 text-right font-mono font-medium" style={{ color: '#212121' }}>{v.overduePercent}%</span>
                      <div className="flex-1">
                        <InlineBar value={v.overduePercent} colorClass={getBarColor(v.overduePercent)} />
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-3" data-testid={`cell-outstanding-percent-${v.vesselId}`}>
                    <div className="flex items-center gap-2 min-w-[120px]">
                      <span className="w-10 text-right font-mono font-medium" style={{ color: '#212121' }}>{v.outstandingPercent}%</span>
                      <div className="flex-1">
                        <InlineBar value={v.outstandingPercent} colorClass={getBarColor(v.outstandingPercent)} />
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-3" data-testid={`cell-compliance-percent-${v.vesselId}`}>
                    <div className="flex items-center gap-2 min-w-[120px]">
                      <span className="w-10 text-right font-mono font-medium" style={{ color: '#212121' }}>{v.compliancePercent}%</span>
                      <div className="flex-1">
                        <InlineBar value={v.compliancePercent} colorClass={getBarColor(v.compliancePercent, true)} />
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-3 text-center font-mono font-medium" data-testid={`cell-low-stock-${v.vesselId}`}>
                    <span style={{ color: v.lowStockItems > 0 ? '#F57C00' : '#9E9E9E' }}>{v.lowStockItems}</span>
                  </td>
                </tr>
              );
            })}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={5} className="py-12 text-center" style={{ color: '#9E9E9E' }}>No vessel data available</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

// Map a raw change-request status to its display label used across the
// Modify PMS Requests donut, drilldown modal, and PDF export.
const mapCrStatusLabel = (raw: string | null | undefined): string => {
  const st = raw?.trim().toLowerCase();
  if (st === 'submitted' || st === 'pending') return 'Pending Approval';
  if (st === 'approved') return 'Approved';
  if (st === 'rejected') return 'Rejected';
  if (st === 'returned') return 'Returned';
  if (st === 'draft') return 'Draft';
  return raw || '-';
};

const Dashboard = () => {
  const [, setLocation] = useLocation();
  const [lastUpdated, setLastUpdated] = useState(new Date());
  const [pendingSelectedIds, setPendingSelectedIds] = useState<Set<string>>(new Set());
  const [pendingBulkConfirmApprove, setPendingBulkConfirmApprove] = useState(false);
  const [postponeDecisionDialog, setPostponeDecisionDialog] = useState<{
    open: boolean;
    wo: EnrichedWorkOrder | null;
    action: 'approve' | 'reject' | 'review' | null;
    remarks: string;
    submitting: boolean;
  }>({ open: false, wo: null, action: null, remarks: '', submitting: false });
  const [postponeRemarksError, setPostponeRemarksError] = useState('');
  const [reviewerActionDialog, setReviewerActionDialog] = useState<{ open: boolean; wo: EnrichedWorkOrder | null; comments: string; submitting: boolean }>({ open: false, wo: null, comments: '', submitting: false });
  const [woListModal, setWoListModal] = useState<{ open: boolean; title: string; workOrders: EnrichedWorkOrder[] }>({ open: false, title: '', workOrders: [] });
  const [sparesListModal, setSparesListModal] = useState<{ open: boolean; title: string; spares: Spare[] }>({ open: false, title: '', spares: [] });
  const [crListModal, setCrListModal] = useState<{ open: boolean; title: string; changeRequests: ChangeRequest[]; statusFilter: string | null }>({ open: false, title: '', changeRequests: [], statusFilter: null });
  const DRILLDOWN_KEY = 'dashboardDrilldownModal';
  const DRILLDOWN_NAV_KEY = 'dashboardDrilldownNavigating';
  const DASHBOARD_PERIOD_KEY = 'dashboardPeriod';
  const spareKeyOf = (s: any): string => `${s?.vesselId ?? ''}__${s?.id ?? ''}`;
  const persistDrilldown = (kind: 'wo' | 'spares' | 'cr', title: string, ids: string[]) => {
    try {
      sessionStorage.setItem(DRILLDOWN_KEY, JSON.stringify({ kind, title, ids: ids.filter(Boolean) }));
    } catch {}
  };
  const clearDrilldownIfNotNavigating = () => {
    try {
      const nav = sessionStorage.getItem(DRILLDOWN_NAV_KEY);
      if (nav) {
        sessionStorage.removeItem(DRILLDOWN_NAV_KEY);
      } else {
        sessionStorage.removeItem(DRILLDOWN_KEY);
      }
    } catch {}
  };
  const openWoListModal = (args: { title: string; workOrders: EnrichedWorkOrder[] }) => {
    setWoListModal({ open: true, title: args.title, workOrders: args.workOrders });
    const ids = args.workOrders.map((wo: any) =>
      wo?.wouuid != null ? String(wo.wouuid) : (wo?.id != null ? String(wo.id) : '')
    );
    persistDrilldown('wo', args.title, ids);
  };
  const openSparesListModal = (args: { title: string; spares: Spare[] }) => {
    setSparesListModal({ open: true, title: args.title, spares: args.spares });
    const ids = args.spares.map((s: any) => spareKeyOf(s));
    persistDrilldown('spares', args.title, ids);
  };
  const openCrListModal = (args: { title: string; changeRequests: ChangeRequest[]; statusFilter?: string | null }) => {
    setCrListModal({ open: true, title: args.title, changeRequests: args.changeRequests, statusFilter: args.statusFilter ?? null });
    const ids = args.changeRequests.map((cr: any) => (cr?.id != null ? String(cr.id) : ''));
    persistDrilldown('cr', args.title, ids);
  };
  const handleWoListModalClose = () => {
    setWoListModal({ open: false, title: '', workOrders: [] });
    clearDrilldownIfNotNavigating();
  };
  const handleSparesListModalClose = () => {
    setSparesListModal({ open: false, title: '', spares: [] });
    clearDrilldownIfNotNavigating();
  };
  const handleCrListModalClose = () => {
    setCrListModal({ open: false, title: '', changeRequests: [], statusFilter: null });
    clearDrilldownIfNotNavigating();
  };
  const crListModalOpenRef = useRef(false);
  crListModalOpenRef.current = crListModal.open;

  const [activeTab, setActiveTab] = useState(() => {
    const restored = new URLSearchParams(window.location.search).get('dashboardTab');
    return restored === 'management' ? 'management' : 'overview';
  });
  const [showFilters, setShowFilters] = useState(false);
  type OperationCardFilter = 'overdue' | 'overdue-critical' | 'planned-today' | 'pending-approvals' | 'critical-spares' | 'anomalies' | 'modify-pms' | 'donut-overdue' | 'donut-due' | 'donut-planned';
  const [selectedOpCard, setSelectedOpCard] = useState<OperationCardFilter>('overdue');
  const [hodScope, setHodScope] = useState<'me' | 'myTeam'>('me');
  const [opViewModal, setOpViewModal] = useState<{ open: boolean; workOrder: EnrichedWorkOrder | null; mode?: 'template' | 'execution' }>({ open: false, workOrder: null });
  const [opDetailSpare, setOpDetailSpare] = useState<Spare | null>(null);
  const [opDetailChangeRequest, setOpDetailChangeRequest] = useState<ChangeRequest | null>(null);
  const [crApproveModalId, setCrApproveModalId] = useState<number | null>(null);
  const [showBenchmarking, setShowBenchmarking] = useState(false);
  const [rejectDialog, setRejectDialog] = useState<{ open: boolean; type: 'wo' | 'cr'; id: string | null; label: string }>({ open: false, type: 'wo', id: null, label: '' });
  const [rejectReason, setRejectReason] = useState('');
  const [rejectError, setRejectError] = useState('');
  const [rejectSubmitting, setRejectSubmitting] = useState(false);

  const openRejectDialog = (type: 'wo' | 'cr', id: string, label: string) => {
    setRejectReason('');
    setRejectError('');
    setRejectSubmitting(false);
    setRejectDialog({ open: true, type, id, label });
  };

  const closeRejectDialog = () => {
    setRejectDialog({ open: false, type: 'wo', id: null, label: '' });
    setRejectReason('');
    setRejectError('');
    setRejectSubmitting(false);
  };
  const [selectedCriticality, setSelectedCriticality] = useState("");
  const [dashboardPeriod, setDashboardPeriod] = useState<PeriodFilterValue | null>(() => {
    try {
      const raw = sessionStorage.getItem(DASHBOARD_PERIOD_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as PeriodFilterValue | null;
        if (parsed && parsed.mode === 'date-range') {
          if (parsed.dateFrom) parsed.dateFrom = new Date(parsed.dateFrom as any);
          if (parsed.dateTo) parsed.dateTo = new Date(parsed.dateTo as any);
        }
        return parsed;
      }
    } catch {}
    const now = new Date();
    return { mode: 'year-months', year: now.getFullYear(), months: [now.getMonth() + 1] };
  });
  useEffect(() => {
    try {
      if (dashboardPeriod === null) {
        sessionStorage.removeItem(DASHBOARD_PERIOD_KEY);
      } else {
        sessionStorage.setItem(DASHBOARD_PERIOD_KEY, JSON.stringify(dashboardPeriod));
      }
    } catch {}
  }, [dashboardPeriod]);
  const [reasonsToggle, setReasonsToggle] = useState<'overdue' | 'postponement'>('overdue');
  const { vesselId, setVesselId, assignedVesselIds: vcAssignedVesselIds } = useVessel();
  const { data: vessels = [] } = useVessels();
  const { isSailAdmin, isClientAdmin, isTechSuperintendent, isHeadOfDept, isVessel } = useUIRole();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const adminDefaultsToAll = isSailAdmin || isClientAdmin;
  const isAdminScope = isSailAdmin || isClientAdmin || isTechSuperintendent;
  const [mgmtVesselId, setMgmtVesselId] = useState<string>(
    () => new URLSearchParams(window.location.search).get('dashboardVesselId') || '',
  );
  // Task #224: Scope is an EXPLICIT mode ('all' = entire fleet, 'my' = assigned
  // mini-fleet), NOT derived from which vessel is selected. Vessel selection
  // narrows *within* the active scope. Everyone (incl. admins) defaults to
  // 'all'. Keeping scope explicit prevents picking an assigned vessel while in
  // All-Vessel scope from silently flipping the Scope selector to My Vessel.
  const [mgmtScope, setMgmtScope] = useState<'all' | 'my'>(
    () => new URLSearchParams(window.location.search).get('dashboardScope') === 'my' ? 'my' : 'all',
  );
  useEffect(() => {
    // Task #226: the global scope is now the source of truth for 'my'. When the
    // global VesselContext is in the 'my' aggregate scope (e.g. restored from a
    // previous session or set by another module), mirror it into the dashboard's
    // local scope/vessel selectors.
    if (vesselId === 'my') {
      if (mgmtScope !== 'my') setMgmtScope('my');
      if (mgmtVesselId !== 'my') setMgmtVesselId('my');
      return;
    }
    // 'my' is a valid aggregate sentinel (like 'all'); never auto-reset it.
    if (mgmtVesselId === 'my') return;
    if (adminDefaultsToAll && vesselId === 'all' && mgmtVesselId !== 'all') {
      setMgmtVesselId('all');
      return;
    }
    if (!mgmtVesselId && vesselId) {
      setMgmtVesselId(vesselId);
      return;
    }
    if (mgmtVesselId && mgmtVesselId !== 'all' && vessels.length > 0 && !vessels.some(v => v.id === mgmtVesselId)) {
      const fallback = vesselId || (adminDefaultsToAll ? 'all' : vessels[0].id);
      setMgmtVesselId(fallback);
    }
  }, [vesselId, mgmtVesselId, mgmtScope, vessels, adminDefaultsToAll]);
  const effectiveVesselId = activeTab === 'overview' ? mgmtVesselId : vesselId;
  const isAllVessels = effectiveVesselId === 'all';
  
  const currentVessel = vessels.find(v => v.id === effectiveVesselId);

  interface ScopeMeta {
    hasMapping: boolean;
    hasDescendants: boolean;
    mode: 'me' | 'myTeam';
    appliedRankIds: string[];
    vesselWideAccessGranted: boolean;
    fallbackMode: 'vessel-wide' | 'own-rank' | 'none' | null;
  }

  interface ScopedOperationResponse {
    workOrders: EnrichedWorkOrder[];
    scopeMeta: ScopeMeta;
  }

  const { currentUser, myVessels } = useAuth();
  const { resolvedUserName } = useResolvedUserName();
  const userRankName = currentUser?.rank_name ?? '';
  const { data: localApprovers = [], isError: approversError, isLoading: approversLoading } = useLocalApprovers();
  const { vesselScopeStrict } = useApprovalScopeConfig();

  // Task #224: "My Vessel" scope = the set of vessels assigned to the logged-in
  // user (from AuthContext.myVessels). The 'my' sentinel in mgmtVesselId means
  // "aggregate across ALL my assigned vessels" (a mini-fleet), distinct from
  // 'all' (entire fleet) and a single vessel id.
  const assignedVesselIds = useMemo(
    () => Array.from(new Set((myVessels || []).map(v => String(v.vesselId)).filter(Boolean))),
    [myVessels]
  );
  const isMyVessels = effectiveVesselId === 'my';
  const hasAssignedVessels = assignedVesselIds.length > 0;
  // Resolve assigned ids to full vessel objects; fall back to a minimal record
  // so aggregation still fetches even if a vessel isn't in the fleet list yet.
  const assignedVessels = useMemo(
    () => assignedVesselIds.map(id => vessels.find(v => v.id === id) || { id, name: id, code: id }),
    [assignedVesselIds, vessels]
  );
  // The vessel-id list to aggregate over for the current scope.
  const aggregateVessels = isAllVessels ? vessels : isMyVessels ? assignedVessels : [];
  const aggregateIds = isAllVessels ? vessels.map(v => v.id) : isMyVessels ? assignedVesselIds : [];
  const isAggregate = isAllVessels || isMyVessels;
  // When My Vessel is selected but nothing is assigned, render an empty state.
  const myVesselsEmpty = isMyVessels && !hasAssignedVessels;
  // Scope dropdown value is the explicit scope mode — never inferred from the
  // selected vessel. Selecting an assigned vessel while in All-Vessel scope
  // must NOT flip the Scope selector to My Vessel.
  const scopeValue: 'all' | 'my' = mgmtScope;

  const { data: scopedResponse } = useQuery<ScopedOperationResponse>({
    queryKey: ['/technical/api/scoped-operation-data', effectiveVesselId, hodScope, userRankName, isAdminScope],
    queryFn: async () => {
      const params = new URLSearchParams({ mode: hodScope });
      if (userRankName) params.set('rank_name', userRankName);
      const response = await fetch(
        `/technical/api/scoped-operation-data/${effectiveVesselId}?${params.toString()}`
      );
      if (!response.ok) throw new Error('Failed to fetch scoped operation data');
      return response.json();
    },
    enabled: !!effectiveVesselId && !isAllVessels && !isMyVessels && !isAdminScope,
  });

  const scopeMeta = scopedResponse?.scopeMeta ?? null;
  const isScopeActive = !!scopeMeta?.hasMapping;
  const toggleDisabled = !!scopeMeta && !scopeMeta.hasMapping;
  const scopeNotConfigured = toggleDisabled;
  const vesselWideAccessGranted = scopeMeta?.vesselWideAccessGranted ?? false;
  const fallbackMode = scopeMeta?.fallbackMode as string | null ?? null;

  // Fetch real work orders data
  const { data: workOrdersData = [], isLoading: isWorkOrdersLoading } = useQuery<EnrichedWorkOrder[]>({
    queryKey: ['/technical/api/work-orders', effectiveVesselId],
    refetchOnMount: 'always',  // Always fetch fresh data when navigating to this page
    queryFn: async () => {
      if (isMyVessels) {
        const results = await Promise.allSettled(
          aggregateIds.map(id =>
            fetch(`/technical/api/work-orders?vesselId=${id}`).then(r => r.ok ? r.json() : [])
          )
        );
        return results.flatMap(r => r.status === 'fulfilled' ? r.value : []);
      }
      const url = isAllVessels 
        ? '/technical/api/work-orders' 
        : `/technical/api/work-orders?vesselId=${effectiveVesselId}`;
      const response = await fetch(url);
      if (!response.ok) throw new Error('Failed to fetch work orders');
      return await response.json();
    },
    enabled: !!effectiveVesselId
  });

  // Fetch spares data - for all vessels, fetch each vessel's spares and combine
  const { data: sparesData = [], isLoading: isSparesLoading } = useQuery<Spare[]>({
    queryKey: ['/technical/api/spares', effectiveVesselId],
    queryFn: async () => {
      if (isAggregate) {
        const allSpares: Spare[] = [];
        for (const vessel of aggregateVessels) {
          try {
            const response = await fetch(`/technical/api/spares/${vessel.id}`);
            if (response.ok) {
              const vesselSpares = await response.json();
              allSpares.push(...vesselSpares);
            }
          } catch (e) {
            console.warn(`Failed to fetch spares for ${vessel.id}`);
          }
        }
        return allSpares;
      }
      const response = await fetch(`/technical/api/spares/${effectiveVesselId}`);
      if (!response.ok) throw new Error('Failed to fetch spares');
      return response.json();
    },
    enabled: !!effectiveVesselId && (isAllVessels ? vessels.length > 0 : true)
  });

  // Fetch stores data - for all vessels, fetch each vessel's stores and combine
  const { data: storesData = [], isLoading: isStoresLoading } = useQuery<StoresItem[]>({
    queryKey: ['/technical/api/stores', effectiveVesselId],
    queryFn: async () => {
      if (isAggregate) {
        const allStores: StoresItem[] = [];
        for (const vessel of aggregateVessels) {
          try {
            const response = await fetch(`/technical/api/stores/${vessel.id}`);
            if (response.ok) {
              const vesselStores = await response.json();
              allStores.push(...vesselStores);
            }
          } catch (e) {
            console.warn(`Failed to fetch stores for ${vessel.id}`);
          }
        }
        return allStores;
      }
      const response = await fetch(`/technical/api/stores/${effectiveVesselId}`);
      if (!response.ok) throw new Error('Failed to fetch stores');
      return response.json();
    },
    enabled: !!effectiveVesselId && (isAllVessels ? vessels.length > 0 : true)
  });

  // Fetch components data - for all vessels, fetch each vessel's components and combine
  const { data: componentsData = [], isLoading: isComponentsLoading } = useQuery<Component[]>({
    queryKey: ['/technical/api/components', effectiveVesselId],
    queryFn: async () => {
      if (isAggregate) {
        const allComponents: Component[] = [];
        for (const vessel of aggregateVessels) {
          try {
            const response = await fetch(`/technical/api/components/${vessel.id}`);
            if (response.ok) {
              const vesselComponents = await response.json();
              allComponents.push(...vesselComponents);
            }
          } catch (e) {
            console.warn(`Failed to fetch components for ${vessel.id}`);
          }
        }
        return allComponents;
      }
      const response = await fetch(`/technical/api/components/${effectiveVesselId}`);
      if (!response.ok) throw new Error('Failed to fetch components');
      return response.json();
    },
    enabled: !!effectiveVesselId && (isAllVessels ? vessels.length > 0 : true)
  });

  const { data: rhParentsData = [], isLoading: isRHLoading } = useQuery<RHParentComponent[]>({
    queryKey: ['/technical/api/running-hours/parents', effectiveVesselId],
    queryFn: async () => {
      if (isAggregate) {
        const results = await Promise.allSettled(
          aggregateVessels.map(vessel =>
            fetch(`/technical/api/running-hours/parents?vesselId=${vessel.id}`)
              .then(r => r.ok ? r.json() : [])
          )
        );
        return results.flatMap(r => r.status === 'fulfilled' ? r.value : []);
      }
      const response = await fetch(`/technical/api/running-hours/parents?vesselId=${effectiveVesselId}`);
      if (!response.ok) throw new Error('Failed to fetch running hours');
      return response.json();
    },
    enabled: !!effectiveVesselId && (isAllVessels ? vessels.length > 0 : true)
  });

  const { data: sparesHistoryData = [], isLoading: isSparesHistoryLoading } = useQuery<SparesHistoryItem[]>({
    queryKey: ['/technical/api/spares/history', effectiveVesselId],
    queryFn: async () => {
      if (isAggregate) {
        const results = await Promise.allSettled(
          aggregateVessels.map(vessel =>
            fetch(`/technical/api/spares/history/${vessel.id}`)
              .then(r => r.ok ? r.json() : [])
          )
        );
        return results.flatMap(r => r.status === 'fulfilled' ? r.value : []);
      }
      const response = await fetch(`/technical/api/spares/history/${effectiveVesselId}`);
      if (!response.ok) throw new Error('Failed to fetch spares history');
      return response.json();
    },
    enabled: !!effectiveVesselId && (isAllVessels ? vessels.length > 0 : true)
  });

  const { data: changeRequestsData = [], isLoading: isChangeRequestsLoading } = useQuery<ChangeRequest[]>({
    queryKey: ['/technical/api/change-requests', effectiveVesselId],
    queryFn: async () => {
      if (isMyVessels) {
        const results = await Promise.allSettled(
          aggregateIds.map(id =>
            fetch(`/technical/api/change-requests?vesselId=${id}`).then(r => r.ok ? r.json() : [])
          )
        );
        return results.flatMap(r => r.status === 'fulfilled' ? r.value : []);
      }
      const url = isAllVessels
        ? '/technical/api/change-requests'
        : `/technical/api/change-requests?vesselId=${effectiveVesselId}`;
      const response = await fetch(url);
      if (!response.ok) throw new Error('Failed to fetch change requests');
      return response.json();
    },
    enabled: !!effectiveVesselId,
  });

  // Approver-scoped CR query: only CRs where the current user is the pending approver
  // AE-21: standardise on user_uuid — the server "pending for me" filter matches
  // moc_approvers.user_uuid (postgresStorage.getChangeRequests). username/userId drifted from it.
  const currentUserIdForApprover = currentUser?.userUuid || null;
  const { data: pendingApproverCRs = [] } = useQuery<ChangeRequest[]>({
    queryKey: ['/technical/api/change-requests', 'pending-approver', currentUserIdForApprover],
    queryFn: async () => {
      const res = await fetch(`/technical/api/change-requests?pendingForApprover=${encodeURIComponent(currentUserIdForApprover!)}`);
      if (!res.ok) throw new Error(`Failed to fetch pending approver CRs: ${res.status}`);
      return res.json();
    },
    enabled: !!currentUserIdForApprover,
  });

  // Approval steps for the CR currently open in the detail dialog (gate logic)
  const { data: opCrApprovalSteps = [], isError: crStepsError, isLoading: crStepsLoading } = useQuery({
    queryKey: ['/technical/api/change-requests', opDetailChangeRequest?.id, 'approval-steps'],
    queryFn: async () => {
      const res = await fetch(`/technical/api/change-requests/${opDetailChangeRequest!.id}/approval-steps`);
      if (!res.ok) throw new Error(`Failed to fetch approval steps: ${res.status}`);
      return res.json();
    },
    enabled: !!opDetailChangeRequest && opDetailChangeRequest.status?.toLowerCase() === 'submitted',
  });

  // Approval steps for the postponement decision dialog (gate logic)
  const postponeWoId = postponeDecisionDialog.wo?.id ? String(postponeDecisionDialog.wo.id) : null;
  const { data: postponeApprovalSteps = [], isError: postponeStepsError, isLoading: postponeStepsLoading } = useQuery({
    queryKey: ['/technical/api/work-orders', postponeWoId, 'postpone-approval-steps'],
    queryFn: async () => {
      const res = await fetch(`/technical/api/work-orders/${postponeWoId}/postpone-approval-steps`);
      if (!res.ok) throw new Error(`Failed to fetch postpone approval steps: ${res.status}`);
      return res.json();
    },
    enabled: postponeDecisionDialog.open && !!postponeWoId,
  });

  // Levels for which the current user is an active, non-deleted approver.
  // Match by userUuid (moc_approvers.user_uuid vs currentUser.userUuid) —
  // the stable cross-system UUID identifier synced from Crew Master.
  const crUserApproverLevels: string[] = localApprovers
    .filter((a: any) =>
      a.userUuid && currentUser?.userUuid && a.userUuid === currentUser.userUuid &&
      a.isActive === 1 && !a.isDeleted
    )
    .map((a: any) => a.approverLevel as string);
  const crActiveStep = opCrApprovalSteps.find((s: any) => s.status === 'Pending');
  // AE-21: normalized level match (see @shared/approvals/level).
  const crUserIsApproverForActiveStep = !!crActiveStep && anyLevelMatches(crUserApproverLevels, crActiveStep.approvalLevel);
  const crNoStepsYet = opDetailChangeRequest?.status?.toLowerCase() === 'submitted' && opCrApprovalSteps.length === 0;
  const noApproversConfigured = !localApprovers.some((a: any) => a.isActive === 1 && !a.isDeleted);
  // Vessel gate (parity with Modify PMS): out-of-scope = read-only. Sail Admin bypasses;
  // empty=fleet-wide applies only when strict vessel-scope is off (legacy rollback path).
  const crVesselId = (opDetailChangeRequest as any)?.vesselId ?? null;
  const crVesselIsAssigned =
    isSailAdmin
    || (!vesselScopeStrict && vcAssignedVesselIds.length === 0)
    || (!!crVesselId && vcAssignedVesselIds.includes(crVesselId));
  const crUserCanAct = crVesselIsAssigned && (
    (!currentUser?.userUuid || approversLoading || crStepsLoading || approversError || crStepsError)
      ? false
      : (crNoStepsYet || noApproversConfigured)
        ? (!isVessel && !isHeadOfDept)
        : crUserIsApproverForActiveStep);
  // F2 (AE-10) fix: this dashboard popup is a SECOND render path for the CR approve/reject
  // buttons and was gated on the legacy check only. Apply the SAME engine gate the Modify PMS
  // dialog uses (resolveCanAct): when the engine owns a pending chain, canDecide is authoritative.
  const crEngineScreenId =
    opDetailChangeRequest?.targetType === 'component' ? 'pms-components-cr'
    : opDetailChangeRequest?.targetType === 'job' ? 'pms-jobs-cr'
    : opDetailChangeRequest?.targetType === 'spare' ? 'pms-spares-cr'
    : opDetailChangeRequest?.targetType === 'store' ? 'pms-stores-cr'
    : null;
  const crEngineChain = useApprovalChain(
    crEngineScreenId ?? 'none',
    crEngineScreenId && opDetailChangeRequest?.status?.toLowerCase() === 'submitted' ? (opDetailChangeRequest as any)?.cruuid : null,
  );
  // 25-Sep-2026: engine-only for engine-governed CR targets; Work-Order-target CRs keep the legacy gate.
  const crUserCanActFinal = resolveCanAct(crEngineChain, crUserCanAct, !!crEngineScreenId);
  const crAwaitingNoChain = !!crEngineScreenId && opDetailChangeRequest?.status?.toLowerCase() === 'submitted' && !crEngineChain.hasChain && !crEngineChain.isLoading;
  // Jeevan #4: the Dashboard change-request popup shows the approval process too (same as Modify PMS).
  const dashCrProcess = useChangeRequestApprovalProcess(opDetailChangeRequest?.id ?? null);

  // Gate logic for the postponement decision dialog
  const postponeUserApproverLevels: string[] = localApprovers
    .filter((a: any) =>
      a.userUuid && currentUser?.userUuid && a.userUuid === currentUser.userUuid &&
      a.isActive === 1 && !a.isDeleted
    )
    .map((a: any) => a.approverLevel as string);
  const postponeActiveStep = postponeApprovalSteps.find((s: any) => s.status === 'Pending');
  const postponeNoStepsYet = postponeApprovalSteps.length === 0;

  // Vessel gate: approver must be assigned to the WO's vessel (from profile).
  // Sail Admin bypasses. Empty assignedVesselIds = no profile assignments = global scope (safe fallback).
  const postponeWoVesselId = (postponeDecisionDialog.wo as any)?.vesselId ?? null;
  const postponeVesselIsAssigned =
    isSailAdmin
    || (!vesselScopeStrict && vcAssignedVesselIds.length === 0)
    || (!!postponeWoVesselId && vcAssignedVesselIds.includes(postponeWoVesselId));

  const postponeUserCanAct = postponeVesselIsAssigned && (
    // AE-21: hydration guard + normalized level match.
    (!currentUser?.userUuid || approversLoading || postponeStepsLoading || approversError || postponeStepsError)
      ? false
      : (postponeNoStepsYet || noApproversConfigured)
        ? (!isVessel && !isHeadOfDept)
        : !!postponeActiveStep && anyLevelMatches(postponeUserApproverLevels, postponeActiveStep.approvalLevel)
  );
  // F2 (bonus, undiscovered by QA): the dashboard postponement decision dialog is a second
  // render path for the postpone approve/reject buttons and, like the CR one, was legacy-only.
  // Apply the same engine gate PostponeApprovalDialog uses (postponement + re-postponement scopes).
  const postponeWoUuid = (postponeDecisionDialog.wo as any)?.wouuid ?? null;
  const postponeChainPost = useApprovalChain('pms-wo-postponement', postponeDecisionDialog.open ? postponeWoUuid : null);
  const postponeChainRePost = useApprovalChain('pms-wo-re-postponement', postponeDecisionDialog.open ? postponeWoUuid : null);
  const postponeEngineChain = postponeChainPost.hasChain ? postponeChainPost : postponeChainRePost;
  const postponeUserCanActFinal = resolveCanAct(postponeEngineChain, postponeUserCanAct);
  // Jeevan #5: the Dashboard postponement popup shows the approval progress + history (same as the WO screen).
  const dashPostponeProcess = useWorkOrderApprovalProcess(postponeDecisionDialog.open ? postponeWoId : null);
  // 19-Nov-2026: office reviews running through the approval workflow, and whether I can act on each.
  // A work order in Pending Office Review that is not in this list keeps today's one-click review.
  const { data: runningOfficeReviews } = useQuery<Array<{ workOrderId: string; canAct: boolean; actingAsAdmin: boolean; waitingSince: string | null }>>({
    queryKey: ['/technical/api/office-reviews/running'],
    enabled: !isVessel,
    retry: false,
    queryFn: async () => {
      const res = await fetch('/technical/api/office-reviews/running');
      return res.ok ? res.json() : [];
    },
  });
  const reviewDialogWoId = reviewerActionDialog.open && reviewerActionDialog.wo ? String(reviewerActionDialog.wo.id) : null;
  const { data: dialogOfficeReview } = useWorkOrderOfficeReview(reviewDialogWoId, !!reviewDialogWoId);
  const dialogReviewViaWorkflow = dialogOfficeReview?.mode === 'workflow';
  const dialogReviewBlocked = !!dialogOfficeReview && !dialogOfficeReview.canAct;

  const superintendentSummaryParams = new URLSearchParams();
  if (isMyVessels) {
    superintendentSummaryParams.set('vesselId', 'all');
    superintendentSummaryParams.set(
      'vesselIds',
      assignedVesselIds.length
        ? assignedVesselIds.join(',')
        : '00000000-0000-0000-0000-000000000000',
    );
  } else {
    superintendentSummaryParams.set('vesselId', effectiveVesselId || 'all');
  }
  const superintendentSummaryUrl =
    `/technical/api/superintendent/notifications/summary?${superintendentSummaryParams.toString()}`;
  const { data: superintendentSummary } = useQuery<{ pendingCount: number; acknowledgedThisMonthCount: number }>({
    queryKey: [superintendentSummaryUrl],
    enabled: !!effectiveVesselId,
  });

  // Helper: Calculate stock status
  const getStockStatus = (rob: number, min: number): { label: string; isLow: boolean } => {
    if (rob < min) return { label: 'Low', isLow: true };
    if (rob === min) return { label: 'At Min', isLow: true };
    return { label: 'OK', isLow: false };
  };

  const filteredWorkOrdersData = useMemo(() => {
    if (!selectedCriticality || selectedCriticality === "all") return workOrdersData;
    return workOrdersData.filter(wo => {
      const woCriticality = ((wo as WorkOrder & { criticality?: string }).criticality ?? '').toLowerCase();
      if (selectedCriticality === "critical") {
        return woCriticality === "yes";
      }
      return woCriticality !== "yes";
    });
  }, [workOrdersData, selectedCriticality]);

  const filteredSparesData = useMemo(() => {
    if (!selectedCriticality || selectedCriticality === "all") return sparesData;
    if (selectedCriticality === "critical") {
      return sparesData.filter(spare => spare.critical === 'Critical' || spare.critical === 'Yes');
    }
    return sparesData.filter(spare => spare.critical !== 'Critical' && spare.critical !== 'Yes');
  }, [sparesData, selectedCriticality]);

  const workOrderKPIs = useMemo(() => {
    const safeWOs = filteredWorkOrdersData.filter(wo => wo !== null && wo !== undefined);
    
    // Due includes warning window items + grace period items
    const due = safeWOs.filter(wo => 
      ((wo as any).computedStatus === 'Due' || (wo as any).computedStatus === 'Due (Grace P)') && !wo.isExecution
    );
    // Overdue includes breach items and superintendent-rejected completed WOs
    const overdue = safeWOs.filter(wo => 
      ((wo as any).computedStatus === 'Overdue' || (wo as any).computedStatus === 'Rejected') && !wo.isExecution
    );
    const pendingApproval = safeWOs.filter(wo => 
      (wo as any).computedStatus === 'Pending Approval'
    );
    const completed = safeWOs.filter(wo => 
      (wo as any).computedStatus === 'Completed'
    );
    // Planned includes Active and Postponed items
    const planned = safeWOs.filter(wo => 
      ((wo as any).computedStatus === 'Active' || (wo as any).computedStatus === 'Postponed') && !wo.isExecution
    );

    return {
      total: safeWOs.filter(wo => !wo.isExecution).length,
      overdue: overdue.length,
      overdueList: overdue.slice(0, 5),
      overdueFull: overdue as EnrichedWorkOrder[],
      due: due.length,
      dueList: due.slice(0, 5),
      dueFull: due as EnrichedWorkOrder[],
      pendingApproval: pendingApproval.length,
      pendingApprovalList: pendingApproval.slice(0, 5),
      pendingApprovalFull: pendingApproval as EnrichedWorkOrder[],
      completed: completed.length,
      completedFull: completed as EnrichedWorkOrder[],
      active: planned.length,
      plannedFull: planned as EnrichedWorkOrder[],
    };
  }, [filteredWorkOrdersData]);

  // Approve work orders mutation (supports single or bulk)
  // ── Postponement Approval Mutations (Plan B) ──
  const postponeApproveMutation = useMutation({
    mutationFn: async ({ id, remarks }: { id: string; remarks: string }) => {
      const res = await apiRequest('POST', `/technical/api/work-orders/${id}/postpone-approve`, {
        approvalRemarks: remarks || null,
      });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: 'Postponement Approved', description: 'Work order due date has been updated.' });
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
      setPostponeDecisionDialog({ open: false, wo: null, action: null, remarks: '', submitting: false });
    },
    onError: (error: any) => {
      toast({ title: 'Error', description: error.message || 'Failed to approve postponement', variant: 'destructive' });
      setPostponeDecisionDialog(prev => ({ ...prev, submitting: false }));
    },
  });

  const postponeRejectMutation = useMutation({
    mutationFn: async ({ id, remarks }: { id: string; remarks: string }) => {
      const res = await apiRequest('POST', `/technical/api/work-orders/${id}/postpone-reject`, {
        approvalRemarks: remarks,
      });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: 'Postponement Rejected', description: 'Work order has been reverted to Due/Overdue.' });
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
      setPostponeDecisionDialog({ open: false, wo: null, action: null, remarks: '', submitting: false });
    },
    onError: (error: any) => {
      toast({ title: 'Error', description: error.message || 'Failed to reject postponement', variant: 'destructive' });
      setPostponeDecisionDialog(prev => ({ ...prev, submitting: false }));
    },
  });

  const approveMutation = useMutation({
    mutationFn: async (workOrderIds: string[]) => {
      const response = await apiRequest('POST', '/technical/api/work-orders/bulk-approve', {
        workOrderIds,
        approver: "Head of Dept"
      });
      return response.json();
    },
    onSuccess: (data) => {
      const count = data?.results?.success?.length ?? 1;
      toast({ title: "Success", description: `${count} work order${count !== 1 ? 's' : ''} approved successfully` });
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
      setPendingSelectedIds(new Set());
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message || "Failed to approve work order", variant: "destructive" });
    }
  });

  // Reject work orders mutation (supports single or bulk)
  const rejectMutation = useMutation({
    mutationFn: async ({ workOrderIds, comments }: { workOrderIds: string[]; comments: string }) => {
      const response = await apiRequest('POST', '/technical/api/work-orders/bulk-reject', {
        workOrderIds,
        approver: "Head of Dept",
        rejectionComments: comments
      });
      return response.json();
    },
    onSuccess: (data) => {
      const count = data?.results?.success?.length ?? 1;
      toast({ title: "Rejected", description: `${count} work order${count !== 1 ? 's' : ''} rejected and sent back to Due` });
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
      setPendingSelectedIds(new Set());
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message || "Failed to reject work order", variant: "destructive" });
    }
  });

  const reviewerApproveMutation = useMutation({
    mutationFn: async ({ id, comments }: { id: string; comments: string }) => {
      const res = await apiRequest('POST', `/technical/api/work-orders/${id}/reviewer-approve`, {
        reviewerComments: comments || null,
      });
      return res.json();
    },
    onSuccess: (result: any) => {
      if (result?.viaWorkflow && !result?.reviewComplete) {
        toast({ title: 'Approval recorded', description: result?.message || 'The work order is waiting for the other reviewer roles.' });
      } else {
        toast({ title: 'Reviewed', description: 'Work order has been marked as reviewed.' });
      }
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs', '/technical/api/office-reviews']);
      setReviewerActionDialog({ open: false, wo: null, comments: '', submitting: false });
    },
    onError: (error: any) => {
      toast({ title: 'Error', description: error.message || 'Failed to process review', variant: 'destructive' });
      setReviewerActionDialog(prev => ({ ...prev, submitting: false }));
    },
  });

  const reviewerReopenMutation = useMutation({
    mutationFn: async ({ id, remarks }: { id: string; remarks: string }) => {
      const res = await apiRequest('POST', `/technical/api/work-orders/${id}/reviewer-reopen`, {
        reviewerComments: remarks || null,
      });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: 'Reopened', description: 'Work order sent back for revision.' });
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs', '/technical/api/office-reviews']);
      setReviewerActionDialog({ open: false, wo: null, comments: '', submitting: false });
    },
    onError: (error: any) => {
      toast({ title: 'Error', description: error.message || 'Failed to reopen work order', variant: 'destructive' });
      setReviewerActionDialog(prev => ({ ...prev, submitting: false }));
    },
  });

  const handlePendingSelectionChanged = useCallback((event: SelectionChangedEvent) => {
    const ids = event.api.getSelectedRows().map((r: any) => String(r.id));
    setPendingSelectedIds(new Set(ids));
  }, []);

  const sparesKPIs = useMemo(() => {
    const lowStockSpares = filteredSparesData.filter(spare => {
      const status = getStockStatus(spare.rob, spare.min);
      return status.isLow;
    });
    const criticalSpares = filteredSparesData.filter(spare => 
      spare.critical === 'Critical' || spare.critical === 'Yes'
    );
    const criticalLowStock = lowStockSpares.filter(spare => 
      spare.critical === 'Critical' || spare.critical === 'Yes'
    );

    return {
      total: filteredSparesData.length,
      lowStock: lowStockSpares.length,
      lowStockList: lowStockSpares.slice(0, 5),
      critical: criticalSpares.length,
      criticalLowStock: criticalLowStock.length,
      criticalLowStockList: criticalLowStock.slice(0, 5)
    };
  }, [filteredSparesData]);

  // Stores KPIs
  const storesKPIs = useMemo(() => {
    const lowStockStores = storesData.filter(item => {
      const status = getStockStatus(item.rob, item.min);
      return status.isLow;
    });

    return {
      total: storesData.length,
      lowStock: lowStockStores.length,
      lowStockList: lowStockStores.slice(0, 5),
      stores: storesData.filter(i => i.itemType === 'stores').length,
      lubes: storesData.filter(i => i.itemType === 'lubes').length,
      chemicals: storesData.filter(i => i.itemType === 'chemicals').length,
      others: storesData.filter(i => i.itemType === 'others').length
    };
  }, [storesData]);

  // Components KPIs
  const componentsKPIs = useMemo(() => {
    const activeComponents = componentsData.filter(c => c.isActive !== false);
    return {
      total: componentsData.length,
      active: activeComponents.length
    };
  }, [componentsData]);

  // Helper to parse dates in both ISO (YYYY-MM-DD) and legacy (DD-MMM-YYYY) formats
  const parseFlexibleDate = (dateStr: string | null | undefined): Date | null => {
    if (!dateStr || dateStr === '' || dateStr === '—') return null;
    
    let parsed = new Date(dateStr);
    if (!isNaN(parsed.getTime())) return parsed;
    
    const legacyMatch = dateStr.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
    if (legacyMatch) {
      const [, day, monthStr, year] = legacyMatch;
      const monthMap: Record<string, number> = {
        'Jan': 0, 'Feb': 1, 'Mar': 2, 'Apr': 3, 'May': 4, 'Jun': 5,
        'Jul': 6, 'Aug': 7, 'Sep': 8, 'Oct': 9, 'Nov': 10, 'Dec': 11
      };
      const month = monthMap[monthStr];
      if (month !== undefined) {
        return new Date(parseInt(year), month, parseInt(day));
      }
    }
    
    return null;
  };

  // WO Status by Period — server-side computed slices using
  // "ever in state during the selected period" logic (Task #77).
  // Both donuts (All Eqpt + Critical Eqpt) derive from this query so they
  // honor the Period filter and use mutually-exclusive Overdue > Postponed >
  // Completed > Due > Scheduled precedence.
  const dashboardPeriodRange = useMemo(
    () => periodFilterToDateRange(dashboardPeriod),
    [dashboardPeriod],
  );

  // Task #82: human-readable period label for gauge tooltips. Falls back
  // to "All time" when the global Period filter is cleared.
  const dashboardPeriodLabel = useMemo(() => {
    const label = getPeriodLabel(dashboardPeriod);
    return label || 'All time';
  }, [dashboardPeriod]);

  interface WoStatusBucket { count: number; woIds: string[] }
  interface WoGaugeBucket { numerator: number; denominator: number; numeratorWoIds: string[] }
  interface WoStatusByPeriodResponse {
    all: Record<'scheduled' | 'due' | 'overdue' | 'postponed' | 'completed' | 'pendingApproval', WoStatusBucket>;
    critical: Record<'scheduled' | 'due' | 'overdue' | 'postponed' | 'completed' | 'pendingApproval', WoStatusBucket>;
    // Task #78: period-driven gauges (replace the YTD-only postponed/unplanned wiring).
    postponedGauge: WoGaugeBucket;
    unplannedGauge: WoGaugeBucket;
  }
  // Cleared period (dashboardPeriodRange === null) intentionally sends no
  // from/to and the backend treats it as all-time, per task #77 spec.
  const { data: woStatusByPeriodData } = useQuery<WoStatusByPeriodResponse>({
    queryKey: [
      '/technical/api/dashboard/wo-status-by-period',
      effectiveVesselId,
      dashboardPeriodRange?.from?.toISOString() ?? 'all-time',
      dashboardPeriodRange?.to?.toISOString() ?? 'all-time',
    ],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (isMyVessels) {
        // Server applies the vesselIds allow-list only when vesselId === 'all'.
        params.set('vesselId', 'all');
        params.set('vesselIds', aggregateIds.join(','));
      } else {
        params.set('vesselId', effectiveVesselId || 'all');
      }
      if (dashboardPeriodRange) {
        params.set('from', dashboardPeriodRange.from.toISOString());
        params.set('to', dashboardPeriodRange.to.toISOString());
      }
      const res = await fetch(`/technical/api/dashboard/wo-status-by-period?${params.toString()}`);
      if (!res.ok) throw new Error('Failed to fetch WO status by period');
      return res.json();
    },
    enabled: !!effectiveVesselId && !myVesselsEmpty,
  });

  // Map WO id (wouuid preferred, falling back to id) -> WO object so click
  // handlers can resolve the woIds returned by the backend.
  const workOrderByIdMap = useMemo(() => {
    const map = new Map<string, EnrichedWorkOrder>();
    for (const wo of (workOrdersData as EnrichedWorkOrder[])) {
      if (!wo) continue;
      const uuid = (wo as any).wouuid;
      if (uuid != null) map.set(String(uuid), wo);
      const id = (wo as any).id;
      if (id != null) map.set(String(id), wo);
    }
    return map;
  }, [workOrdersData]);

  const resolveWosByIds = (ids: string[] | undefined): EnrichedWorkOrder[] => {
    if (!ids || ids.length === 0) return [];
    const out: EnrichedWorkOrder[] = [];
    for (const id of ids) {
      const wo = workOrderByIdMap.get(String(id));
      if (wo) out.push(wo);
    }
    return out;
  };

  // Restore drill-down modal (WO / Spares / CR) after the user returns from a
  // form opened from that modal. The form's Back button calls
  // window.history.back() which remounts this Dashboard; local modal state is
  // lost, so we read the descriptor written by openXxxListModal() and re-open.
  useEffect(() => {
    // If any drill-down modal is already showing, skip restoration entirely.
    // This prevents the effect from reopening a modal the user has just
    // dismissed, and from churning state once the modal is up.
    if (woListModal.open || sparesListModal.open || crListModal.open) return;
    // Until the vessel context resolves, the underlying queries are disabled
    // (so isLoading is false while data is still empty defaults). Bailing
    // here avoids prematurely clearing the saved descriptor in that window.
    if (!effectiveVesselId) return;
    let raw: string | null = null;
    try { raw = sessionStorage.getItem(DRILLDOWN_KEY); } catch {}
    if (!raw) return;
    const clear = () => { try { sessionStorage.removeItem(DRILLDOWN_KEY); } catch {} };
    let parsed: { kind?: 'wo' | 'spares' | 'cr'; title?: string; ids?: string[] };
    try {
      parsed = JSON.parse(raw);
    } catch {
      clear();
      return;
    }
    const title = parsed?.title || '';
    const ids = parsed?.ids || [];
    // Per-kind gating: wait while THAT kind's data is still loading; only
    // give up (and clear the saved descriptor) once loading is finished
    // and the descriptor still resolves to zero rows.
    if (parsed?.kind === 'wo') {
      if (isWorkOrdersLoading) return;
      const wos = resolveWosByIds(ids);
      if (wos.length > 0) {
        setWoListModal({ open: true, title, workOrders: wos });
      } else {
        clear();
      }
    } else if (parsed?.kind === 'spares') {
      if (isSparesLoading) return;
      const idSet = new Set(ids);
      const matched = (sparesData as any[]).filter((s: any) => idSet.has(spareKeyOf(s))) as Spare[];
      if (matched.length > 0) {
        setSparesListModal({ open: true, title, spares: matched });
      } else {
        clear();
      }
    } else if (parsed?.kind === 'cr') {
      if (isChangeRequestsLoading) return;
      const idSet = new Set(ids);
      const matched = (changeRequestsData as any[]).filter((cr: any) => idSet.has(String(cr?.id))) as ChangeRequest[];
      if (matched.length > 0) {
        setCrListModal({ open: true, title, changeRequests: matched, statusFilter: null });
      } else {
        clear();
      }
    } else {
      clear();
    }
  }, [
    effectiveVesselId,
    isWorkOrdersLoading,
    isSparesLoading,
    isChangeRequestsLoading,
    workOrderByIdMap,
    sparesData,
    changeRequestsData,
    woListModal.open,
    sparesListModal.open,
    crListModal.open,
  ]);

  const buildPeriodDonutData = (
    buckets: WoStatusByPeriodResponse['all'] | undefined,
  ) => {
    if (!buckets) return [] as { status: string; count: number; color: string; slice: keyof WoStatusByPeriodResponse['all'] }[];
    return ([
      { status: 'Scheduled',        slice: 'scheduled' as const,       color: '#9E9E9E' },
      { status: 'Due',              slice: 'due' as const,             color: '#FF964f' },
      { status: 'Overdue',          slice: 'overdue' as const,         color: '#ff6961' },
      { status: 'Postponed',        slice: 'postponed' as const,       color: '#8e44ad' },
      { status: 'Completed',        slice: 'completed' as const,       color: '#5dc86f' },
      { status: 'Pending Approval', slice: 'pendingApproval' as const, color: '#FFEEAA' },
    ] as const).map(s => ({
      status: s.status,
      slice: s.slice,
      color: s.color,
      count: buckets[s.slice]?.count ?? 0,
    })).filter(d => d.count > 0);
  };

  const workOrderStatusChartData = useMemo(
    () => buildPeriodDonutData(woStatusByPeriodData?.all),
    [woStatusByPeriodData],
  );

  // Spares Stock Status chart data
  const sparesStockChartData = useMemo(() => {
    const ok = filteredSparesData.filter(s => getStockStatus(s.rob, s.min).label === 'OK').length;
    const atMin = filteredSparesData.filter(s => getStockStatus(s.rob, s.min).label === 'At Min').length;
    const low = filteredSparesData.filter(s => getStockStatus(s.rob, s.min).label === 'Low').length;
    
    return [
      { status: 'OK', count: ok, color: '#5dc86f' },
      { status: 'At Min', count: atMin, color: '#FF964f' },
      { status: 'Low', count: low, color: '#ff6961' }
    ].filter(d => d.count > 0);
  }, [filteredSparesData]);

  const criticalSparesStockChartData = useMemo(() => {
    const criticalSpares = sparesData.filter(s => s.critical === 'Critical' || s.critical === 'Yes');
    const ok = criticalSpares.filter(s => getStockStatus(s.rob, s.min).label === 'OK').length;
    const atMin = criticalSpares.filter(s => getStockStatus(s.rob, s.min).label === 'At Min').length;
    const low = criticalSpares.filter(s => getStockStatus(s.rob, s.min).label === 'Low').length;
    return [
      { status: 'OK', count: ok, color: '#5dc86f' },
      { status: 'At Min', count: atMin, color: '#FF964f' },
      { status: 'Low', count: low, color: '#ff6961' }
    ].filter(d => d.count > 0);
  }, [sparesData]);

  // Outstanding Tasks as Percentage of Monthly Planned Maintenance Tasks
  const outstandingTasksChartData = useMemo(() => {
    const safeWOs = filteredWorkOrdersData.filter(wo => wo !== null && wo !== undefined);
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();
    
    // Filter planned maintenance tasks for current month (non-execution work orders)
    const monthlyPlannedTasks = safeWOs.filter(wo => {
      if (wo.isExecution) return false;
      // Check if due date falls in current month - handle both date formats
      const dueDate = parseFlexibleDate(wo.dueDate);
      if (!dueDate) return false;
      return dueDate.getMonth() === currentMonth && dueDate.getFullYear() === currentYear;
    });
    
    // Outstanding = not completed (Overdue, Due, Due (Grace P), Active, Pending Approval)
    const outstandingTasks = monthlyPlannedTasks.filter(wo => {
      const status = (wo as any).computedStatus;
      return status !== 'Completed';
    });
    
    // Completed tasks
    const completedTasks = monthlyPlannedTasks.filter(wo => {
      const status = (wo as any).computedStatus;
      return status === 'Completed';
    });
    
    const totalMonthly = monthlyPlannedTasks.length;
    const outstandingCount = outstandingTasks.length;
    const completedCount = completedTasks.length;
    
    // Calculate percentages
    const outstandingPercent = totalMonthly > 0 ? Math.round((outstandingCount / totalMonthly) * 100) : 0;
    const completedPercent = totalMonthly > 0 ? Math.round((completedCount / totalMonthly) * 100) : 0;
    
    return {
      data: [
        { status: 'Outstanding', count: outstandingCount, percent: outstandingPercent, color: '#E53935' },
        { status: 'Completed', count: completedCount, percent: completedPercent, color: '#2E7D32' }
      ].filter(d => d.count > 0),
      totalMonthly,
      outstandingCount,
      completedCount,
      outstandingPercent
    };
  }, [filteredWorkOrdersData]);

  // Point-in-time 6-month maintenance trend (Task #65).
  // Backend computes per-month-end status using WO history + postponements so
  // past months stay stable even after old WOs are closed.
  type TrendMonth = {
    month: string;
    monthShort: string;
    year: number;
    monthIndex: number;
    totalPlanned: number;
    completed: number;
    outstanding: number;
    overdue: number;
    postponed: number;
    completedPercent: number;
    outstandingPercent: number;
    overduePercent: number;
    postponedPercent: number;
  };
  const { data: trendResp } = useQuery<{ months: TrendMonth[]; delta: number }>({
    queryKey: ['/technical/api/dashboard/maintenance-trend', effectiveVesselId],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (isMyVessels) {
        // Server applies the vesselIds allow-list only when vesselId === 'all'.
        params.set('vesselId', 'all');
        params.set('vesselIds', aggregateIds.join(','));
      } else {
        params.set('vesselId', effectiveVesselId || 'all');
      }
      const res = await fetch(`/technical/api/dashboard/maintenance-trend?${params.toString()}`);
      if (!res.ok) throw new Error('Failed to fetch maintenance trend');
      return res.json();
    },
    enabled: !!effectiveVesselId && !myVesselsEmpty,
  });
  const maintenanceTrendData = useMemo(() => {
    return {
      months: trendResp?.months ?? [],
      delta: trendResp?.delta ?? 0,
    };
  }, [trendResp]);

  const runningHoursKPIs = useMemo(() => {
    const totalTracked = rhParentsData.length;
    const totalInherited = rhParentsData.reduce((sum, p) => sum + (p.inheritedCount || 0), 0);
    const totalComponents = totalTracked + totalInherited;
    const recentlyUpdated = rhParentsData.filter(p => {
      if (!p.lastUpdated) return false;
      const updated = new Date(p.lastUpdated);
      const sevenDaysAgo = new Date();
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
      return updated >= sevenDaysAgo;
    }).length;
    return { totalTracked, totalInherited, totalComponents, recentlyUpdated };
  }, [rhParentsData]);

  const sparesConsumptionTrendData = useMemo(() => {
    const now = new Date();
    const months: { month: string; monthShort: string; consumeEvents: number; totalQty: number; receiveEvents: number; receiveQty: number }[] = [];

    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const monthName = format(d, 'MMM yyyy');
      const monthShort = format(d, 'MMM');
      const targetMonth = d.getMonth();
      const targetYear = d.getFullYear();

      const monthEvents = sparesHistoryData.filter(e => {
        if (!e.timestampUTC) return false;
        const ts = new Date(e.timestampUTC);
        return ts.getMonth() === targetMonth && ts.getFullYear() === targetYear;
      });

      const consumeEvents = monthEvents.filter(e => e.eventType === 'CONSUME');
      const receiveEvents = monthEvents.filter(e => e.eventType === 'RECEIVE');

      months.push({
        month: monthName,
        monthShort,
        consumeEvents: consumeEvents.length,
        totalQty: consumeEvents.reduce((sum, e) => sum + Math.abs(e.qtyChange), 0),
        receiveEvents: receiveEvents.length,
        receiveQty: receiveEvents.reduce((sum, e) => sum + Math.abs(e.qtyChange), 0),
      });
    }

    return months;
  }, [sparesHistoryData]);

  // Navigation handlers
  const navigateToWorkOrders = (tab?: string) => {
    if (tab) {
      sessionStorage.setItem('workOrdersActiveTab', tab);
    }
    setLocation('/pms/work-orders');
  };

  const navigateToSpares = (filter?: string) => {
    if (filter) {
      sessionStorage.setItem('sparesStockFilter', filter);
    }
    setLocation('/spares');
  };

  const navigateToStores = (tab?: string) => {
    if (tab) {
      sessionStorage.setItem('storesActiveTab', tab);
    }
    setLocation('/stores');
  };

  const navigateToComponents = () => {
    setLocation('/pms/components');
  };

  const navigateToRunningHours = () => {
    setLocation('/pms/running-hrs');
  };

  const navigateToReports = () => {
    setLocation('/reports');
  };

  const navigateToWorkOrder = (workOrderId: number) => {
    setLocation(`/pms/work-order/${workOrderId}`);
  };

  const handleVesselChange = (newVesselId: string) => {
    setMgmtVesselId(newVesselId);
    // Task #226: 'my' is now a first-class GLOBAL aggregate sentinel (alongside
    // 'all'), so push every selection — including 'my' — to the global
    // VesselContext so the scope propagates to every other module.
    setVesselId(newVesselId);
  };

  // Task #224/#226: Scope dropdown. Sets the explicit scope mode and resets the
  // Vessel dropdown to that scope's aggregate default, propagating to the global
  // VesselContext. 'all' -> entire fleet aggregate; 'my' -> assigned mini-fleet
  // aggregate.
  const handleScopeChange = (scope: 'all' | 'my') => {
    setMgmtScope(scope);
    if (scope === 'all') {
      setMgmtVesselId('all');
      setVesselId('all');
    } else {
      setMgmtVesselId('my');
      setVesselId('my');
    }
  };

  const handleFleetVesselSelect = (selectedVesselId: string) => {
    setMgmtVesselId(selectedVesselId);
    setVesselId(selectedVesselId);
  };

  const handleRefresh = () => {
    setLastUpdated(new Date());
    window.location.reload();
  };

  const isLoading = isWorkOrdersLoading || isSparesLoading || isStoresLoading || isComponentsLoading || isRHLoading || isSparesHistoryLoading;

  const summaryLine = useMemo(() => {
    const scope = isAllVessels
      ? "Fleet"
      : isMyVessels
        ? "My Fleet"
        : (currentVessel?.name || "No vessel");
    const parts: string[] = [`Scope: ${scope}`];
    if (isMyVessels) {
      parts.push(`${assignedVessels.length} vessels`);
    } else if (!isAllVessels) {
      parts.push(`${workOrderKPIs.total} work orders`);
      parts.push(`${sparesKPIs.total} spares`);
      parts.push(`${componentsKPIs.total} components`);
    } else {
      parts.push(`${vessels.length} vessels`);
    }
    parts.push(`Data as of ${format(lastUpdated, 'dd MMM yyyy, HH:mm')}`);
    return parts.join(' \u00b7 ');
  }, [isAllVessels, isMyVessels, assignedVessels.length, currentVessel, workOrderKPIs.total, sparesKPIs.total, componentsKPIs.total, vessels.length, lastUpdated]);

  const overduePercent = workOrderKPIs.total > 0 ? Math.round((workOrderKPIs.overdue / workOrderKPIs.total) * 100) : 0;

  const criticalWorkOrderKPIs = useMemo(() => {
    const criticalWOs = (workOrdersData as EnrichedWorkOrder[]).filter(wo => {
      return (wo.criticality ?? '').toLowerCase() === "yes";
    });
    const safeWOs = criticalWOs.filter(wo => wo !== null && wo !== undefined);

    const due = safeWOs.filter(wo =>
      (wo.computedStatus === 'Due' || wo.computedStatus === 'Due (Grace P)') && !wo.isExecution
    );
    const overdue = safeWOs.filter(wo =>
      (wo.computedStatus === 'Overdue' || wo.computedStatus === 'Rejected') && !wo.isExecution
    );
    const pendingApproval = safeWOs.filter(wo =>
      wo.computedStatus === 'Pending Approval'
    );
    const completed = safeWOs.filter(wo =>
      wo.computedStatus === 'Completed'
    );

    const planned = safeWOs.filter(wo =>
      (wo.computedStatus === 'Active' || wo.computedStatus === 'Postponed') && !wo.isExecution
    );

    return {
      total: safeWOs.filter(wo => !wo.isExecution).length,
      overdue: overdue.length,
      overdueFull: overdue as EnrichedWorkOrder[],
      due: due.length,
      dueFull: due as EnrichedWorkOrder[],
      pendingApproval: pendingApproval.length,
      pendingApprovalFull: pendingApproval as EnrichedWorkOrder[],
      completed: completed.length,
      completedFull: completed as EnrichedWorkOrder[],
      plannedFull: planned as EnrichedWorkOrder[],
    };
  }, [workOrdersData]);

  const criticalWorkOrderStatusChartData = useMemo(
    () => buildPeriodDonutData(woStatusByPeriodData?.critical),
    [woStatusByPeriodData],
  );

  const criticalOverduePercent = criticalWorkOrderKPIs.total > 0
    ? Math.round((criticalWorkOrderKPIs.overdue / criticalWorkOrderKPIs.total) * 100)
    : 0;
  const completionRate = workOrderKPIs.total > 0 ? Math.round((workOrderKPIs.completed / workOrderKPIs.total) * 100) : 0;

  // "Active O/D W.O (Today)" gauges:
  //   numerator   = open WOs whose official status is 'Overdue'
  //                 (computedStatus from the backend — same rule as the
  //                 Work Orders > Overdue tab; honours grace period and
  //                 Running-Hours-based due dates)
  //   denominator = all open (non-completed, non-execution) WOs
  const activeOverdueToday = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const thirtyDaysAgo = new Date(startOfToday);
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const isOpen = (wo: EnrichedWorkOrder) =>
      !!wo && !wo.isExecution && wo.computedStatus !== 'Completed';

    const getDue = (wo: EnrichedWorkOrder): Date | null => {
      if (!wo.dueDate) return null;
      const due = new Date(wo.dueDate as unknown as string);
      return isNaN(due.getTime()) ? null : due;
    };

    // Use the shared effective-status helper (the single source of truth the
    // Work Orders > Overdue tab uses) so the gauge matches it exactly: it
    // honours the grace period and Running-Hours due, forces Unplanned WOs out
    // of the Overdue bucket, and falls back to `status` when computedStatus is
    // absent on a payload.
    const isCurrentOverdue = (wo: EnrichedWorkOrder) => {
      if (!isOpen(wo)) return false;
      return getEffectiveStatus(wo) === 'Overdue';
    };

    // ">30 days overdue" still uses the calendar due date, but only over
    // WOs that are actually Overdue by the official rule, so the badge
    // stays a strict subset of the numerator above.
    const isOver30 = (wo: EnrichedWorkOrder) => {
      if (!isCurrentOverdue(wo)) return false;
      const due = getDue(wo);
      return !!due && due < thirtyDaysAgo;
    };

    const allOpen = (filteredWorkOrdersData as EnrichedWorkOrder[]).filter(isOpen);
    const allCurrentOverdue = (filteredWorkOrdersData as EnrichedWorkOrder[]).filter(isCurrentOverdue);
    const allOver30Full = (filteredWorkOrdersData as EnrichedWorkOrder[]).filter(isOver30);

    const criticalSet = (workOrdersData as EnrichedWorkOrder[]).filter(
      wo => (wo?.criticality ?? '').toLowerCase() === 'yes'
    );
    const criticalOpen = criticalSet.filter(isOpen);
    const criticalCurrentOverdue = criticalSet.filter(isCurrentOverdue);
    const criticalOver30Full = criticalSet.filter(isOver30);

    const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);

    return {
      allOverdue: allCurrentOverdue.length,
      allOverdueFull: allCurrentOverdue,
      allOpen: allOpen.length,
      allPercent: pct(allCurrentOverdue.length, allOpen.length),
      allOver30: allOver30Full.length,
      allOver30Full,
      criticalOverdue: criticalCurrentOverdue.length,
      criticalOverdueFull: criticalCurrentOverdue,
      criticalOpen: criticalOpen.length,
      criticalPercent: pct(criticalCurrentOverdue.length, criticalOpen.length),
      criticalOver30: criticalOver30Full.length,
      criticalOver30Full,
    };
  }, [filteredWorkOrdersData, workOrdersData]);

  const operationWOs = useMemo(() => {
    const filterExec = (wos: EnrichedWorkOrder[]) => wos.filter(wo => wo !== null && wo !== undefined && !wo.isExecution);
    if (isAllVessels) return filterExec(workOrdersData);
    if (isAdminScope) return filterExec(workOrdersData);
    if (scopedResponse) return filterExec(scopedResponse.workOrders);
    return filterExec(workOrdersData);
  }, [isAllVessels, isAdminScope, scopedResponse, workOrdersData]);

  const operationDonutData = useMemo(() => {
    const safeWOs = operationWOs;
    const overdue = safeWOs.filter(wo => (wo as EnrichedWorkOrder).computedStatus === 'Overdue').length;
    const due = safeWOs.filter(wo => {
      const s = (wo as EnrichedWorkOrder).computedStatus;
      return s === 'Due' || s === 'Due (Grace P)';
    }).length;
    // "Scheduled" slice counts only work orders whose effective status is
    // Active, matching the "Scheduled Work Orders (from chart)" drill-down
    // table exactly so the donut number always equals the table row count.
    const planned = safeWOs.filter(wo => {
      const s = (wo as EnrichedWorkOrder).computedStatus;
      return s === 'Active';
    }).length;
    return [
      { status: 'Overdue', count: overdue, color: '#ff6961' },
      { status: 'Due', count: due, color: '#FF964f' },
      { status: 'Scheduled', count: planned, color: '#9E9E9E' },
    ].filter(d => d.count > 0);
  }, [operationWOs]);

  const operationKPIs = useMemo(() => {
    const safeWOs = operationWOs;
    const overdueWOs = safeWOs.filter(wo => (wo as EnrichedWorkOrder).computedStatus === 'Overdue');
    const overdueCount = overdueWOs.length;

    const dueWOs = safeWOs.filter(wo => {
      const s = (wo as EnrichedWorkOrder).computedStatus;
      return s === 'Due' || s === 'Due (Grace P)';
    });
    // "Scheduled Work Orders (from chart)" drill-down table: show only
    // work orders whose effective status is Active (Postponed/Completed are
    // excluded per product direction). The donut "Scheduled" slice count
    // uses the same Active-only filter so the number matches these rows.
    const plannedStatusWOs = safeWOs.filter(wo => {
      const s = (wo as EnrichedWorkOrder).computedStatus;
      return s === 'Active';
    });

    const overdueCriticalWOs = overdueWOs.filter(wo =>
      ((wo as EnrichedWorkOrder).criticality ?? '').toLowerCase() === 'yes'
    );
    const overdueCriticalCount = overdueCriticalWOs.length;

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayEnd = new Date(todayStart.getTime() + 86400000);
    const plannedTodayWOs = safeWOs.filter(wo => {
      if (!wo.plannedDate) return false;
      const parsed = parseFlexibleDate(wo.plannedDate);
      if (!parsed) return false;
      return parsed >= todayStart && parsed < todayEnd;
    });
    const plannedTodayCount = plannedTodayWOs.length;

    const effectiveSpares = sparesData;
    const criticalSparesLowList = effectiveSpares.filter(spare => {
      const isCritical = spare.critical === 'Critical' || spare.critical === 'Yes';
      if (!isCritical) return false;
      const rob = typeof spare.rob === 'number' ? spare.rob : parseInt(String(spare.rob)) || 0;
      const min = typeof spare.min === 'number' ? spare.min : parseInt(String(spare.min)) || 0;
      return rob < min && min > 0;
    });
    const criticalSparesLowCount = criticalSparesLowList.length;

    const runningReviewByWo = new Map((runningOfficeReviews ?? []).map(r => [r.workOrderId, r]));
    const pendingApprovalWOs = isHeadOfDept
      ? safeWOs.filter(wo => (wo as EnrichedWorkOrder).computedStatus === 'Pending Approval')
      : [
          ...safeWOs
            .filter(wo => (wo as EnrichedWorkOrder).computedStatus === 'Awaiting Office Approval')
            .map(wo => ({ ...wo, _pendingType: 'postponement' as const })),
          ...safeWOs
            .filter(wo => (wo as EnrichedWorkOrder).computedStatus === 'Pending Office Review')
            .map(wo => {
              const running = runningReviewByWo.get(String((wo as any).wouuid ?? wo.id));
              return { ...wo, _pendingType: 'l2review' as const, _reviewRunning: !!running, _reviewCanAct: running ? running.canAct : true, _reviewWaitingSince: running?.waitingSince ?? null };
            })
            // A review running through the approval workflow is listed only for a user who can act on it
            // (a waiting reviewer role on that vessel, or Sail Admin). One-click reviews are listed as today.
            .filter(wo => wo._reviewCanAct),
        ];
    const pendingApprovalCount = pendingApprovalWOs.length;
    const postponementCount = isHeadOfDept ? 0 : pendingApprovalWOs.filter((wo: any) => wo._pendingType === 'postponement').length;
    const l2ReviewCount = isHeadOfDept ? 0 : pendingApprovalWOs.filter((wo: any) => wo._pendingType === 'l2review').length;

    // The W.O Anomalies KPI represents Work Orders awaiting superintendent
    // acknowledgement, not the number of non-green compliance indicators.
    const anomalyCount = superintendentSummary?.pendingCount ?? 0;

    // All submitted CRs are always visible to every user — the approval workflow only
    // controls who can click Approve/Reject, not who can see the requests.
    // userIsApprover is still computed (used for KPI pending-approval WO scoping above)
    // but no longer gates the CR list or KPI count.
    const userIsApprover = localApprovers.some(
      (a: any) =>
        a.userUuid && currentUser?.userUuid && a.userUuid === currentUser.userUuid &&
        a.isActive === 1 && !a.isDeleted
    );
    const openChangeRequestsList = changeRequestsData.filter(cr => cr.status?.toLowerCase() === 'submitted');
    const openChangeRequests = openChangeRequestsList.length;

    return {
      overdueCount,
      overdueWOs: overdueWOs as EnrichedWorkOrder[],
      dueWOs: dueWOs as EnrichedWorkOrder[],
      plannedStatusWOs: plannedStatusWOs as EnrichedWorkOrder[],
      overdueCriticalCount,
      overdueCriticalWOs: overdueCriticalWOs as EnrichedWorkOrder[],
      plannedTodayCount,
      plannedTodayWOs: plannedTodayWOs as EnrichedWorkOrder[],
      criticalSparesLowCount,
      criticalSparesLowList,
      pendingApprovalCount,
      pendingApprovalWOs: pendingApprovalWOs as EnrichedWorkOrder[],
      postponementCount,
      l2ReviewCount,
      anomalyCount,
      openChangeRequests,
      openChangeRequestsList,
    };
  }, [operationWOs, sparesData, changeRequestsData, pendingApproverCRs, localApprovers, currentUser, superintendentSummary, isHeadOfDept, runningOfficeReviews]);

  const operationTableData = useMemo(() => {
    switch (selectedOpCard) {
      case 'overdue':
      case 'donut-overdue':
        return operationKPIs.overdueWOs;
      case 'overdue-critical':
        return operationKPIs.overdueCriticalWOs;
      case 'planned-today':
        return operationKPIs.plannedTodayWOs;
      case 'pending-approvals':
        return operationKPIs.pendingApprovalWOs;
      case 'donut-due':
        return operationKPIs.dueWOs;
      case 'donut-planned':
        return operationKPIs.plannedStatusWOs;
      default:
        return [];
    }
  }, [selectedOpCard, operationKPIs]);

  const dashboardOpColumnDefs: ColDef[] = useMemo(() => {
    const formatWoDate = (d: string | null | undefined) => {
      if (!d) return '—';
      try {
        const parsed = parseFlexibleDate(d);
        if (!parsed || isNaN(parsed.getTime())) return d || '—';
        return format(parsed, 'dd-MMM-yyyy');
      } catch {
        return d || '—';
      }
    };
    const vesselNameById = new Map(vessels.map(v => [v.id, v.name]));
    const vesselCol: ColDef = {
      headerName: 'Vessel',
      field: 'vesselId',
      minWidth: 140,
      flex: 1,
      valueGetter: (params: any) => {
        const vid = params.data?.vesselId;
        return (vid && vesselNameById.get(String(vid))) || '—';
      },
      cellRenderer: (params: any) => (
        <span className="truncate font-medium" data-testid={`cell-op-vessel-${params.data?.id ?? ''}`}>{params.value || '—'}</span>
      ),
    };
    return [
      ...((isAllVessels || isMyVessels) ? [vesselCol] : []),
      {
        headerName: 'Component',
        field: 'component',
        minWidth: 160,
        flex: 1,
        cellRenderer: (params: any) => (
          <span className="truncate">{params.value || '—'}</span>
        ),
      },
      {
        headerName: 'Work Order No',
        field: 'workOrderNo',
        minWidth: 150,
        flex: 1,
        cellRenderer: (params: any) => (
          <span className="text-blue-600">{params.value || '—'}</span>
        ),
      },
      {
        headerName: 'Job Title',
        field: 'jobTitle',
        minWidth: 220,
        flex: 2,
        tooltipValueGetter: (params: any) => params.data?.jobTitle || '',
        valueFormatter: (params: any) => params.value || '—',
      },
      {
        headerName: 'Assigned to',
        field: 'assignedTo',
        minWidth: 140,
        flex: 1,
        valueGetter: (params: any) =>
          params.data?.assignedTo || params.data?.assignedRank || '',
        valueFormatter: (params: any) => params.value || '—',
      },
      {
        headerName: 'Due Date',
        field: 'dueDate',
        minWidth: 130,
        flex: 1,
        valueFormatter: (params: any) => formatWoDate(params.value),
      },
      {
        headerName: 'Status',
        field: 'computedStatus',
        minWidth: 140,
        flex: 1,
        valueGetter: (params: any) =>
          (params.data as EnrichedWorkOrder)?.computedStatus || params.data?.status || 'Active',
        cellRenderer: (params: any) => (
          <WoStatusBadgeCell status={params.value || 'Active'} />
        ),
      },
      {
        headerName: 'Criticality',
        field: 'jobPriority',
        minWidth: 120,
        flex: 1,
        cellRenderer: (params: any) => (
          <WoCriticalityBadgeCell value={params.value} />
        ),
      },
      {
        headerName: 'Actions',
        field: 'id',
        minWidth: 100,
        flex: 0,
        sortable: false,
        filter: false,
        resizable: false,
        cellRenderer: (params: any) => {
          const wo = params.data;
          if (!wo) return null;
          return (
            <div className="flex items-center justify-center gap-2 h-full">
              <WoActionButton
                icon="view"
                title="View"
                onClick={(e) => { e.stopPropagation(); setOpViewModal({ open: true, workOrder: wo as EnrichedWorkOrder }); }}
                testId={`op-view-wo-${wo.id}`}
              />
              <WoActionButton
                icon="edit"
                title="Edit"
                onClick={(e) => { e.stopPropagation(); setLocation(`/pms/work-order/${wo.id}`); }}
                testId={`op-edit-wo-${wo.id}`}
              />
            </div>
          );
        },
      },
    ];
  }, [isAllVessels, isMyVessels, vessels]);

  const officePendingUnifiedColumnDefs: ColDef[] = useMemo(() => {
    const formatWoDate = (d: string | null | undefined) => {
      if (!d) return '—';
      try {
        const parsed = parseFlexibleDate(d);
        if (!parsed || isNaN(parsed.getTime())) {
          const fallback = new Date(d);
          if (!isNaN(fallback.getTime())) return format(fallback, 'dd-MMM-yyyy');
          return d || '—';
        }
        return format(parsed, 'dd-MMM-yyyy');
      } catch {
        return d || '—';
      }
    };
    const vesselNameById = new Map(vessels.map(v => [v.id, v.name]));
    const vesselCol: ColDef = {
      headerName: 'Vessel',
      field: 'vesselId',
      minWidth: 140,
      flex: 1,
      valueGetter: (params: any) => {
        const vid = params.data?.vesselId;
        return (vid && vesselNameById.get(String(vid))) || '—';
      },
      cellRenderer: (params: any) => (
        <span className="truncate font-medium" data-testid={`cell-pending-approval-vessel-${params.data?.id ?? ''}`}>{params.value || '—'}</span>
      ),
    };
    return [
      {
        headerName: 'Type',
        field: '_pendingType',
        minWidth: 160,
        flex: 1,
        cellRenderer: (params: any) => {
          const t = (params.data as any)?._pendingType;
          if (t === 'l2review') {
            return <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-teal-100 text-teal-800">Level 2 Review</span>;
          }
          return <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800">Postponement</span>;
        },
      },
      ...((isAllVessels || isMyVessels) ? [vesselCol] : []),
      {
        headerName: 'WO No',
        field: 'workOrderNo',
        minWidth: 150,
        flex: 1,
        cellRenderer: (params: any) => {
          const wo = params.data;
          const text = params.value || (wo?.id ? `WO-${wo.id}` : '—');
          return (
            <span
              className="text-blue-600 cursor-pointer hover:underline"
              onClick={() => setLocation(`/pms/work-order/${wo?.id}`)}
              data-testid={wo?.id ? `row-op-pending-unified-wo-${wo.id}` : undefined}
            >
              {text}
            </span>
          );
        },
      },
      {
        headerName: 'Component',
        field: 'component',
        minWidth: 160,
        flex: 1,
        valueFormatter: (params: any) => params.value || '—',
      },
      {
        headerName: 'Job Title',
        field: 'jobTitle',
        minWidth: 220,
        flex: 2,
        tooltipValueGetter: (params: any) => params.data?.jobTitle || '',
        valueFormatter: (params: any) => params.value || '—',
      },
      {
        headerName: 'Due Date',
        field: 'dueDate',
        minWidth: 130,
        flex: 1,
        valueGetter: (params: any) => params.data?.originalDueDate || params.data?.dueDate,
        valueFormatter: (params: any) => formatWoDate(params.value),
      },
      {
        headerName: 'Waiting',
        field: '_reviewWaitingSince',
        minWidth: 120,
        width: 120,
        filter: false,
        cellRenderer: (params: any) => {
          const since = params.data?._reviewWaitingSince ? Date.parse(params.data._reviewWaitingSince) : NaN;
          if (Number.isNaN(since)) return <span className="text-gray-400">—</span>;
          const hours = Math.max(0, Math.floor((Date.now() - since) / 3_600_000));
          const text = hours >= 24 ? `${Math.floor(hours / 24)} d ${hours % 24} h` : hours >= 1 ? `${hours} h` : 'Less than 1 h';
          return (
            <span
              className={hours >= 24 ? 'inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-amber-100 text-amber-900' : 'text-xs text-gray-700'}
              title={hours >= 24 ? 'Waiting for office review for more than 24 hours' : 'Waiting for office review'}
              data-testid={`cell-office-review-waiting-${params.data?.id ?? ''}`}
            >
              {text}
            </span>
          );
        },
      },
      {
        headerName: 'Actions',
        field: 'id',
        minWidth: 130,
        width: 130,
        sortable: false,
        filter: false,
        resizable: false,
        cellRenderer: (params: any) => {
          const wo = params.data as EnrichedWorkOrder & { _pendingType?: string };
          if (!wo) return null;
          const isL2Review = wo._pendingType === 'l2review';
          return (
            <div className="flex items-center gap-1 h-full">
              {isL2Review ? (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-[#1E5A8E] hover:bg-blue-50 hover:text-[#174a78]"
                    onClick={(e) => {
                      e.stopPropagation();
                      setReviewerActionDialog({ open: true, wo: wo as EnrichedWorkOrder, comments: '', submitting: false });
                    }}
                    data-testid={`button-op-l2review-action-${wo.id}`}
                    title="Review work order"
                  >
                    <ClipboardList className="h-4 w-4" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-gray-500 hover:text-gray-800"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLocation(`/pms/work-order/${wo.id}`);
                    }}
                    data-testid={`button-op-l2review-view-${wo.id}`}
                    title="View work order"
                  >
                    <Eye className="h-4 w-4" />
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-[#1E5A8E] hover:bg-blue-50 hover:text-[#174a78]"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPostponeRemarksError('');
                      setPostponeDecisionDialog({ open: true, wo: wo as EnrichedWorkOrder, action: 'review', remarks: '', submitting: false });
                    }}
                    data-testid={`button-op-postpone-review-${wo.id}`}
                    title="Review postponement"
                  >
                    <ClipboardList className="h-4 w-4" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-gray-500 hover:text-gray-800"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLocation(`/pms/work-order/${wo.id}`);
                    }}
                    data-testid={`button-op-postpone-view-${wo.id}`}
                    title="View work order"
                  >
                    <Eye className="h-4 w-4" />
                  </Button>
                </>
              )}
            </div>
          );
        },
      },
    ];
  }, [isAllVessels, isMyVessels, vessels, setPostponeDecisionDialog, setOpViewModal, setLocation, setReviewerActionDialog]);

  const hodPendingApprovalColumnDefs: ColDef[] = useMemo(() => {
    const formatWoDate = (d: string | null | undefined) => {
      if (!d) return '—';
      try {
        const parsed = parseFlexibleDate(d);
        if (!parsed || isNaN(parsed.getTime())) {
          const fallback = new Date(d);
          if (!isNaN(fallback.getTime())) return format(fallback, 'dd-MMM-yyyy');
          return d || '—';
        }
        return format(parsed, 'dd-MMM-yyyy');
      } catch {
        return d || '—';
      }
    };
    const vesselNameById = new Map(vessels.map(v => [v.id, v.name]));
    const vesselCol: ColDef = {
      headerName: 'Vessel',
      field: 'vesselId',
      minWidth: 130,
      flex: 1,
      valueGetter: (params: any) => {
        const vid = params.data?.vesselId;
        return (vid && vesselNameById.get(String(vid))) || '—';
      },
      cellRenderer: (params: any) => (
        <span className="truncate font-medium">{params.value || '—'}</span>
      ),
    };
    return [
      {
        headerName: '',
        field: 'id',
        width: 48,
        minWidth: 48,
        maxWidth: 48,
        checkboxSelection: true,
        headerCheckboxSelection: true,
        sortable: false,
        filter: false,
        resizable: false,
        pinned: 'left' as const,
      },
      ...((isAllVessels || isMyVessels) ? [vesselCol] : []),
      {
        headerName: 'Component',
        field: 'component',
        minWidth: 140,
        flex: 1,
        valueFormatter: (params: any) => params.value || '—',
      },
      {
        headerName: 'Work Order No',
        field: 'workOrderNo',
        minWidth: 160,
        flex: 1,
        cellRenderer: (params: any) => {
          const wo = params.data as EnrichedWorkOrder;
          const text = params.value || (wo?.id ? `WO-${wo.id}` : '—');
          return (
            <button
              className="text-blue-600 font-medium hover:underline cursor-pointer bg-transparent border-0 p-0 text-left"
              data-testid={wo?.id ? `row-hod-pending-wo-${wo.id}` : undefined}
              onClick={(e) => {
                e.stopPropagation();
                if (wo?.id) setLocation(`/pms/work-order/${wo.id}`);
              }}
            >
              {text}
            </button>
          );
        },
      },
      {
        headerName: 'Job Title',
        field: 'jobTitle',
        minWidth: 200,
        flex: 2,
        tooltipValueGetter: (params: any) => params.data?.jobTitle || '',
        valueFormatter: (params: any) => params.value || '—',
      },
      {
        headerName: 'Due Date',
        field: 'dueDate',
        minWidth: 130,
        flex: 1,
        valueFormatter: (params: any) => formatWoDate(params.value),
      },
      {
        headerName: 'Actions',
        field: 'id',
        colId: 'hod-actions',
        minWidth: 120,
        width: 120,
        sortable: false,
        filter: false,
        resizable: false,
        pinned: 'right' as const,
        cellRenderer: (params: any) => {
          const wo = params.data as EnrichedWorkOrder;
          if (!wo) return null;
          return (
            <div className="flex items-center gap-1 h-full">
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0 text-green-600 hover:bg-green-50 hover:text-green-700"
                onClick={(e) => {
                  e.stopPropagation();
                  approveMutation.mutate([String(wo.id)]);
                }}
                data-testid={`button-hod-pending-approve-row-${wo.id}`}
                title="Approve"
                disabled={approveMutation.isPending || rejectMutation.isPending}
              >
                <CheckCircle className="h-4 w-4" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0 text-red-500 hover:bg-red-50 hover:text-red-600"
                onClick={(e) => {
                  e.stopPropagation();
                  setRejectDialog({ open: true, type: 'wo', id: String(wo.id), label: wo.workOrderNo || `WO-${wo.id}` });
                }}
                data-testid={`button-hod-pending-reject-row-${wo.id}`}
                title="Reject"
                disabled={approveMutation.isPending || rejectMutation.isPending}
              >
                <XCircle className="h-4 w-4" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0 text-gray-500 hover:text-gray-800"
                onClick={(e) => {
                  e.stopPropagation();
                  setLocation(`/pms/work-order/${wo.id}`);
                }}
                data-testid={`button-hod-pending-edit-${wo.id}`}
                title="Open work order"
              >
                <Pencil className="h-4 w-4" />
              </Button>
            </div>
          );
        },
      },
    ];
  }, [isAllVessels, isMyVessels, vessels, approveMutation, rejectMutation, setRejectDialog, setLocation]);

  const criticalSparesColumnDefs: ColDef[] = useMemo(() => {
    const vesselNameById = new Map(vessels.map(v => [v.id, v.name]));
    const vesselCol: ColDef = {
      headerName: 'Vessel',
      field: 'vesselId',
      minWidth: 140,
      flex: 1,
      filter: 'agTextColumnFilter',
      valueGetter: (p: any) => (p.data?.vesselId && vesselNameById.get(String(p.data.vesselId))) || '—',
      cellRenderer: (p: any) => <span className="font-medium">{p.value || '—'}</span>,
    };
    return [
      ...((isAllVessels || isMyVessels) ? [vesselCol] : []),
      {
        headerName: 'Part Code',
        field: 'partCode',
        minWidth: 120,
        flex: 0.8,
        filter: 'agTextColumnFilter',
        valueGetter: (p: any) => p.data?.partCode || p.data?.partNumber || '—',
      },
      {
        headerName: 'Part Name',
        field: 'partName',
        minWidth: 200,
        flex: 1.6,
        filter: 'agTextColumnFilter',
        tooltipValueGetter: (p: any) => p.data?.partName || '',
        cellRenderer: (p: any) => (
          <span className="font-medium text-blue-600" data-testid={`text-op-spare-name-${p.data?.id}`}>{p.data?.partName || '—'}</span>
        ),
      },
      {
        headerName: 'Component',
        field: 'componentName',
        minWidth: 160,
        flex: 1.2,
        filter: 'agTextColumnFilter',
        valueGetter: (p: any) => p.data?.componentName || '—',
      },
      {
        headerName: 'ROB',
        field: 'rob',
        minWidth: 80,
        flex: 0.5,
        filter: 'agNumberColumnFilter',
      },
      {
        headerName: 'Min',
        field: 'min',
        minWidth: 80,
        flex: 0.5,
        filter: 'agNumberColumnFilter',
      },
      {
        headerName: 'Stock Status',
        field: 'stockStatus',
        minWidth: 110,
        flex: 0.7,
        filter: 'agSetColumnFilter',
        valueGetter: (p: any) => p.data ? getStockStatus(p.data.rob, p.data.min).label : '',
        cellRenderer: (p: any) => {
          const label = p.value;
          const cls = label === 'Low' ? 'bg-red-500' : label === 'At Min' ? 'bg-orange-500' : 'bg-green-500';
          return <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium text-white ${cls}`}>{label}</span>;
        },
      },
      {
        headerName: 'Criticality',
        field: 'critical',
        minWidth: 110,
        flex: 0.7,
        filter: 'agSetColumnFilter',
        valueGetter: (p: any) => p.data?.critical || '—',
        cellRenderer: (p: any) => {
          const v = p.data?.critical;
          const isCrit = v?.toLowerCase() === 'critical' || v?.toLowerCase() === 'yes';
          return <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium text-white ${isCrit ? 'bg-red-500' : 'bg-gray-400'}`}>{v || '—'}</span>;
        },
      },
      {
        headerName: 'Actions',
        field: 'id',
        minWidth: 90,
        flex: 0,
        sortable: false,
        filter: false,
        resizable: false,
        cellRenderer: (p: any) => {
          const spare = p.data;
          if (!spare) return null;
          return (
            <div className="flex items-center justify-center gap-1 h-full">
              <Button
                size="icon"
                variant="ghost"
                className="h-6 w-6"
                onClick={(e) => { e.stopPropagation(); setOpDetailSpare(spare); }}
                data-testid={`op-view-spare-${spare.id}`}
              >
                <Eye className="h-3.5 w-3.5 text-gray-500" />
              </Button>
            </div>
          );
        },
      },
    ];
  }, [isAllVessels, isMyVessels, vessels]);

  const modifyPmsColumnDefs: ColDef[] = useMemo(() => {
    const vesselNameById = new Map(vessels.map(v => [v.id, v.name]));
    const formatRequestedBy = (uid: string | undefined | null) => {
      return uid || '—';
    };
    const formatDate = (cr: any) => {
      const d = cr?.submittedAt || cr?.createdAt;
      if (!d) return '—';
      try {
        return new Date(d).toLocaleDateString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, ' ');
      } catch { return '—'; }
    };
    const vesselCol: ColDef = {
      headerName: 'Vessel',
      field: 'vesselId',
      minWidth: 140,
      flex: 1,
      filter: 'agSetColumnFilter',
      valueGetter: (p: any) => (p.data?.vesselId && vesselNameById.get(String(p.data.vesselId))) || '—',
      cellRenderer: (p: any) => <span className="font-medium">{p.value || '—'}</span>,
    };
    return [
      ...((isAllVessels || isMyVessels) ? [vesselCol] : []),
      {
        headerName: 'Request Title',
        field: 'title',
        minWidth: 220,
        flex: 2,
        filter: 'agSetColumnFilter',
        tooltipValueGetter: (p: any) => p.data?.title || '',
        cellRenderer: (p: any) => (
          <span className="font-medium text-gray-900">{p.data?.title || '—'}</span>
        ),
      },
      {
        headerName: 'Requested By',
        field: 'requestedByUserId',
        minWidth: 140,
        flex: 1,
        filter: 'agSetColumnFilter',
        valueGetter: (p: any) => formatRequestedBy(p.data?.requestedByUserId),
      },
      {
        headerName: 'Date',
        field: 'submittedAt',
        minWidth: 120,
        flex: 0.8,
        filter: 'agDateColumnFilter',
        valueGetter: (p: any) => formatDate(p.data),
      },
      {
        headerName: 'Status',
        field: 'status',
        minWidth: 140,
        flex: 1,
        filter: 'agSetColumnFilter',
        valueGetter: (p: any) => {
          const st = p.data?.status?.toLowerCase();
          if (st === 'submitted' || st === 'pending') return 'Pending Approval';
          if (st === 'returned') return 'Returned';
          if (st === 'draft') return 'Draft';
          return p.data?.status || '—';
        },
        cellRenderer: (p: any) => {
          const st = p.data?.status?.toLowerCase();
          if (st === 'submitted' || st === 'pending') return <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium text-white bg-blue-600">Pending Approval</span>;
          if (st === 'draft') return <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium text-white bg-gray-500">Draft</span>;
          if (st === 'returned') return <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium text-white bg-yellow-500">Returned</span>;
          return <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium text-white bg-gray-400">{p.data?.status || '—'}</span>;
        },
      },
    ];
  }, [isAllVessels, isMyVessels, vessels]);

  const operationTableTitle = useMemo(() => {
    switch (selectedOpCard) {
      case 'overdue': return 'Overdue Work Orders';
      case 'overdue-critical': return 'Overdue Work Orders – Critical Equipment';
      case 'planned-today': return 'Work Orders – Planned for Today';
      case 'pending-approvals': return isHeadOfDept ? 'Work Orders Pending Your Approval' : 'Pending Approval Work Orders';
      case 'critical-spares': return 'Critical Spares Low';
      case 'anomalies': return 'W.O Anomalies';
      case 'modify-pms': return 'Modify PMS Requests';
      case 'donut-overdue': return 'Overdue Work Orders (from chart)';
      case 'donut-due': return 'Due Work Orders (from chart)';
      case 'donut-planned': return 'Scheduled Work Orders (from chart)';
      default: return 'Work Orders';
    }
  }, [selectedOpCard, isHeadOfDept]);

  const isDonutFilter = selectedOpCard?.startsWith('donut-');
  const isNonWOCard = selectedOpCard === 'anomalies';

  const ytdKPIs = useMemo(() => {
    const currentYear = new Date().getFullYear();
    const ytdWOs = (workOrdersData as EnrichedWorkOrder[]).filter(wo => {
      if (!wo || wo.isExecution) return false;
      const createdDate = wo.createdAt ? new Date(wo.createdAt) : null;
      return createdDate !== null && createdDate.getFullYear() === currentYear;
    });

    const total = ytdWOs.length;
    const postponedFull = ytdWOs.filter(wo =>
      wo.computedStatus === 'Postponed'
    );
    const postponed = postponedFull.length;
    const unplannedFull = ytdWOs.filter(wo => wo.workOrderType === 'Unplanned');
    const unplanned = unplannedFull.length;

    return {
      total,
      postponed,
      postponedFull,
      postponedPercent: total > 0 ? Math.round((postponed / total) * 100) : 0,
      unplanned,
      unplannedFull,
      unplannedPercent: total > 0 ? Math.round((unplanned / total) * 100) : 0,
    };
  }, [workOrdersData]);

  // Task #80: Modify PMS Requests gauge driven by global dashboardPeriod filter
  // (replaces YTD-only logic). Numerator = change requests whose createdAt
  // falls in the window; denominator = non-execution WOs whose dueDate falls
  // in the window (matches the "scheduled WO" definition used by the
  // Postponed gauge). Cleared period -> all-time.
  const modifyPmsPeriodKPIs = useMemo(() => {
    const inRange = (raw: string | Date | null | undefined) => {
      if (!raw) return false;
      const d = raw instanceof Date ? raw : new Date(raw);
      if (isNaN(d.getTime())) return false;
      if (!dashboardPeriodRange) return true; // all-time
      return d >= dashboardPeriodRange.from && d <= dashboardPeriodRange.to;
    };
    const woDen = (workOrdersData as EnrichedWorkOrder[])
      .filter(wo => wo && !wo.isExecution && inRange(wo.dueDate ?? null))
      .length;
    const crNumeratorList = changeRequestsData
      .filter(cr => inRange(cr.createdAt ?? null));
    const num = crNumeratorList.length;
    const percent = woDen > 0 ? Math.round((num / woDen) * 100) : 0;
    return { numerator: num, denominator: woDen, percent, changeRequestsFull: crNumeratorList };
  }, [workOrdersData, changeRequestsData, dashboardPeriodRange]);

  // Task #104: Modify PMS Requests donut — split the in-period change requests
  // by approval status. Draft requests are excluded entirely (not yet
  // submitted), per product direction. Only non-zero statuses render as slices.
  const modifyPmsDonutData = useMemo(() => {
    const order: { status: string; color: string }[] = [
      { status: 'Pending Approval', color: '#2563eb' },
      { status: 'Approved',         color: '#5dc86f' },
      { status: 'Rejected',         color: '#ff6961' },
      { status: 'Returned',         color: '#f1c40f' },
    ];
    const groups = new Map<string, ChangeRequest[]>(order.map(o => [o.status, []]));
    for (const cr of modifyPmsPeriodKPIs.changeRequestsFull) {
      const label = mapCrStatusLabel(cr.status);
      if (label === 'Draft') continue; // excluded from donut and total
      const arr = groups.get(label);
      if (arr) arr.push(cr);
    }
    const data = order
      .map(o => ({ status: o.status, color: o.color, count: groups.get(o.status)?.length ?? 0, requests: groups.get(o.status) ?? [] }))
      .filter(d => d.count > 0);
    const total = data.reduce((sum, d) => sum + d.count, 0);
    return { data, total };
  }, [modifyPmsPeriodKPIs.changeRequestsFull]);

  // Task #80/#104: While the CR list modal is open (donut drilldown), keep its
  // contents in sync with the same period filter. If a status slice was
  // clicked, re-apply that status filter so refetches don't widen the list.
  useEffect(() => {
    if (!crListModalOpenRef.current) return;
    setCrListModal(prev => {
      const next = prev.statusFilter
        ? modifyPmsPeriodKPIs.changeRequestsFull.filter(cr => mapCrStatusLabel(cr.status) === prev.statusFilter)
        : modifyPmsPeriodKPIs.changeRequestsFull;
      return { ...prev, changeRequests: next };
    });
  }, [modifyPmsPeriodKPIs.changeRequestsFull]);

  // Task #81: Top 5 reasons chart driven by the global dashboardPeriod
  // filter (replaces YTD-only logic). In-period predicate matches the
  // Postponed gauge / Modify PMS denominator: non-execution WO whose
  // dueDate falls within the selected window. Cleared period = all-time.
  const top5ReasonsData = useMemo(() => {
    const inRange = (raw: string | Date | null | undefined) => {
      if (!raw) return false;
      const d = raw instanceof Date ? raw : new Date(raw);
      if (isNaN(d.getTime())) return false;
      if (!dashboardPeriodRange) return true; // cleared = all-time
      return d >= dashboardPeriodRange.from && d <= dashboardPeriodRange.to;
    };
    const periodWOs = (workOrdersData as EnrichedWorkOrder[]).filter(wo => {
      if (!wo || wo.isExecution) return false;
      return inRange(wo.dueDate ?? null);
    });

    const overdueWOs = periodWOs.filter(wo => wo.computedStatus === 'Overdue');
    const overdueByReason = new Map<string, EnrichedWorkOrder[]>();
    overdueWOs.forEach(wo => {
      const reason = String(wo.overdueReason ?? '').trim();
      if (reason) {
        const arr = overdueByReason.get(reason) || [];
        arr.push(wo);
        overdueByReason.set(reason, arr);
      }
    });
    const overdueTop5 = Array.from(overdueByReason.entries())
      .map(([reason, wos]) => ({ reason, count: wos.length, workOrders: wos }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    const postponedWOs = periodWOs.filter(wo => wo.computedStatus === 'Postponed');
    const postponeByReason = new Map<string, EnrichedWorkOrder[]>();
    postponedWOs.forEach(wo => {
      const reason = String(wo.postponementReason ?? '').trim();
      if (reason) {
        const arr = postponeByReason.get(reason) || [];
        arr.push(wo);
        postponeByReason.set(reason, arr);
      }
    });
    const postponeTop5 = Array.from(postponeByReason.entries())
      .map(([reason, wos]) => ({ reason, count: wos.length, workOrders: wos }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    return { overdueTop5, postponeTop5 };
  }, [workOrdersData, dashboardPeriodRange]);

  const HEADER_BLUE = '#1a3a5c';

  const sectionHeaderBar: React.CSSProperties = {
    background: 'transparent',
    color: '#4a4a4a',
    fontWeight: 700,
    fontSize: '11px',
    textTransform: 'uppercase' as const,
    letterSpacing: '0.8px',
    padding: '16px 4px 12px 4px',
  };

  const subTitle: React.CSSProperties = {
    color: '#4a4a4a',
    fontSize: '11px',
    fontWeight: 700,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.8px',
  };

  const tableHeaderStyle: React.CSSProperties = {
    background: '#1a2b4a',
    color: '#FFFFFF',
    fontWeight: 600,
    fontSize: '11px',
    textTransform: 'uppercase' as const,
    letterSpacing: '0.5px',
    padding: '10px 12px',
  };

  const contentCard: React.CSSProperties = {
    background: '#FFFFFF',
    borderRadius: '8px',
    boxShadow: '0 1px 3px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04)',
    border: '1px solid #f1f5f9',
    padding: '16px',
  };

  const dividerH: React.CSSProperties = {
    borderBottom: '1px solid #f1f5f9',
    margin: '0',
  };

  const statRow: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '10px 16px',
  };

  const dotMatrixVesselData = useMemo(() => {
    if (vessels.length === 0) return [];
    if (!isAllVessels) {
      const selected = vessels.find(v => v.id === effectiveVesselId);
      return selected ? [selected] : [];
    }
    return vessels.slice(0, 8);
  }, [vessels, isAllVessels, effectiveVesselId]);

  const dotMatrixWoQueries = useQueries({
    queries: dotMatrixVesselData.map(vessel => ({
      queryKey: ['/technical/api/work-orders/dot-matrix', vessel.id],
      queryFn: async () => {
        const response = await fetch(`/technical/api/work-orders?vesselId=${vessel.id}`);
        if (!response.ok) return [];
        return response.json();
      },
    })),
  });

  const dotMatrixSparesQueries = useQueries({
    queries: dotMatrixVesselData.map(vessel => ({
      queryKey: ['/technical/api/spares/dot-matrix', vessel.id],
      queryFn: async () => {
        const response = await fetch(`/technical/api/spares/${vessel.id}`);
        if (!response.ok) return [];
        return response.json();
      },
    })),
  });

  const dotMatrixRhQueries = useQueries({
    queries: dotMatrixVesselData.map(vessel => ({
      queryKey: ['/technical/api/running-hours/parents/dot-matrix', vessel.id],
      queryFn: async () => {
        const response = await fetch(`/technical/api/running-hours/parents?vesselId=${vessel.id}`);
        if (!response.ok) return [];
        return response.json();
      },
    })),
  });

  const getDotColor = (vesselIdx: number, metric: string): string => {
    const GREY = '#9ca3af';
    const AMBER = '#F57C00';
    const RED = '#E53935';

    const wos = dotMatrixWoQueries[vesselIdx]?.data || [];
    const spares = dotMatrixSparesQueries[vesselIdx]?.data || [];
    const rhParents = dotMatrixRhQueries[vesselIdx]?.data || [];

    if (metric === 'Work Orders') {
      if (!wos || wos.length === 0) return GREY;
      return GREY;
    }
    if (metric === 'Overdue WOs') {
      if (!wos || wos.length === 0) return GREY;
      const nonExec = wos.filter((wo: any) => !wo.isExecution);
      const total = nonExec.length;
      if (total === 0) return GREY;
      const overdueCount = nonExec.filter((wo: any) => (wo as any).computedStatus === 'Overdue').length;
      const pct = (overdueCount / total) * 100;
      if (pct > 30) return RED;
      if (pct >= 10) return AMBER;
      return GREY;
    }
    if (metric === 'Low Stock') {
      if (!spares || spares.length === 0) return GREY;
      const lowCount = spares.filter((s: any) => {
        const rob = typeof s.rob === 'number' ? s.rob : parseInt(s.rob) || 0;
        const min = typeof s.min === 'number' ? s.min : parseInt(s.min) || 0;
        return rob <= min && min > 0;
      }).length;
      if (lowCount > 100) return RED;
      if (lowCount >= 50) return AMBER;
      return GREY;
    }
    if (metric === 'Spares') {
      if (!spares || spares.length === 0) return GREY;
      return GREY;
    }
    if (metric === 'Running Hrs') {
      if (!rhParents || rhParents.length === 0) return GREY;
      const now = new Date();
      const ninetyDaysAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
      const hasStale = rhParents.every((p: any) => {
        if (!p.lastUpdated) return true;
        return new Date(p.lastUpdated) < ninetyDaysAgo;
      });
      if (hasStale) return RED;
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      const allModerate = rhParents.every((p: any) => {
        if (!p.lastUpdated) return true;
        const d = new Date(p.lastUpdated);
        return d < thirtyDaysAgo;
      });
      if (allModerate) return AMBER;
      return GREY;
    }
    return GREY;
  };

  const cardStyle = "bg-white rounded-lg shadow-sm border border-gray-200";

  return (
    <div className="flex flex-col" style={{ height: 'calc(100vh - 120px)' }}>
      {/* HEADER ROW — matches Work Orders pattern, directly on background */}
      <div className="flex-shrink-0 space-y-4">
        <div className="flex items-center justify-between relative">
          <h1 className="text-2xl font-bold text-gray-900" data-testid="text-dashboard-title">
            Dashboard
          </h1>

          <div className="absolute left-1/2 -translate-x-1/2 bg-gray-100 rounded-md p-1 flex items-center gap-1">
            <button
              onClick={() => setActiveTab('overview')}
              className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${
                activeTab === 'overview' ? 'bg-[#52baf3] text-white' : 'text-gray-700 hover:bg-gray-200'
              }`}
              data-testid="tab-overview"
            >
              Management
            </button>
            <button
              onClick={() => setActiveTab('management')}
              className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${
                activeTab === 'management' ? 'bg-[#52baf3] text-white' : 'text-gray-700 hover:bg-gray-200'
              }`}
              data-testid="tab-management"
            >
              Operation
            </button>
          </div>

          <div className="flex items-center gap-3">
            {activeTab === 'management' && !isAdminScope ? (
              <TooltipProvider>
                <UITooltip>
                  <TooltipTrigger asChild>
                    <div className={`flex items-center gap-2 ${toggleDisabled ? 'opacity-50' : ''}`} data-testid="toggle-hod-scope">
                      <span
                        className={`text-sm font-medium cursor-pointer transition-colors ${hodScope === 'me' ? 'text-[#1a2b4a]' : 'text-gray-400'}`}
                        onClick={() => !toggleDisabled && setHodScope('me')}
                        data-testid="toggle-label-me"
                      >
                        Me
                      </span>
                      <button
                        onClick={() => !toggleDisabled && setHodScope(hodScope === 'me' ? 'myTeam' : 'me')}
                        className="relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none"
                        style={{ backgroundColor: hodScope === 'myTeam' ? '#52baf3' : '#d1d5db' }}
                        disabled={toggleDisabled}
                        data-testid="toggle-switch-hod-scope"
                      >
                        <span
                          className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transform transition-transform ${hodScope === 'myTeam' ? 'translate-x-6' : 'translate-x-1'}`}
                        />
                      </button>
                      <span
                        className={`text-sm font-medium cursor-pointer transition-colors ${hodScope === 'myTeam' ? 'text-[#1a2b4a]' : 'text-gray-400'}`}
                        onClick={() => !toggleDisabled && setHodScope('myTeam')}
                        data-testid="toggle-label-myteam"
                      >
                        My Team
                      </span>
                    </div>
                  </TooltipTrigger>

                  <TooltipContent data-testid="tooltip-scope-info">
                    {toggleDisabled && fallbackMode === 'own-rank'
                      ? <p>Team scope not configured — showing your own rank's work orders only</p>
                      : toggleDisabled && vesselWideAccessGranted
                      ? <p>Team scope not configured — showing vessel-wide data per your access level</p>
                      : toggleDisabled
                      ? <p>Team scope not configured — hierarchy mapping required</p>
                      : <p>Filters work-order KPIs by assigned rank. Spares, anomalies, and PMS requests remain vessel-wide.</p>
                    }
                  </TooltipContent>
                </UITooltip>
              </TooltipProvider>
            ) : activeTab === 'overview' ? (
              <>
                <div style={{ fontSize: '18px', fontWeight: 700, color: '#1a2b4a' }} data-testid="text-current-year">
                  {dashboardPeriodLabel}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowFilters(!showFilters)}
                  className="h-8 gap-2 bg-white dark:bg-gray-800 text-[#0f172a] dark:text-white border-gray-300 dark:border-gray-600"
                  data-testid="button-toggle-dashboard-filters"
                >
                  <Filter className="h-4 w-4" />
                  Filters
                </Button>
              </>
            ) : null}
          </div>
        </div>

        {activeTab === 'overview' && showFilters && (
        <div className="flex items-center gap-3 flex-wrap" data-testid="bar-fleet-vessel-context">
          <div className="flex items-center gap-2">
            <span className="text-sm text-gray-600 font-medium">Period:</span>
            <PeriodFilter value={dashboardPeriod} onChange={setDashboardPeriod} />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-gray-600 font-medium">Vessel:</span>
            <Select value={mgmtVesselId} onValueChange={handleVesselChange}>
              <SelectTrigger className="w-[180px]" data-testid="select-context-vessel">
                <SelectValue placeholder="Select vessel" />
              </SelectTrigger>
              <SelectContent>
                {scopeValue === 'my' ? (
                  <>
                    <SelectItem value="my" data-testid="option-vessel-my-all">All My Vessels</SelectItem>
                    {assignedVessels.map(v => (
                      <SelectItem key={v.id} value={v.id} data-testid={`option-vessel-${v.id}`}>{v.name}</SelectItem>
                    ))}
                  </>
                ) : (
                  <>
                    <SelectItem value="all" data-testid="option-vessel-all">All Vessels</SelectItem>
                    {vessels.map(v => (
                      <SelectItem key={v.id} value={v.id} data-testid={`option-vessel-${v.id}`}>{v.name}</SelectItem>
                    ))}
                  </>
                )}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-gray-600 font-medium">Scope:</span>
            <Select value={scopeValue} onValueChange={(val) => handleScopeChange(val as 'all' | 'my')}>
              <SelectTrigger className="w-[140px]" data-testid="select-vessel-scope">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" data-testid="toggle-all-vessels">All Vessel</SelectItem>
                <SelectItem value="my" data-testid="toggle-my-vessel">My Vessel</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <Select value={selectedCriticality} onValueChange={setSelectedCriticality}>
            <SelectTrigger className="w-32" data-testid="select-criticality">
              <SelectValue placeholder="Criticality" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="critical">Critical</SelectItem>
              <SelectItem value="non-critical">Non-Critical</SelectItem>
            </SelectContent>
          </Select>

          <Button
            variant="outline"
            className="text-gray-600"
            onClick={() => {
              setSelectedCriticality("");
              // Reset to the default scope/vessel: All Vessel scope, entire
              // fleet aggregate. Keeps Scope and Vessel selection consistent
              // with the explicit scope model.
              handleScopeChange('all');
            }}
            data-testid="button-clear-dashboard-filters"
          >
            Clear
          </Button>

          <div className="ml-auto">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowBenchmarking(true)}
              className="h-8 gap-2 bg-white dark:bg-gray-800 text-[#0f172a] dark:text-white border-gray-300 dark:border-gray-600"
              data-testid="button-open-benchmarking"
            >
              <BarChart3 className="h-4 w-4" />
              Benchmarking
            </Button>
          </div>
        </div>
        )}
      </div>
      {/* MAIN CONTENT */}
      <div className="flex-1 overflow-y-auto mt-4" style={{ background: '#f8fafc' }}>

        {/* OPERATION TAB */}
        {activeTab === 'management' && (
          <div className="px-4 pt-3 pb-2 flex flex-col" style={{ height: 'calc(100% - 0px)' }} data-testid="section-operation-dashboard">
            {(isWorkOrdersLoading || isSparesLoading) ? (
              <div className="flex items-center justify-center" style={{ minHeight: '300px' }}>
                <Loader2 className="w-8 h-8 animate-spin text-gray-400" />
                <span className="ml-3 text-gray-500">Loading operation data...</span>
              </div>
            ) : (
              <>
                {!isAdminScope && scopeNotConfigured && !isAllVessels && fallbackMode === 'own-rank' && (
                  <div className="flex items-center gap-2 px-3 py-1.5 mb-2 bg-amber-50 border border-amber-200 rounded text-xs text-amber-700" data-testid="banner-scope-own-rank-fallback">
                    <Info className="h-3.5 w-3.5 flex-shrink-0" />
                    <span>Hierarchy mapping is not configured for this vessel/user. Showing work orders assigned to your own rank only.</span>
                  </div>
                )}
                {!isAdminScope && scopeNotConfigured && !isAllVessels && fallbackMode !== 'own-rank' && vesselWideAccessGranted && (
                  <div className="flex items-center gap-2 px-3 py-1.5 mb-2 bg-amber-50 border border-amber-200 rounded text-xs text-amber-700" data-testid="banner-scope-not-configured">
                    <Info className="h-3.5 w-3.5 flex-shrink-0" />
                    <span>Team scope not configured for this vessel/user. Showing standard vessel-wide data per your existing access level.</span>
                  </div>
                )}
                {!isAdminScope && scopeNotConfigured && !isAllVessels && fallbackMode !== 'own-rank' && !vesselWideAccessGranted && (
                  <div className="flex items-center gap-2 px-3 py-1.5 mb-2 bg-red-50 border border-red-200 rounded text-xs text-red-700" data-testid="banner-scope-restricted">
                    <Info className="h-3.5 w-3.5 flex-shrink-0" />
                    <span>Team filtering could not be applied — hierarchy mapping is not configured for this user/vessel and vessel-wide access is not permitted. Contact your administrator to set up org chart mapping.</span>
                  </div>
                )}
                {!isAdminScope && isScopeActive && (
                  <div className="flex items-center gap-2 px-3 py-1.5 mb-2 bg-blue-50 border border-blue-200 rounded text-xs text-blue-600" data-testid="banner-scope-active">
                    <Info className="h-3.5 w-3.5 flex-shrink-0" />
                    <span>
                      Showing <strong>{hodScope === 'me' ? 'Me' : 'My Team'}</strong> scope.
                      Work-order KPIs are filtered by assigned rank hierarchy.
                      Spares, anomalies, and PMS requests remain vessel-wide.
                    </span>
                  </div>
                )}
                <div className="flex items-stretch gap-3 mb-3" data-testid="section-operation-top">
                  <div className="flex items-center gap-3 flex-shrink-0" data-testid="card-operation-wo-donut">
                    {operationDonutData.length > 0 ? (
                      <div className="flex items-center gap-1">
                        <div style={{ width: 130, height: 120 }}>
                          <ResponsiveContainer width="100%" height="100%">
                            <PieChart>
                              <Pie
                                data={operationDonutData}
                                dataKey="count"
                                nameKey="status"
                                cx="50%"
                                cy="50%"
                                innerRadius={35}
                                outerRadius={58}
                                paddingAngle={2}
                                cursor="pointer"
                                onClick={(_: unknown, index: number) => {
                                  const segment = operationDonutData[index];
                                  if (!segment) return;
                                  const filterMap: Record<string, OperationCardFilter> = {
                                    'Overdue': 'donut-overdue',
                                    'Due': 'donut-due',
                                    'Scheduled': 'donut-planned',
                                  };
                                  const newFilter = filterMap[segment.status];
                                  if (newFilter) {
                                    setSelectedOpCard(prev => prev === newFilter ? 'overdue' : newFilter);
                                  }
                                }}
                                label={({ cx, cy, midAngle, innerRadius, outerRadius, payload }: { cx: number; cy: number; midAngle: number; innerRadius: number; outerRadius: number; payload: { count: number } }) => {
                                  const RADIAN = Math.PI / 180;
                                  const radius = innerRadius + (outerRadius - innerRadius) * 0.5;
                                  const x = cx + radius * Math.cos(-midAngle * RADIAN);
                                  const y = cy + radius * Math.sin(-midAngle * RADIAN);
                                  return (
                                    <text x={x} y={y} fill="#fff" textAnchor="middle" dominantBaseline="central" fontSize={9} fontWeight="bold">
                                      {payload.count}
                                    </text>
                                  );
                                }}
                                labelLine={false}
                              >
                                {operationDonutData.map((entry, index) => (
                                  <Cell key={`op-cell-${index}`} fill={entry.color} stroke={entry.color} />
                                ))}
                              </Pie>
                            </PieChart>
                          </ResponsiveContainer>
                        </div>
                        <div className="flex flex-col gap-0.5">
                          <span className="text-xs font-semibold text-gray-700">Work Orders</span>
                          {[
                            { status: 'Scheduled', color: '#9E9E9E' },
                            { status: 'Due', color: '#FF964f' },
                            { status: 'Overdue', color: '#ff6961' },
                          ].map(item => (
                            <div key={item.status} className="flex items-center gap-1.5">
                              <span className="inline-block w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: item.color }} />
                              <span className="text-[10px] text-gray-500">{item.status}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-center" style={{ width: 120, height: 70, color: '#9E9E9E', fontSize: '11px' }}>No WOs</div>
                    )}
                  </div>

                  <div className="flex-1 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-7 gap-2" data-testid="section-operation-kpi-cards">
                    {([
                      { key: 'overdue' as OperationCardFilter, label: 'Overdue WO', value: operationKPIs.overdueCount, borderColor: 'border-l-red-500', textColor: 'text-red-600', testId: 'card-kpi-overdue-wo', valueTestId: 'kpi-overdue-wo', rankScoped: true },
                      { key: 'overdue-critical' as OperationCardFilter, label: 'Overdue WO – Critical Eqpt', value: operationKPIs.overdueCriticalCount, borderColor: 'border-l-red-500', textColor: 'text-red-600', testId: 'card-kpi-overdue-wo-critical', valueTestId: 'kpi-overdue-wo-critical', rankScoped: true },
                      { key: 'planned-today' as OperationCardFilter, label: 'WO – Planned for Today', value: operationKPIs.plannedTodayCount, borderColor: 'border-l-green-500', textColor: 'text-green-600', testId: 'card-kpi-planned-today', valueTestId: 'kpi-planned-today', rankScoped: true },
                      { key: 'critical-spares' as OperationCardFilter, label: 'Critical Spares Low', value: operationKPIs.criticalSparesLowCount, borderColor: 'border-l-orange-500', textColor: 'text-orange-600', testId: 'card-kpi-critical-spares-low', valueTestId: 'kpi-critical-spares-low', rankScoped: false },
                      { key: 'pending-approvals' as OperationCardFilter, label: 'Pending Approvals', value: operationKPIs.pendingApprovalCount, borderColor: 'border-l-orange-500', textColor: 'text-orange-600', testId: 'card-kpi-pending-approvals', valueTestId: 'kpi-pending-approvals', rankScoped: true },
                      { key: 'anomalies' as OperationCardFilter, label: 'W.O Anomalies', value: operationKPIs.anomalyCount, borderColor: 'border-l-orange-500', textColor: 'text-orange-600', testId: 'card-kpi-wo-anomalies', valueTestId: 'kpi-wo-anomalies', rankScoped: false },
                      { key: 'modify-pms' as OperationCardFilter, label: 'Modify PMS Requests', value: operationKPIs.openChangeRequests, borderColor: 'border-l-gray-400', textColor: 'text-gray-600', testId: 'card-kpi-modify-pms-requests', valueTestId: 'kpi-modify-pms-requests', rankScoped: false },
                    ]).filter(card => !isVessel || (card.key !== 'pending-approvals' && card.key !== 'anomalies' && card.key !== 'modify-pms')).map(card => (
                      <Card
                        key={card.key}
                        className={`cursor-pointer transition-shadow bg-white border-0 border-l-4 ${card.borderColor} ${!isDonutFilter && selectedOpCard === card.key ? 'ring-2 ring-blue-400 shadow-md' : 'hover:shadow-lg'} flex min-h-[120px]`}
                        onClick={() => setSelectedOpCard(card.key)}
                        data-testid={card.testId}
                      >
                        <CardContent className="py-2 px-3 flex flex-col justify-start flex-1">
                          <p className="font-medium text-gray-600 text-[14px]">{card.label}</p>
                          <p className={`text-xl font-bold mt-0.5 ${card.textColor}`} data-testid={card.valueTestId}>{card.value}</p>
                          {card.key === 'pending-approvals' && !isHeadOfDept && (operationKPIs.postponementCount > 0 || operationKPIs.l2ReviewCount > 0) && (
                            <p className="text-[10px] text-gray-500 mt-0.5 leading-tight" data-testid="kpi-pending-approvals-breakdown">
                              {operationKPIs.postponementCount > 0 && <span>{operationKPIs.postponementCount} Postponement</span>}
                              {operationKPIs.postponementCount > 0 && operationKPIs.l2ReviewCount > 0 && <span className="mx-0.5">·</span>}
                              {operationKPIs.l2ReviewCount > 0 && <span>{operationKPIs.l2ReviewCount} Level 2 Review</span>}
                            </p>
                          )}
                          <span className={`text-[9px] mt-auto ${!isAdminScope && isScopeActive && card.rankScoped ? 'text-blue-500' : !isAdminScope && fallbackMode === 'own-rank' && card.rankScoped ? 'text-amber-500' : 'text-gray-400'}`} data-testid={`scope-label-${card.key}`}>
                            {isAdminScope
                              ? 'Vessel-wide'
                              : isScopeActive && card.rankScoped
                              ? (hodScope === 'me' ? 'Filtered: Me' : 'Filtered: My Team')
                              : fallbackMode === 'own-rank' && card.rankScoped
                              ? 'Own rank'
                              : 'Vessel-wide'}
                          </span>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                </div>

                <div className="flex-1 flex flex-col min-h-0">
                  <div className="flex items-center justify-between mb-2">
                    <h2 className="text-base font-semibold text-gray-800" data-testid="text-operation-table-title">{operationTableTitle}</h2>
                    {!isNonWOCard && selectedOpCard !== 'pending-approvals' && selectedOpCard !== 'critical-spares' && selectedOpCard !== 'modify-pms' && operationTableData.length > 0 && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 gap-1.5 text-xs border-[#e1e8ed] text-[#8798ad]"
                        onClick={() => {
                          const columns: TableColumn[] = [
                            { header: 'Component', field: 'component', width: 30 },
                            { header: 'Work Order No', field: 'workOrderNo', width: 30 },
                            { header: 'Job Title', field: 'jobTitle', width: 40 },
                            { header: 'Due Date', field: 'dueDate', width: 18 },
                            { header: 'Status', field: 'status', width: 15 },
                            { header: 'Criticality', field: 'criticality', width: 15 },
                          ];
                          const safeFormatDate = (d: string | null | undefined) => {
                            if (!d) return '-';
                            const parsed = parseFlexibleDate(d);
                            if (!parsed) return d;
                            try { return format(parsed, 'dd-MMM-yyyy'); } catch { return d; }
                          };
                          const rows = operationTableData.map(wo => ({
                            component: wo.component || '-',
                            workOrderNo: wo.workOrderNo || '-',
                            jobTitle: wo.jobTitle || '-',
                            dueDate: safeFormatDate(wo.dueDate),
                            status: (wo as EnrichedWorkOrder).computedStatus || wo.status || '-',
                            criticality: (wo as EnrichedWorkOrder).jobPriority || '-',
                          }));
                          pdfReportGenerator.generateReport(
                            {
                              title: operationTableTitle,
                              subtitle: `Total: ${operationTableData.length} work order${operationTableData.length !== 1 ? 's' : ''}`,
                              orientation: 'landscape',
                            },
                            columns,
                            rows
                          );
                        }}
                        data-testid="button-export-operation-table"
                      >
                        <Download className="h-3 w-3" />
                        Export
                      </Button>
                    )}
                  </div>

                  {isNonWOCard ? (
                    <div className="flex-1 overflow-auto border border-gray-200 rounded-lg bg-white">
                      <ComplianceAnomalyPanel
                        vesselId={effectiveVesselId}
                        superintendentSummary={superintendentSummary}
                        onNavigateToSuperintendent={() => {
                          const returnParams = new URLSearchParams({
                            dashboardTab: activeTab,
                            dashboardVesselId: effectiveVesselId,
                            dashboardScope: mgmtScope,
                          });
                          const returnTo = `/pms/dashboard?${returnParams.toString()}`;
                          setLocation(`/pms/superintendent?returnTo=${encodeURIComponent(returnTo)}`);
                        }}
                      />
                    </div>
                  ) : selectedOpCard === 'pending-approvals' ? (
                    <div className="flex-1 overflow-auto border border-gray-200 rounded-lg bg-white" data-testid="section-op-pending-approvals">
                      <div style={{ padding: '10px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid #E0E0E0' }}>
                        <span style={{ fontSize: '13px', fontWeight: 500, color: '#212121' }}>
                          {isHeadOfDept
                            ? `${operationKPIs.pendingApprovalCount} work order${operationKPIs.pendingApprovalCount !== 1 ? 's' : ''} awaiting your approval`
                            : `${operationKPIs.pendingApprovalCount} item${operationKPIs.pendingApprovalCount !== 1 ? 's' : ''} pending office review`
                          }
                        </span>
                      </div>
                      {/* 2-Dec-2026: work order form approvals this user can act on (Type: Form Approval) */}
                      <FormApprovalsPending enabled={!isVessel} />
                      {/* 9-Dec-2026, Work Order Batching: batches among the pending approvals, opened as one */}
                      <BatchPendingStrip
                        rows={operationKPIs.pendingApprovalWOs as any}
                        canDecide={!isVessel}
                        onDone={() => queryClient.invalidateQueries({ queryKey: ['/technical/api/scoped-operation-data'] })}
                      />
                      {isHeadOfDept && pendingSelectedIds.size > 0 && (
                        <div className="flex items-center gap-2 px-4 py-2 bg-blue-50 border-b border-gray-200" data-testid="toolbar-hod-bulk-actions">
                          <span className="text-xs text-gray-600">{pendingSelectedIds.size} selected</span>
                          <Button
                            size="sm"
                            className="h-7 text-xs bg-[#1E5A8E] hover:bg-[#174a78] text-white"
                            disabled={approveMutation.isPending || rejectMutation.isPending}
                            onClick={() => setPendingBulkConfirmApprove(true)}
                            data-testid="button-hod-bulk-approve-selected"
                          >
                            <CheckCircle className="h-3.5 w-3.5 mr-1" />
                            Approve Selected
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs border-red-400 text-red-600 hover:bg-red-50 hover:text-red-700"
                            disabled={approveMutation.isPending || rejectMutation.isPending}
                            onClick={() => setRejectDialog({ open: true, type: 'wo', id: '__bulk__', label: `${pendingSelectedIds.size} work order${pendingSelectedIds.size !== 1 ? 's' : ''}` })}
                            data-testid="button-hod-bulk-reject-selected"
                          >
                            <XCircle className="h-3.5 w-3.5 mr-1" />
                            Reject Selected
                          </Button>
                        </div>
                      )}
                      <div style={{ height: 'calc(100vh - 360px)', minHeight: '360px' }} data-testid="ag-grid-op-pending-approvals-wrap">
                        <WOAgGridTable
                          columnDefs={isHeadOfDept ? hodPendingApprovalColumnDefs : officePendingUnifiedColumnDefs}
                          rowData={operationKPIs.pendingApprovalWOs}
                          height="100%"
                          rowHeight={52}
                          rowSelection={isHeadOfDept ? "multiple" : undefined}
                          onSelectionChanged={isHeadOfDept ? handlePendingSelectionChanged : undefined}
                          // Bulk approval is for ON-TIME completions only: tiered/locked or
                          // missed-cycle WOs need per-WO remarks (Layer 5) — server refuses
                          // them in bulk; making the rows unselectable is the UX side.
                          isRowSelectable={isHeadOfDept ? ((node: any) => {
                            const wo = node.data;
                            if (!wo) return false;
                            // A work order of a batch is approved from the batch (Open batch), not by Approve Selected.
                            if ((wo as any).batchRole) return false;
                            return (!wo.approvalTier || wo.approvalTier === 'standard') && (wo.missedCycles ?? 0) === 0;
                          }) : undefined}
                          noRowsMessage={isHeadOfDept ? "No work orders pending your approval" : "No items pending office review"}
                          testId="ag-grid-op-pending-approvals"
                          getRowId={(params) => String(params.data.id)}
                          getRowClass={(params) => {
                            const id = params.data?.id;
                            return id ? `row-op-pending-approval-wo-${id}` : undefined;
                          }}
                        />
                      </div>
                    </div>
                  ) : selectedOpCard === 'critical-spares' ? (
                    <div className="flex-1 overflow-auto border border-gray-200 rounded-lg bg-white" data-testid="section-op-critical-spares">
                      <div style={{ padding: '10px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid #E0E0E0' }}>
                        <span style={{ fontSize: '13px', fontWeight: 500, color: '#212121' }}>
                          {operationKPIs.criticalSparesLowCount} critical spare{operationKPIs.criticalSparesLowCount !== 1 ? 's' : ''} with low stock
                        </span>
                        {operationKPIs.criticalSparesLowCount > 0 && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 gap-1.5 text-xs border-[#e1e8ed] text-[#8798ad]"
                            onClick={() => {
                              const columns: TableColumn[] = [
                                { header: 'Vessel', field: 'vessel', width: 20 },
                                { header: 'Part Code', field: 'partCode', width: 20 },
                                { header: 'Part Name', field: 'partName', width: 40 },
                                { header: 'Component', field: 'component', width: 30 },
                                { header: 'ROB', field: 'rob', width: 12 },
                                { header: 'Min', field: 'min', width: 12 },
                                { header: 'Stock Status', field: 'stockStatus', width: 15 },
                                { header: 'Criticality', field: 'criticality', width: 15 },
                              ];
                              const rows = operationKPIs.criticalSparesLowList.map(spare => ({
                                vessel: (spare.vesselId ? vessels.find(v => v.id === spare.vesselId)?.name : undefined) || '-',
                                partCode: spare.partCode || spare.partNumber || '-',
                                partName: spare.partName || '-',
                                component: spare.componentName || '-',
                                rob: spare.rob?.toString() || '0',
                                min: spare.min?.toString() || '0',
                                stockStatus: getStockStatus(spare.rob, spare.min).label,
                                criticality: String(spare.critical ?? '-'),
                              }));
                              pdfReportGenerator.generateReport(
                                { title: 'Critical Spares Low', subtitle: `Total: ${rows.length} spare${rows.length !== 1 ? 's' : ''}`, orientation: 'landscape' },
                                columns,
                                rows
                              );
                            }}
                            data-testid="button-op-export-critical-spares"
                          >
                            <Download className="h-3 w-3" />
                            Export
                          </Button>
                        )}
                      </div>
                      <div style={{ height: 'calc(100vh - 360px)', minHeight: '360px' }} data-testid="ag-grid-op-critical-spares-wrap">
                        <WOAgGridTable
                          columnDefs={criticalSparesColumnDefs}
                          rowData={operationKPIs.criticalSparesLowList}
                          height="100%"
                          noRowsMessage="No critical spares with low stock"
                          testId="ag-grid-op-critical-spares"
                          getRowClass={(params) => params.data?.id ? `row-op-critical-spare-${params.data.id}` : undefined}
                        />
                      </div>
                      <div className="border-t px-4 py-2 text-xs text-gray-500">
                        Total: {operationKPIs.criticalSparesLowCount} spare{operationKPIs.criticalSparesLowCount !== 1 ? 's' : ''}
                      </div>
                    </div>
                  ) : selectedOpCard === 'modify-pms' ? (
                    <div className="flex-1 overflow-auto border border-gray-200 rounded-lg bg-white" data-testid="section-op-modify-pms">
                      <div className="flex items-center justify-between px-4 py-2 border-b border-gray-200">
                        <span className="text-xs font-medium text-gray-700" data-testid="text-op-modify-pms-count">
                          {operationKPIs.openChangeRequests} request{operationKPIs.openChangeRequests !== 1 ? 's' : ''}
                        </span>
                        {operationKPIs.openChangeRequests > 0 && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 gap-1.5 text-xs border-[#e1e8ed] text-[#8798ad]"
                            onClick={() => {
                              const columns: TableColumn[] = [
                                { header: 'Request Title', field: 'title', width: 50 },
                                { header: 'Category', field: 'category', width: 15 },
                                { header: 'Requested By', field: 'requestedBy', width: 20 },
                                { header: 'Date', field: 'date', width: 15 },
                                { header: 'Status', field: 'status', width: 15 },
                              ];
                              const rows = operationKPIs.openChangeRequestsList.map(cr => ({
                                title: cr.title || '-',
                                category: cr.category ? cr.category.charAt(0).toUpperCase() + cr.category.slice(1) : '-',
                                requestedBy: cr.requestedByUserId || '-',
                                date: cr.submittedAt
                                  ? new Date(cr.submittedAt).toLocaleDateString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, ' ')
                                  : new Date(cr.createdAt).toLocaleDateString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, ' '),
                                status: (() => {
                                  const st = cr.status?.toLowerCase();
                                  if (st === 'submitted' || st === 'pending') return 'Pending Approval';
                                  if (st === 'returned') return 'Returned';
                                  if (st === 'draft') return 'Draft';
                                  return cr.status || '-';
                                })(),
                              }));
                              pdfReportGenerator.generateReport(
                                { title: 'Modify PMS Requests', subtitle: `Total: ${rows.length} request${rows.length !== 1 ? 's' : ''}`, orientation: 'landscape' },
                                columns,
                                rows
                              );
                            }}
                            data-testid="button-op-export-modify-pms"
                          >
                            <Download className="h-3 w-3" />
                            Export
                          </Button>
                        )}
                      </div>
                      <div style={{ height: 'calc(100vh - 360px)', minHeight: '360px' }} data-testid="ag-grid-op-modify-pms-wrap">
                        <WOAgGridTable
                          columnDefs={modifyPmsColumnDefs}
                          rowData={operationKPIs.openChangeRequestsList}
                          height="100%"
                          noRowsMessage="No open change requests found"
                          testId="ag-grid-op-modify-pms"
                          onRowClicked={(event) => { if (event.data) setOpDetailChangeRequest(event.data); }}
                          getRowClass={(params) => params.data?.id ? `row-op-change-request-${params.data.id} cursor-pointer` : 'cursor-pointer'}
                        />
                      </div>
                      <div className="border-t px-4 py-2 text-xs text-gray-500">
                        Total: {operationKPIs.openChangeRequests} request{operationKPIs.openChangeRequests !== 1 ? 's' : ''}
                      </div>
                    </div>
                  ) : (
                    <div className="flex-1 min-h-[300px] border border-gray-200 rounded-lg bg-white overflow-hidden">
                      <WOAgGridTable
                        columnDefs={dashboardOpColumnDefs}
                        rowData={operationTableData}
                        height="100%"
                        noRowsMessage="No work orders found"
                        testId="dashboard-op-grid"
                      />
                    </div>
                  )}
                </div>

                {opViewModal.workOrder && (
                  <WorkOrderForm
                    isOpen={opViewModal.open}
                    onClose={() => setOpViewModal({ open: false, workOrder: null })}
                    workOrder={opViewModal.workOrder}
                    mode={opViewModal.mode || 'template'}
                    isApprovalMode={opViewModal.mode === 'execution'}
                  />
                )}

                {/* Postpone Decision Dialog (Plan B) */}
                <Dialog
                  open={postponeDecisionDialog.open}
                  onOpenChange={(isOpen) => {
                    if (!isOpen) setPostponeDecisionDialog({ open: false, wo: null, action: null, remarks: '', submitting: false });
                  }}
                >
                  <DialogContent className="max-w-2xl max-h-[85vh] overflow-hidden flex flex-col" data-testid="dialog-postpone-decision">
                    <DialogHeader className="flex-shrink-0">
                      <DialogTitle>
                        {postponeDecisionDialog.action === 'review'
                          ? 'Review Postponement Request'
                          : postponeDecisionDialog.action === 'approve'
                            ? 'Approve Postponement'
                            : 'Reject Postponement'}
                      </DialogTitle>
                    </DialogHeader>

                    <div className="flex-1 overflow-y-auto px-1">
                      <div className="space-y-3 py-4">
                        {postponeDecisionDialog.wo && postponeWoUuid && (
                          <div data-testid="dashboard-postpone-approval">
                            <ApprovalChainProgress screenId={postponeChainPost.hasChain || !postponeChainRePost.hasChain ? 'pms-wo-postponement' : 'pms-wo-re-postponement'} subjectRef={postponeWoUuid} />
                            <ApprovalProcessSection blocks={[{ title: "Postponement", process: dashPostponeProcess.data?.postponement }, { title: "Re-Postponement", process: dashPostponeProcess.data?.rePostponement }]} />
                          </div>
                        )}
                        {postponeDecisionDialog.wo && (
                          <>
                            <div className="grid grid-cols-2 gap-4">
                              <div className="space-y-1">
                                <Label className="text-sm">Work Order ID</Label>
                                <Input
                                  value={postponeDecisionDialog.wo.workOrderNo || postponeDecisionDialog.wo.templateCode || '—'}
                                  className="bg-gray-50 h-9"
                                  readOnly
                                  data-testid="input-postpone-decision-wo-id"
                                />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-sm">Component</Label>
                                <Input
                                  value={postponeDecisionDialog.wo.component || '—'}
                                  className="bg-gray-50 h-9"
                                  readOnly
                                  data-testid="input-postpone-decision-component"
                                />
                              </div>
                            </div>

                            <div className="space-y-1">
                              <Label className="text-sm">Job Title</Label>
                              <Input
                                value={postponeDecisionDialog.wo.jobTitle || '—'}
                                className="bg-gray-50 h-9"
                                readOnly
                                data-testid="input-postpone-decision-job-title"
                              />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                              <div className="space-y-1">
                                <Label className="text-sm">Original Due Date</Label>
                                <Input
                                  value={postponeDecisionDialog.wo.originalDueDate || postponeDecisionDialog.wo.dueDate || '—'}
                                  className="bg-gray-50 h-9"
                                  readOnly
                                  data-testid="input-postpone-decision-original-due"
                                />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-sm">Requested New Date</Label>
                                <Input
                                  value={(postponeDecisionDialog.wo as any).postponeRequestedDate || '—'}
                                  className="bg-gray-50 h-9"
                                  readOnly
                                  data-testid="input-postpone-decision-requested-date"
                                />
                              </div>
                            </div>

                            <div className="space-y-1">
                              <Label className="text-sm">Reason for Postponement</Label>
                              <Input
                                value={postponeDecisionDialog.wo.postponementReason || '—'}
                                className="bg-gray-50 h-9"
                                readOnly
                                data-testid="input-postpone-decision-reason"
                              />
                            </div>

                            <div className="space-y-1">
                              <Label className="text-sm">Remarks / Additional Details</Label>
                              <p
                                className="text-sm text-gray-900 bg-gray-50 border border-gray-200 rounded px-3 py-2 min-h-[60px]"
                                data-testid="display-postpone-decision-remarks"
                              >
                                {postponeDecisionDialog.wo.postponementRemarks || '—'}
                              </p>
                            </div>
                          </>
                        )}

                        <div className="space-y-1">
                          <Label htmlFor="postpone-decision-approver-remarks" className="text-sm">
                            Approver Remarks <span className="text-red-500">*</span> (required for rejection)
                          </Label>
                          <Textarea
                            id="postpone-decision-approver-remarks"
                            className="text-sm resize-none"
                            rows={3}
                            placeholder="Enter your remarks (required if rejecting)..."
                            value={postponeDecisionDialog.remarks}
                            onChange={(e) => {
                              setPostponeDecisionDialog(prev => ({ ...prev, remarks: e.target.value }));
                              if (postponeRemarksError) setPostponeRemarksError('');
                            }}
                            disabled={postponeDecisionDialog.submitting}
                            data-testid="textarea-postpone-decision-remarks"
                          />
                          {postponeRemarksError && (
                            <p className="text-xs text-red-500 mt-1">{postponeRemarksError}</p>
                          )}
                        </div>

                        <div className="flex justify-end gap-3 pt-4 border-t">
                          <Button
                            variant="outline"
                            onClick={() => {
                              setPostponeRemarksError('');
                              setPostponeDecisionDialog({ open: false, wo: null, action: null, remarks: '', submitting: false });
                            }}
                            disabled={postponeDecisionDialog.submitting}
                            data-testid="button-postpone-decision-cancel"
                          >
                            Cancel
                          </Button>
                          {postponeUserCanActFinal ? (
                            <>
                              {(postponeDecisionDialog.action === 'reject' || postponeDecisionDialog.action === 'review') && (
                                <Button
                                  variant="outline"
                                  className="border-red-400 text-red-600 hover:bg-red-50 hover:text-red-700"
                                  disabled={postponeDecisionDialog.submitting}
                                  onClick={() => {
                                    if (!postponeDecisionDialog.wo) return;
                                    if (!postponeDecisionDialog.remarks.trim()) {
                                      setPostponeRemarksError('Approver remarks are required when rejecting a postponement.');
                                      return;
                                    }
                                    setPostponeDecisionDialog(prev => ({ ...prev, submitting: true }));
                                    postponeRejectMutation.mutate({ id: String(postponeDecisionDialog.wo!.id), remarks: postponeDecisionDialog.remarks });
                                  }}
                                  data-testid={`button-postpone-decision-confirm-${postponeDecisionDialog.action === 'review' ? 'reject' : postponeDecisionDialog.action}`}
                                >
                                  <XCircle className="h-4 w-4 mr-1.5" />
                                  {postponeDecisionDialog.submitting ? 'Rejecting...' : 'Reject'}
                                </Button>
                              )}
                              {(postponeDecisionDialog.action === 'approve' || postponeDecisionDialog.action === 'review') && (
                                <Button
                                  className="bg-[#1E5A8E] hover:bg-[#174a78] text-white"
                                  disabled={postponeDecisionDialog.submitting}
                                  onClick={() => {
                                    if (!postponeDecisionDialog.wo) return;
                                    setPostponeDecisionDialog(prev => ({ ...prev, submitting: true }));
                                    postponeApproveMutation.mutate({ id: String(postponeDecisionDialog.wo!.id), remarks: postponeDecisionDialog.remarks });
                                  }}
                                  data-testid={`button-postpone-decision-confirm-${postponeDecisionDialog.action === 'review' ? 'approve' : postponeDecisionDialog.action}`}
                                >
                                  <CheckCircle className="h-4 w-4 mr-1.5" />
                                  {postponeDecisionDialog.submitting ? 'Approving...' : 'Approve'}
                                </Button>
                              )}
                            </>
                          ) : (
                            <div className="text-sm text-gray-500 italic" data-testid="text-postpone-dashboard-not-approver">
                              <div className="flex items-center gap-2">
                                <Info className="h-4 w-4 flex-shrink-0 text-gray-400" />
                                {postponeEngineChain.hasChain
                                  ? 'You are not an approver for the current step of this postponement.'
                                  : 'This postponement is pending approval.'}
                              </div>
                              <ApprovalNotStartedNote show={!postponeEngineChain.hasChain && !postponeChainPost.isLoading && !postponeChainRePost.isLoading} isShip={false} />
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </DialogContent>
                </Dialog>

                {/* Reviewer Action Dialog — unified Reviewed / Reopen popup */}
                <Dialog
                  open={reviewerActionDialog.open}
                  onOpenChange={(isOpen) => {
                    if (!isOpen) setReviewerActionDialog({ open: false, wo: null, comments: '', submitting: false });
                  }}
                >
                  <DialogContent className="max-w-2xl max-h-[85vh] overflow-hidden flex flex-col" data-testid="dialog-reviewer-action">
                    <DialogHeader className="flex-shrink-0">
                      <DialogTitle>Review Work Order</DialogTitle>
                    </DialogHeader>

                    <div className="flex-1 overflow-y-auto px-1">
                      <div className="space-y-3 py-4">
                        {reviewerActionDialog.wo && (
                          <>
                            <div className="grid grid-cols-2 gap-4">
                              <div className="space-y-1">
                                <Label className="text-sm">Work Order ID</Label>
                                <Input
                                  value={reviewerActionDialog.wo.workOrderNo || `WO-${reviewerActionDialog.wo.id}`}
                                  className="bg-gray-50 h-9"
                                  readOnly
                                  data-testid="input-reviewer-action-wo-id"
                                />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-sm">Component</Label>
                                <Input
                                  value={reviewerActionDialog.wo.component || '—'}
                                  className="bg-gray-50 h-9"
                                  readOnly
                                  data-testid="input-reviewer-action-component"
                                />
                              </div>
                            </div>

                            <div className="space-y-1">
                              <Label className="text-sm">Job Title</Label>
                              <Input
                                value={reviewerActionDialog.wo.jobTitle || '—'}
                                className="bg-gray-50 h-9"
                                readOnly
                                data-testid="input-reviewer-action-job-title"
                              />
                            </div>

                            <div className="space-y-1">
                              <Label className="text-sm">Due Date</Label>
                              <Input
                                value={reviewerActionDialog.wo.dueDate || reviewerActionDialog.wo.originalDueDate || '—'}
                                className="bg-gray-50 h-9"
                                readOnly
                                data-testid="input-reviewer-action-due-date"
                              />
                            </div>
                          </>
                        )}

                        <OfficeReviewProgress view={dialogOfficeReview} />
                        {dialogReviewBlocked && dialogOfficeReview?.cannotActReason && (
                          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800" data-testid="text-reviewer-action-cannot-act">
                            {dialogOfficeReview.cannotActReason}
                          </p>
                        )}
                        {!dialogReviewBlocked && dialogOfficeReview?.actingAsAdmin && (
                          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800" data-testid="text-reviewer-action-admin">
                            You do not hold a waiting reviewer role for this vessel. As Sail Admin your decision completes the review in place of the reviewer roles, and is recorded as a Sail Admin decision.
                          </p>
                        )}

                        <div className="space-y-1">
                          <Label htmlFor="reviewer-action-comments" className="text-sm">{dialogReviewViaWorkflow ? 'Reviewer Comments (required to reject)' : 'Reviewer Comments (optional)'}</Label>
                          <Textarea
                            id="reviewer-action-comments"
                            rows={3}
                            placeholder="Add any comments for the vessel team..."
                            value={reviewerActionDialog.comments}
                            onChange={(e) => setReviewerActionDialog(prev => ({ ...prev, comments: e.target.value }))}
                            disabled={reviewerActionDialog.submitting}
                            className="text-sm resize-none"
                            data-testid="textarea-reviewer-action-comments"
                          />
                        </div>

                        <div className="flex justify-end gap-3 pt-4 border-t">
                          <Button
                            variant="outline"
                            onClick={() => setReviewerActionDialog({ open: false, wo: null, comments: '', submitting: false })}
                            disabled={reviewerActionDialog.submitting}
                            data-testid="button-reviewer-action-cancel"
                          >
                            Cancel
                          </Button>
                          <Button
                            variant="outline"
                            className="border-red-400 text-red-600 hover:bg-red-50 hover:text-red-700"
                            disabled={reviewerActionDialog.submitting || dialogReviewBlocked}
                            onClick={() => {
                              if (!reviewerActionDialog.wo) return;
                              if (dialogReviewViaWorkflow && !reviewerActionDialog.comments.trim()) {
                                toast({ title: 'Reviewer comments required', description: 'Enter the reason in Reviewer Comments before rejecting.', variant: 'destructive' });
                                return;
                              }
                              setReviewerActionDialog(prev => ({ ...prev, submitting: true }));
                              reviewerReopenMutation.mutate({ id: String(reviewerActionDialog.wo!.id), remarks: reviewerActionDialog.comments });
                            }}
                            data-testid="button-reviewer-action-reopen"
                          >
                            {reviewerActionDialog.submitting
                              ? <><Loader2 className="h-4 w-4 animate-spin mr-1.5" />Processing...</>
                              : <><XCircle className="h-4 w-4 mr-1.5" />{dialogReviewViaWorkflow ? 'Reject' : 'Reopen'}</>
                            }
                          </Button>
                          <Button
                            className="bg-[#1E5A8E] hover:bg-[#174a78] text-white"
                            disabled={reviewerActionDialog.submitting || dialogReviewBlocked}
                            onClick={() => {
                              if (!reviewerActionDialog.wo) return;
                              setReviewerActionDialog(prev => ({ ...prev, submitting: true }));
                              reviewerApproveMutation.mutate({ id: String(reviewerActionDialog.wo!.id), comments: reviewerActionDialog.comments });
                            }}
                            data-testid="button-reviewer-action-reviewed"
                          >
                            {reviewerActionDialog.submitting
                              ? <><Loader2 className="h-4 w-4 animate-spin mr-1.5" />Processing...</>
                              : <><CheckCircle className="h-4 w-4 mr-1.5" />{dialogReviewViaWorkflow ? 'Approve' : 'Reviewed'}</>
                            }
                          </Button>
                        </div>
                      </div>
                    </div>
                  </DialogContent>
                </Dialog>

                {opDetailSpare && (
                  <Dialog open={!!opDetailSpare} onOpenChange={(isOpen) => !isOpen && setOpDetailSpare(null)}>
                    <DialogContent className="max-w-lg">
                      <DialogHeader>
                        <DialogTitle className="text-lg font-semibold text-[#0f4c81]">
                          Spare Part Details
                        </DialogTitle>
                      </DialogHeader>
                      <div className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm mt-2">
                        <div>
                          <span className="text-gray-500 text-xs">Vessel</span>
                          <p className="font-medium" data-testid="text-op-detail-vessel">
                            {opDetailSpare.vesselId ? (vessels.find(v => v.id === opDetailSpare.vesselId)?.name || opDetailSpare.vesselId) : '-'}
                          </p>
                        </div>
                        <div>
                          <span className="text-gray-500 text-xs">Part Code</span>
                          <p className="font-medium" data-testid="text-op-detail-part-code">
                            {opDetailSpare.partCode || opDetailSpare.partNumber || '-'}
                          </p>
                        </div>
                        <div className="col-span-2">
                          <span className="text-gray-500 text-xs">Part Name</span>
                          <p className="font-medium" data-testid="text-op-detail-part-name">{opDetailSpare.partName || '-'}</p>
                        </div>
                        <div className="col-span-2">
                          <span className="text-gray-500 text-xs">Component</span>
                          <p className="font-medium" data-testid="text-op-detail-component">{opDetailSpare.componentName || '-'}</p>
                        </div>
                        <div>
                          <span className="text-gray-500 text-xs">ROB</span>
                          <p className="font-medium" data-testid="text-op-detail-rob">{opDetailSpare.rob}</p>
                        </div>
                        <div>
                          <span className="text-gray-500 text-xs">Min</span>
                          <p className="font-medium" data-testid="text-op-detail-min">{opDetailSpare.min}</p>
                        </div>
                        <div>
                          <span className="text-gray-500 text-xs">Stock Status</span>
                          <p data-testid="text-op-detail-stock-status">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium text-white ${getStockStatus(opDetailSpare.rob, opDetailSpare.min).label === 'Low' ? 'bg-red-500' : getStockStatus(opDetailSpare.rob, opDetailSpare.min).label === 'At Min' ? 'bg-orange-500' : 'bg-green-500'}`}>
                              {getStockStatus(opDetailSpare.rob, opDetailSpare.min).label}
                            </span>
                          </p>
                        </div>
                        <div>
                          <span className="text-gray-500 text-xs">Criticality</span>
                          <p data-testid="text-op-detail-criticality">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium text-white ${(opDetailSpare.critical?.toLowerCase() === 'critical' || opDetailSpare.critical?.toLowerCase() === 'yes') ? 'bg-red-500' : 'bg-gray-400'}`}>
                              {opDetailSpare.critical || '-'}
                            </span>
                          </p>
                        </div>
                      </div>
                    </DialogContent>
                  </Dialog>
                )}

              </>
            )}
          </div>
        )}

        {/* OVERVIEW TAB: Card-based Grid Layout */}
        {activeTab === 'overview' && (
          <div className="p-4 space-y-4">

            {myVesselsEmpty && (
              <div
                className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800"
                data-testid="banner-no-assigned-vessels"
              >
                No vessels are assigned to you yet. Switch the Scope to "All Vessel" or contact your administrator to get vessels assigned.
              </div>
            )}

            {/* DASHBOARD GRID: 3 columns (25% / 50% / 25%), 4 explicit rows */}
            <div
              className="grid grid-cols-1 lg:grid-cols-[1fr_2fr_1fr] lg:[grid-template-rows:180px_90px_200px_250px]"
              style={{ gap: '16px' }}
              data-testid="dashboard-grid"
            >

              {/* LEFT COLUMN: Work Orders card — spans all 4 rows */}
              <div
                className={`${cardStyle} lg:[grid-row:1/5] lg:[grid-column:1]`}
                style={{ overflow: 'hidden' }}
                data-testid="column-wo-kpis"
              >
                <div className="p-3">
                  <TooltipProvider delayDuration={200}>
                    <UITooltip>
                      <TooltipTrigger asChild>
                        <div tabIndex={0} className="outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded">
                          <div style={sectionHeaderBar} className="!pt-0 !pb-2">Active O/D W.O (Today) - All Eqpt</div>

                          {/* Row 1: Active Overdue WOs Gauge (today vs all open) */}
                          <SemiCircleGauge
                            value={activeOverdueToday.allOverdue}
                            max={activeOverdueToday.allOpen || 10}
                            color="#e74c3c"
                            arcFillColor={activeOverdueToday.allPercent <= 1 ? '#FFEEAA' : '#e74c3c'}
                            displayValue={`${activeOverdueToday.allPercent}%`}
                            subtitle={`${activeOverdueToday.allOverdue} out of ${activeOverdueToday.allOpen}`}
                            onClick={() => openWoListModal({ title: 'Overdue Work Orders - All Equipment', workOrders: activeOverdueToday.allOverdueFull })}
                            testId="gauge-overdue-wo"
                          />
                          {activeOverdueToday.allOver30 > 0 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openWoListModal({ title: 'Work Orders >30 Days Overdue - All Equipment', workOrders: activeOverdueToday.allOver30Full });
                              }}
                              data-testid="badge-30d-overdue-all"
                              className="mt-1 mx-auto flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-red-50 hover:bg-red-100 border border-red-200 text-[11px] font-medium text-[#e74c3c] focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                            >
                              <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#e74c3c]" />
                              {activeOverdueToday.allOver30} WO &gt;30 days overdue
                            </button>
                          )}
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="top" data-testid="tooltip-active-od-formula-all">
                        Active Overdue % = (Current overdue WO / Total open WO) × 100
                      </TooltipContent>
                    </UITooltip>
                  </TooltipProvider>

                  <div style={dividerH} />

                  {/* Row 2: WO Status Distribution Donut — Task #83: tooltip */}
                  <TooltipProvider delayDuration={200}>
                    <UITooltip>
                      <TooltipTrigger asChild>
                        <div tabIndex={0} className="outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded">
                  <div style={subTitle} className="mb-1 mt-2">WO Status - All Eqpt</div>
                  <div style={{ height: '170px' }} data-testid="card-wo-status-chart">
                    {workOrderStatusChartData.length > 0 ? (
                      <ResponsiveContainer width="100%" height={170}>
                        <PieChart>
                          <Pie
                            data={workOrderStatusChartData}
                            dataKey="count"
                            nameKey="status"
                            cx="50%"
                            cy="45%"
                            innerRadius={35}
                            outerRadius={58}
                            paddingAngle={2}
                            label={({ cx, cy, midAngle, innerRadius, outerRadius, payload }: { cx: number; cy: number; midAngle: number; innerRadius: number; outerRadius: number; payload: { count: number } }) => {
                              const RADIAN = Math.PI / 180;
                              const radius = innerRadius + (outerRadius - innerRadius) * 0.5;
                              const x = cx + radius * Math.cos(-midAngle * RADIAN);
                              const y = cy + radius * Math.sin(-midAngle * RADIAN);
                              return (
                                <text x={x} y={y} fill="#fff" textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight="bold">
                                  {payload.count}
                                </text>
                              );
                            }}
                            labelLine={false}
                            onClick={(_data: Record<string, unknown>, index: number) => {
                              const entry = workOrderStatusChartData[index];
                              if (!entry) return;
                              const ids = woStatusByPeriodData?.all?.[entry.slice]?.woIds;
                              const wos = resolveWosByIds(ids);
                              openWoListModal({ title: `${entry.status} Work Orders - All Equipment`, workOrders: wos });
                            }}
                            cursor="pointer"
                          >
                            {workOrderStatusChartData.map((entry, index) => (
                              <Cell key={`wo-cell-${index}`} fill={entry.color} stroke={entry.color} />
                            ))}
                          </Pie>
                          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: '10px', paddingTop: '2px' }} />
                        </PieChart>
                      </ResponsiveContainer>
                    ) : (
                      <div className="h-full flex items-center justify-center" style={{ color: '#9E9E9E', fontSize: '11px' }}>No work orders to display</div>
                    )}
                  </div>
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-xs text-xs leading-relaxed" data-testid="tooltip-wo-status-all-formula">
                        <div>Distribution of work orders by status across all equipment for the selected period.</div>
                        <div className="mt-1">Slices use mutually-exclusive precedence: Overdue &gt; Postponed &gt; Completed &gt; Due &gt; Scheduled — each WO is counted once in its highest-precedence state during the window.</div>
                        <div className="mt-1">Click a slice to see the underlying work orders.</div>
                        <div className="mt-1 font-medium">Period: {dashboardPeriodLabel}</div>
                      </TooltipContent>
                    </UITooltip>
                  </TooltipProvider>

                  <div style={dividerH} />

                  {/* Row 3: Overdue WO Critical gauge */}
                  <TooltipProvider delayDuration={200}>
                    <UITooltip>
                      <TooltipTrigger asChild>
                        <div tabIndex={0} className="outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded">
                          <div style={subTitle} className="mb-1 mt-2">Active O/D W.O (Today) - Critical Eqpt</div>
                          <SemiCircleGauge
                            value={activeOverdueToday.criticalOverdue}
                            max={activeOverdueToday.criticalOpen || 10}
                            color="#e74c3c"
                            arcFillColor={activeOverdueToday.criticalPercent <= 1 ? '#FFEEAA' : '#e74c3c'}
                            displayValue={`${activeOverdueToday.criticalPercent}%`}
                            subtitle={`${activeOverdueToday.criticalOverdue} out of ${activeOverdueToday.criticalOpen}`}
                            onClick={() => openWoListModal({ title: 'Overdue Work Orders - Critical Equipment', workOrders: activeOverdueToday.criticalOverdueFull })}
                            testId="gauge-overdue-wo-critical"
                          />
                          {activeOverdueToday.criticalOver30 > 0 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openWoListModal({ title: 'Work Orders >30 Days Overdue - Critical Equipment', workOrders: activeOverdueToday.criticalOver30Full });
                              }}
                              data-testid="badge-30d-overdue-critical"
                              className="mt-1 mx-auto flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-red-50 hover:bg-red-100 border border-red-200 text-[11px] font-medium text-[#e74c3c] focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                            >
                              <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#e74c3c]" />
                              {activeOverdueToday.criticalOver30} WO &gt;30 days overdue
                            </button>
                          )}
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="top" data-testid="tooltip-active-od-formula-critical">
                        Active Overdue % = (Current overdue WO / Total open WO) × 100
                      </TooltipContent>
                    </UITooltip>
                  </TooltipProvider>

                  <div style={dividerH} />

                  {/* Row 4: WO Status Critical donut — Task #83: tooltip */}
                  <TooltipProvider delayDuration={200}>
                    <UITooltip>
                      <TooltipTrigger asChild>
                        <div tabIndex={0} className="outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded">
                  <div style={subTitle} className="mb-1 mt-2">WO STATUS - CRITICAL EQPT.</div>
                  <div style={{ height: '170px' }} data-testid="card-wo-status-critical-chart">
                    {criticalWorkOrderStatusChartData.length > 0 ? (
                      <ResponsiveContainer width="100%" height={170}>
                        <PieChart>
                          <Pie
                            data={criticalWorkOrderStatusChartData}
                            dataKey="count"
                            nameKey="status"
                            cx="50%"
                            cy="45%"
                            innerRadius={35}
                            outerRadius={58}
                            paddingAngle={2}
                            label={({ cx, cy, midAngle, innerRadius, outerRadius, payload }: { cx: number; cy: number; midAngle: number; innerRadius: number; outerRadius: number; payload: { count: number } }) => {
                              const RADIAN = Math.PI / 180;
                              const radius = innerRadius + (outerRadius - innerRadius) * 0.5;
                              const x = cx + radius * Math.cos(-midAngle * RADIAN);
                              const y = cy + radius * Math.sin(-midAngle * RADIAN);
                              return (
                                <text x={x} y={y} fill="#fff" textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight="bold">
                                  {payload.count}
                                </text>
                              );
                            }}
                            labelLine={false}
                            onClick={(_data: Record<string, unknown>, index: number) => {
                              const entry = criticalWorkOrderStatusChartData[index];
                              if (!entry) return;
                              const ids = woStatusByPeriodData?.critical?.[entry.slice]?.woIds;
                              const wos = resolveWosByIds(ids);
                              openWoListModal({ title: `${entry.status} Work Orders - Critical Equipment`, workOrders: wos });
                            }}
                            cursor="pointer"
                          >
                            {criticalWorkOrderStatusChartData.map((entry, index) => (
                              <Cell key={`wo-critical-cell-${index}`} fill={entry.color} stroke={entry.color} />
                            ))}
                          </Pie>
                          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: '10px', paddingTop: '2px' }} />
                        </PieChart>
                      </ResponsiveContainer>
                    ) : (
                      <div className="h-full flex items-center justify-center" style={{ color: '#9E9E9E', fontSize: '11px' }}>No critical work orders to display</div>
                    )}
                  </div>
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-xs text-xs leading-relaxed" data-testid="tooltip-wo-status-critical-formula">
                        <div>Distribution of work orders by status for critical equipment only, using the same mutually-exclusive precedence as the All-Eqpt donut: Overdue &gt; Postponed &gt; Completed &gt; Due &gt; Scheduled.</div>
                        <div className="mt-1">Click a slice to see the underlying work orders.</div>
                        <div className="mt-1 font-medium">Period: {dashboardPeriodLabel}</div>
                      </TooltipContent>
                    </UITooltip>
                  </TooltipProvider>
                </div>
              </div>

              {/* CENTER COLUMN: Trend chart spanning rows 1-2 */}
              <div
                className={`${cardStyle} lg:[grid-row:1/3] lg:[grid-column:2]`}
                style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
                data-testid="column-maintenance-trend"
              >
                <div className="p-4" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
                  <div style={sectionHeaderBar} className="!pt-0">6-MONTH MAINTENANCE TREND</div>

                  <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', marginTop: '8px' }}>
                    {maintenanceTrendData.months.length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, minHeight: 0 }}>
                        <div style={{ flex: 1, minHeight: 0, borderRadius: '8px', padding: '8px 4px' }} data-testid="chart-maintenance-trend">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={maintenanceTrendData.months} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                              <CartesianGrid strokeDasharray="3 3" stroke="#f0f4f8" vertical={false} />
                              <XAxis dataKey="monthShort" tick={{ fontSize: 11, fill: '#6b7280' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
                              <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}%`} tick={{ fontSize: 11, fill: '#6b7280' }} axisLine={false} tickLine={false} width={38} />
                              <Tooltip
                                content={({ active, payload }) => {
                                  if (active && payload && payload.length) {
                                    const d = payload[0].payload;
                                    return (
                                      <div style={{ background: '#FFFFFF', border: '1px solid #E0E0E0', borderRadius: '6px', boxShadow: '0 2px 8px rgba(0,0,0,0.12)', padding: '8px 12px' }} data-testid="tooltip-trend-line">
                                        <div className="font-semibold text-xs mb-1" style={{ color: '#212121' }}>{d.month}</div>
                                        <div className="text-xs" style={{ color: '#616161' }}>Total scheduled: {d.totalPlanned}</div>
                                        <div className="text-xs" style={{ color: '#2ecc71' }}>Completed: {d.completedPercent}% ({d.completed})</div>
                                        <div className="text-xs" style={{ color: '#f39c12' }}>Outstanding: {d.outstandingPercent}% ({d.outstanding})</div>
                                        <div className="text-xs" style={{ color: '#e74c3c' }}>Overdue: {d.overduePercent}% ({d.overdue})</div>
                                        <div className="text-xs" style={{ color: '#8e44ad' }}>Postponed: {d.postponedPercent}% ({d.postponed})</div>
                                      </div>
                                    );
                                  }
                                  return null;
                                }}
                              />
                              <Line type="monotone" dataKey="completedPercent" name="Completed %" stroke="#2ecc71" strokeWidth={2} dot={{ r: 4, fill: '#2ecc71', stroke: '#ffffff', strokeWidth: 2 }} activeDot={{ r: 6, fill: '#2ecc71' }} />
                              <Line type="monotone" dataKey="outstandingPercent" name="Outstanding %" stroke="#f39c12" strokeWidth={2} dot={{ r: 4, fill: '#f39c12', stroke: '#ffffff', strokeWidth: 2 }} activeDot={{ r: 6, fill: '#f39c12' }} />
                              <Line type="monotone" dataKey="overduePercent" name="Overdue %" stroke="#e74c3c" strokeWidth={2} dot={{ r: 4, fill: '#e74c3c', stroke: '#ffffff', strokeWidth: 2 }} activeDot={{ r: 6, fill: '#e74c3c' }} />
                              <Line type="monotone" dataKey="postponedPercent" name="Postponed %" stroke="#8e44ad" strokeWidth={2} dot={{ r: 4, fill: '#8e44ad', stroke: '#ffffff', strokeWidth: 2 }} activeDot={{ r: 6, fill: '#8e44ad' }} />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                        <div className="flex items-center justify-center gap-4 text-xs" style={{ color: '#6b7280' }} data-testid="legend-maintenance-trend">
                          <div className="flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-full" style={{ backgroundColor: '#2ecc71' }} /><span>Completed %</span></div>
                          <div className="flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-full" style={{ backgroundColor: '#f39c12' }} /><span>Outstanding %</span></div>
                          <div className="flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-full" style={{ backgroundColor: '#e74c3c' }} /><span>Overdue %</span></div>
                          <div className="flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-full" style={{ backgroundColor: '#8e44ad' }} /><span>Postponed %</span></div>
                        </div>
                      </div>
                    ) : (
                      <div style={{ flex: 1 }} className="flex items-center justify-center"><span style={{ color: '#9E9E9E', fontSize: '12px' }}>No trend data available</span></div>
                    )}
                  </div>

                </div>
              </div>

              {/* CENTER COLUMN Rows 3-4: Postponed WOs + Unplanned Maintenance gauges */}
              <div
                className={`${cardStyle} lg:[grid-row:3/4] lg:[grid-column:2]`}
                data-testid="cell-center-row3"
              >
                <div className="p-3 grid grid-cols-2 gap-4 h-full">
                  {/* Task #78: Both gauges now follow the global dashboardPeriod filter
                      via woStatusByPeriodData (event-based, not YTD/computedStatus).
                      While the query is pending, show 0% with subtitle "—". */}
                  {(() => {
                    const pg = woStatusByPeriodData?.postponedGauge;
                    const pNum = pg?.numerator ?? 0;
                    const pDen = pg?.denominator ?? 0;
                    const pPct = pDen > 0 ? Math.round((pNum / pDen) * 100) : 0;
                    const ug = woStatusByPeriodData?.unplannedGauge;
                    const uNum = ug?.numerator ?? 0;
                    const uDen = ug?.denominator ?? 0;
                    const uPct = uDen > 0 ? Math.round((uNum / uDen) * 100) : 0;
                    return (
                      <>
                        <TooltipProvider delayDuration={200}>
                          <UITooltip>
                            <TooltipTrigger asChild>
                              <div tabIndex={0} className="flex flex-col items-center outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded">
                                <div style={subTitle} className="mb-1 text-center">Postponed Work Orders %</div>
                                <SemiCircleGauge
                                  value={pNum}
                                  max={pDen > 0 ? pDen : 1}
                                  color="#e74c3c"
                                  displayValue={`${pPct}%`}
                                  subtitle={pg ? `${pNum} postponed out of ${pDen} scheduled WO` : '—'}
                                  testId="gauge-postponed-wo"
                                  onClick={pg ? () => openWoListModal({
                                    title: 'Postponed Work Orders',
                                    workOrders: resolveWosByIds(pg.numeratorWoIds),
                                  }) : undefined}
                                />
                              </div>
                            </TooltipTrigger>
                            <TooltipContent side="top" className="max-w-xs text-xs leading-relaxed" data-testid="tooltip-postponed-wo-formula">
                              <div>Postponed % = (Work orders postponed during the period ÷ Scheduled work orders during the period) × 100.</div>
                              <div className="mt-1">Scheduled WO = non-execution WOs whose due date falls in the window.</div>
                              <div className="mt-1 font-medium">Period: {dashboardPeriodLabel}</div>
                            </TooltipContent>
                          </UITooltip>
                        </TooltipProvider>
                        <TooltipProvider delayDuration={200}>
                          <UITooltip>
                            <TooltipTrigger asChild>
                              <div tabIndex={0} className="flex flex-col items-center outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded">
                                <div style={subTitle} className="mb-1 text-center">Unplanned Maintenance %</div>
                                <SemiCircleGauge
                                  value={uNum}
                                  max={uDen > 0 ? uDen : 1}
                                  color="#e74c3c"
                                  displayValue={`${uPct}%`}
                                  subtitle={ug ? `${uNum} unplanned out of ${uDen} total WO` : '—'}
                                  testId="gauge-unplanned-wo"
                                  onClick={ug ? () => openWoListModal({
                                    title: 'Unplanned Work Orders',
                                    workOrders: resolveWosByIds(ug.numeratorWoIds),
                                  }) : undefined}
                                />
                              </div>
                            </TooltipTrigger>
                            <TooltipContent side="top" className="max-w-xs text-xs leading-relaxed" data-testid="tooltip-unplanned-wo-formula">
                              <div>Unplanned % = (Unplanned work orders during the period ÷ Total work orders during the period) × 100.</div>
                              <div className="mt-1 font-medium">Period: {dashboardPeriodLabel}</div>
                            </TooltipContent>
                          </UITooltip>
                        </TooltipProvider>
                      </>
                    );
                  })()}
                </div>
              </div>

              {/* CENTER COLUMN ROW 5: Top 5 Reasons Chart */}
              <div
                className={`${cardStyle} lg:[grid-row:4/5] lg:[grid-column:2]`}
                data-testid="cell-center-reasons-chart"
              >
                <div className="p-3 h-full flex flex-col">
                  <div className="flex items-center justify-between mb-2">
                    <div style={subTitle}>Top 5 Reason for Postponement / Overdue</div>
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        className={`font-semibold px-2 py-0.5 rounded transition-colors ${reasonsToggle === 'overdue' ? 'bg-[#0e4c81] text-white' : 'text-gray-500 bg-gray-100 hover:bg-gray-200'}`}
                        onClick={() => setReasonsToggle('overdue')}
                        aria-pressed={reasonsToggle === 'overdue'}
                        data-testid="toggle-overdue-reasons"
                      >
                        Overdue
                      </button>
                      <button
                        type="button"
                        className={`font-semibold px-2 py-0.5 rounded transition-colors ${reasonsToggle === 'postponement' ? 'bg-[#0e4c81] text-white' : 'text-gray-500 bg-gray-100 hover:bg-gray-200'}`}
                        onClick={() => setReasonsToggle('postponement')}
                        aria-pressed={reasonsToggle === 'postponement'}
                        data-testid="toggle-postponement-reasons"
                      >
                        Postponement
                      </button>
                    </div>
                  </div>
                  <div className="flex-1">
                    {(reasonsToggle === 'overdue' ? top5ReasonsData.overdueTop5 : top5ReasonsData.postponeTop5).length > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          layout="vertical"
                          data={reasonsToggle === 'overdue' ? top5ReasonsData.overdueTop5 : top5ReasonsData.postponeTop5}
                          margin={{ top: 5, right: 30, left: 10, bottom: 5 }}
                        >
                          <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                          <XAxis type="number" tick={{ fontSize: 10 }} allowDecimals={false} />
                          <YAxis
                            dataKey="reason"
                            type="category"
                            width={160}
                            tick={{ fontSize: 9 }}
                          />
                          <Tooltip
                            contentStyle={{ fontSize: '11px' }}
                            formatter={(value: number) => [value, 'Count']}
                          />
                          <Bar
                            dataKey="count"
                            fill={reasonsToggle === 'overdue' ? '#5B9BD5' : '#FF964f'}
                            radius={[0, 4, 4, 0]}
                            barSize={18}
                            cursor="pointer"
                            onClick={(data: { reason: string; count: number; workOrders: EnrichedWorkOrder[] }) => {
                              if (data?.workOrders) {
                                const label = reasonsToggle === 'overdue' ? 'Overdue' : 'Postponement';
                                openWoListModal({ title: `${label} — ${data.reason}`, workOrders: data.workOrders });
                              }
                            }}
                          />
                        </BarChart>
                      </ResponsiveContainer>
                    ) : (
                      <div className="h-full flex items-center justify-center" style={{ color: '#9E9E9E', fontSize: '11px' }}>
                        No {reasonsToggle === 'overdue' ? 'overdue' : 'postponement'} reasons recorded
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* RIGHT COLUMN: Spares Stock Status card — spans all rows */}
              <div
                className={`${cardStyle} lg:[grid-row:1/5] lg:[grid-column:3]`}
                style={{ overflow: 'hidden' }}
                data-testid="column-inventory-fleet"
              >
                <div className="p-3">
                  {/* Row 1: Spare Parts Donut — Task #83: tooltip + (TODAY) title */}
                  <TooltipProvider delayDuration={200}>
                    <UITooltip>
                      <TooltipTrigger asChild>
                        <div tabIndex={0} className="outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded">
                  <div style={sectionHeaderBar} className="!pt-0 !pb-2">SPARES STOCK STATUS (TODAY)</div>
                  <div style={{ height: '170px' }} data-testid="card-spares-status-chart">
                    {sparesStockChartData.length > 0 ? (
                      <ResponsiveContainer width="100%" height={170}>
                        <PieChart>
                          <Pie
                            data={sparesStockChartData}
                            dataKey="count"
                            nameKey="status"
                            cx="50%"
                            cy="45%"
                            innerRadius={35}
                            outerRadius={58}
                            paddingAngle={2}
                            label={({ cx, cy, midAngle, innerRadius, outerRadius, payload }: { cx: number; cy: number; midAngle: number; innerRadius: number; outerRadius: number; payload: { count: number } }) => {
                              const RADIAN = Math.PI / 180;
                              const radius = innerRadius + (outerRadius - innerRadius) * 0.5;
                              const x = cx + radius * Math.cos(-midAngle * RADIAN);
                              const y = cy + radius * Math.sin(-midAngle * RADIAN);
                              return (
                                <text x={x} y={y} fill="#fff" textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight="bold">
                                  {payload.count}
                                </text>
                              );
                            }}
                            labelLine={false}
                            onClick={(_data: Record<string, unknown>, index: number) => {
                              const entry = sparesStockChartData[index];
                              if (!entry) return;
                              const filtered = filteredSparesData.filter(s => getStockStatus(s.rob, s.min).label === entry.status);
                              openSparesListModal({ title: `${entry.status} Stock Spares - All Equipment`, spares: filtered });
                            }}
                            cursor="pointer"
                          >
                            {sparesStockChartData.map((entry, index) => (
                              <Cell key={`spares-cell-${index}`} fill={entry.color} stroke={entry.color} />
                            ))}
                          </Pie>
                          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: '10px', paddingTop: '2px' }} />
                        </PieChart>
                      </ResponsiveContainer>
                    ) : (
                      <div className="h-full flex items-center justify-center" style={{ color: '#9E9E9E', fontSize: '11px' }}>No spares data</div>
                    )}
                  </div>
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-xs text-xs leading-relaxed" data-testid="tooltip-spares-stock-formula">
                        <div>Current stock health of all spares for the selected vessel:</div>
                        <div className="mt-1">• OK — ROB &gt; Min</div>
                        <div>• At Min — ROB = Min</div>
                        <div>• Low — ROB &lt; Min</div>
                        <div className="mt-1">Click a slice to see the underlying spares.</div>
                        <div className="mt-1 font-medium">As of: now</div>
                      </TooltipContent>
                    </UITooltip>
                  </TooltipProvider>

                  <div style={dividerH} />

                  {/* Row 2: Critical Spare Parts donut — Task #83: tooltip + (TODAY) title */}
                  <TooltipProvider delayDuration={200}>
                    <UITooltip>
                      <TooltipTrigger asChild>
                        <div tabIndex={0} className="outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded">
                  <div style={subTitle} className="mb-1 mt-2">CRITICAL SPARES STOCK STATUS (TODAY)</div>
                  <div style={{ height: '170px' }} data-testid="card-critical-spares-status-chart">
                    {criticalSparesStockChartData.length > 0 ? (
                      <ResponsiveContainer width="100%" height={170}>
                        <PieChart>
                          <Pie
                            data={criticalSparesStockChartData}
                            dataKey="count"
                            nameKey="status"
                            cx="50%"
                            cy="45%"
                            innerRadius={35}
                            outerRadius={58}
                            paddingAngle={2}
                            label={({ cx, cy, midAngle, innerRadius, outerRadius, payload }: { cx: number; cy: number; midAngle: number; innerRadius: number; outerRadius: number; payload: { count: number } }) => {
                              const RADIAN = Math.PI / 180;
                              const radius = innerRadius + (outerRadius - innerRadius) * 0.5;
                              const x = cx + radius * Math.cos(-midAngle * RADIAN);
                              const y = cy + radius * Math.sin(-midAngle * RADIAN);
                              return (
                                <text x={x} y={y} fill="#fff" textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight="bold">
                                  {payload.count}
                                </text>
                              );
                            }}
                            labelLine={false}
                            onClick={(_data: Record<string, unknown>, index: number) => {
                              const entry = criticalSparesStockChartData[index];
                              if (!entry) return;
                              const criticalSparesList = sparesData.filter(s => s.critical === 'Critical' || s.critical === 'Yes');
                              const filtered = criticalSparesList.filter(s => getStockStatus(s.rob, s.min).label === entry.status);
                              openSparesListModal({ title: `${entry.status} Stock Spares - Critical Equipment`, spares: filtered });
                            }}
                            cursor="pointer"
                          >
                            {criticalSparesStockChartData.map((entry, index) => (
                              <Cell key={`critical-spares-cell-${index}`} fill={entry.color} stroke={entry.color} />
                            ))}
                          </Pie>
                          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: '10px', paddingTop: '2px' }} />
                        </PieChart>
                      </ResponsiveContainer>
                    ) : (
                      <div className="h-full flex items-center justify-center" style={{ color: '#9E9E9E', fontSize: '11px' }}>No critical spares data</div>
                    )}
                  </div>
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-xs text-xs leading-relaxed" data-testid="tooltip-critical-spares-stock-formula">
                        <div>Current stock health of spares marked Critical for the selected vessel:</div>
                        <div className="mt-1">• OK — ROB &gt; Min</div>
                        <div>• At Min — ROB = Min</div>
                        <div>• Low — ROB &lt; Min</div>
                        <div className="mt-1">Click a slice to see the underlying spares.</div>
                        <div className="mt-1 font-medium">As of: now</div>
                      </TooltipContent>
                    </UITooltip>
                  </TooltipProvider>

                  <div style={dividerH} />

                  {/* Row 3: Modify PMS Requests donut — Task #104: status split */}
                  <TooltipProvider delayDuration={200}>
                    <UITooltip>
                      <TooltipTrigger asChild>
                        <div tabIndex={0} className="outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded" data-testid="cell-right-row3">
                          <div style={subTitle} className="mb-1 mt-2">MODIFY PMS REQUESTS</div>
                          <div style={{ height: '170px' }} data-testid="card-modify-pms-chart">
                            {modifyPmsDonutData.data.length > 0 ? (
                              <ResponsiveContainer width="100%" height={170}>
                                <PieChart>
                                  <Pie
                                    data={modifyPmsDonutData.data}
                                    dataKey="count"
                                    nameKey="status"
                                    cx="50%"
                                    cy="45%"
                                    innerRadius={35}
                                    outerRadius={58}
                                    paddingAngle={2}
                                    label={({ cx, cy, midAngle, innerRadius, outerRadius, payload }: { cx: number; cy: number; midAngle: number; innerRadius: number; outerRadius: number; payload: { count: number } }) => {
                                      const RADIAN = Math.PI / 180;
                                      const radius = innerRadius + (outerRadius - innerRadius) * 0.5;
                                      const x = cx + radius * Math.cos(-midAngle * RADIAN);
                                      const y = cy + radius * Math.sin(-midAngle * RADIAN);
                                      return (
                                        <text x={x} y={y} fill="#fff" textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight="bold">
                                          {payload.count}
                                        </text>
                                      );
                                    }}
                                    labelLine={false}
                                    onClick={(_data: Record<string, unknown>, index: number) => {
                                      const entry = modifyPmsDonutData.data[index];
                                      if (!entry) return;
                                      openCrListModal({
                                        title: `Modify PMS Requests - ${entry.status}`,
                                        changeRequests: entry.requests,
                                        statusFilter: entry.status,
                                      });
                                    }}
                                    cursor="pointer"
                                  >
                                    {modifyPmsDonutData.data.map((entry, index) => (
                                      <Cell key={`modify-pms-cell-${index}`} fill={entry.color} stroke={entry.color} />
                                    ))}
                                  </Pie>
                                  <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: '10px', paddingTop: '2px' }} />
                                </PieChart>
                              </ResponsiveContainer>
                            ) : (
                              <div className="h-full flex items-center justify-center" style={{ color: '#9E9E9E', fontSize: '11px' }}>No Modify PMS requests to display</div>
                            )}
                          </div>
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-xs text-xs leading-relaxed" data-testid="tooltip-modify-pms-formula">
                        <div>Distribution of Modify PMS requests by status for the selected period (total: {modifyPmsDonutData.total}).</div>
                        <div className="mt-1">Slices: Pending Approval, Approved, Rejected, Returned. Draft requests are excluded as they have not been submitted.</div>
                        <div className="mt-1">Click a slice to see the underlying requests.</div>
                        <div className="mt-1 font-medium">Period: {dashboardPeriodLabel}</div>
                      </TooltipContent>
                    </UITooltip>
                  </TooltipProvider>
                </div>
              </div>
            </div>



          </div>
        )}
      </div>
      <AlertDialog open={pendingBulkConfirmApprove} onOpenChange={setPendingBulkConfirmApprove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Approve {pendingSelectedIds.size} Work Order{pendingSelectedIds.size !== 1 ? 's' : ''}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This will approve all {pendingSelectedIds.size} selected work order{pendingSelectedIds.size !== 1 ? 's' : ''}. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-bulk-approve">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                approveMutation.mutate(Array.from(pendingSelectedIds));
                setPendingBulkConfirmApprove(false);
              }}
              className="bg-green-600 hover:bg-green-700"
              data-testid="button-confirm-bulk-approve"
            >
              Approve
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <WorkOrdersListModal
        open={woListModal.open}
        onClose={handleWoListModalClose}
        title={woListModal.title}
        workOrders={woListModal.workOrders}
        vessels={vessels}
      />
      <SparesListModal
        open={sparesListModal.open}
        onClose={handleSparesListModalClose}
        title={sparesListModal.title}
        spares={sparesListModal.spares}
        vessels={vessels}
        getStockStatus={getStockStatus}
      />
      <Dialog open={crListModal.open} onOpenChange={(isOpen) => { if (!isOpen) handleCrListModalClose(); }}>
        <DialogContent className="max-w-[90vw] h-[calc(100vh-10vw)] max-h-[90vh] overflow-hidden flex flex-col [&>button.absolute]:top-6 [&>button.absolute]:translate-y-1">
          <DialogHeader className="pb-4 flex flex-row items-center justify-between gap-4">
            <DialogTitle className="text-xl font-semibold text-[#0f4c81]" data-testid="title-cr-list-modal">
              {crListModal.title}
            </DialogTitle>
            <Button
              variant="outline"
              size="sm"
              className="text-xs text-[#8798ad] border-[#e1e8ed] mr-8"
              onClick={() => {
                const columns: TableColumn[] = [
                  { header: 'Vessel', field: 'vessel', width: 20 },
                  { header: 'Request Title', field: 'title', width: 40 },
                  { header: 'Requested By', field: 'requestedBy', width: 20 },
                  { header: 'Date', field: 'date', width: 18 },
                  { header: 'Status', field: 'status', width: 15 },
                ];
                const data = crListModal.changeRequests.map(cr => ({
                  vessel: (cr.vesselId ? vessels.find(v => v.id === cr.vesselId)?.name || cr.vesselId : '-'),
                  title: cr.title || '-',
                  requestedBy: cr.requestedByUserId || '-',
                  date: cr.submittedAt
                    ? new Date(cr.submittedAt).toLocaleDateString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, ' ')
                    : new Date(cr.createdAt).toLocaleDateString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, ' '),
                  status: (() => {
                    const st = cr.status?.toLowerCase();
                    if (st === 'submitted' || st === 'pending') return 'Pending Approval';
                    if (st === 'approved') return 'Approved';
                    if (st === 'rejected') return 'Rejected';
                    if (st === 'returned') return 'Returned';
                    if (st === 'draft') return 'Draft';
                    return cr.status || '-';
                  })(),
                }));
                pdfReportGenerator.generateReport(
                  { title: crListModal.title, subtitle: `Total: ${data.length} request${data.length !== 1 ? 's' : ''}`, orientation: 'landscape' },
                  columns,
                  data
                );
              }}
              data-testid="button-export-cr-modal-pdf"
            >
              <Download className="h-3.5 w-3.5 mr-1" />
              Export
            </Button>
          </DialogHeader>
          <div className="flex-1 overflow-auto border border-gray-200 rounded-lg">
            <Table>
              <TableHeader className="sticky top-0 bg-[#eff6ff] z-10">
                <TableRow>
                  <TableHead className="font-medium w-[120px] bg-[#eff6ff] text-[#0e4c81]">Vessel</TableHead>
                  <TableHead className="font-medium min-w-[200px] bg-[#eff6ff] text-[#0e4c81]">Request Title</TableHead>
                  <TableHead className="font-medium w-[140px] bg-[#eff6ff] text-[#0e4c81]">Requested By</TableHead>
                  <TableHead className="font-medium w-[120px] bg-[#eff6ff] text-[#0e4c81]">Date</TableHead>
                  <TableHead className="font-medium w-[140px] bg-[#eff6ff] text-[#0e4c81]">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {crListModal.changeRequests.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-8 text-gray-500">
                      No change requests found
                    </TableCell>
                  </TableRow>
                ) : (
                  crListModal.changeRequests.map((cr) => (
                    <TableRow key={cr.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => setOpDetailChangeRequest(cr)} data-testid={`row-cr-modal-${cr.id}`}>
                      <TableCell>{cr.vesselId ? vessels.find(v => v.id === cr.vesselId)?.name || cr.vesselId : '-'}</TableCell>
                      <TableCell className="font-medium text-gray-900">{cr.title}</TableCell>
                      <TableCell>
                        {cr.requestedByUserId || '-'}
                      </TableCell>
                      <TableCell>
                        {cr.submittedAt
                          ? new Date(cr.submittedAt).toLocaleDateString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, ' ')
                          : new Date(cr.createdAt).toLocaleDateString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, ' ')}
                      </TableCell>
                      <TableCell>
                        {(() => {
                          const st = cr.status?.toLowerCase();
                          if (st === 'submitted' || st === 'pending') return <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium text-white bg-blue-600">Pending Approval</span>;
                          if (st === 'approved') return <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium text-white bg-green-500">Approved</span>;
                          if (st === 'rejected') return <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium text-white bg-red-500">Rejected</span>;
                          if (st === 'draft') return <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium text-white bg-gray-500">Draft</span>;
                          if (st === 'returned') return <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium text-white bg-yellow-500">Returned</span>;
                          return <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium text-white bg-gray-400">{cr.status}</span>;
                        })()}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
          <div className="border-t pt-3 flex justify-between items-center text-sm text-gray-600">
            <span>Total: {crListModal.changeRequests.length} request{crListModal.changeRequests.length !== 1 ? 's' : ''}</span>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={showBenchmarking} onOpenChange={setShowBenchmarking}>
        <DialogContent className="max-w-[95vw] h-[calc(100vh-10vw)] max-h-[90vh] overflow-hidden flex flex-col [&>button.absolute]:top-6 [&>button.absolute]:translate-y-1">
          <DialogHeader className="pb-2">
            <DialogTitle className="text-xl font-semibold text-[#0f4c81]" data-testid="title-benchmarking-modal">
              Fleet Benchmarking
            </DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-auto">
            {vessels.length > 0 && (
              <FleetView vessels={vessels} onSelectVessel={(id) => { handleFleetVesselSelect(id); setShowBenchmarking(false); }} />
            )}
          </div>
        </DialogContent>
      </Dialog>

      {crApproveModalId !== null && (
        <ApproveRejectModal
          open={crApproveModalId !== null}
          onClose={() => setCrApproveModalId(null)}
          requestId={crApproveModalId}
          action="approve"
          onProcessed={() => {
            setCrApproveModalId(null);
            setOpDetailChangeRequest(null);
          }}
        />
      )}

      {opDetailChangeRequest && (
        <Dialog open={!!opDetailChangeRequest} onOpenChange={(isOpen) => !isOpen && setOpDetailChangeRequest(null)}>
          <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="text-lg font-semibold text-[#0f4c81]" data-testid="text-op-cr-detail-title">
                Change Request Details
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-6">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <span className="text-sm font-medium text-gray-500">Title</span>
                  <p className="text-gray-900 font-medium" data-testid="text-op-cr-title">{opDetailChangeRequest.title}</p>
                </div>
                <div>
                  <span className="text-sm font-medium text-gray-500">Category</span>
                  <p className="text-gray-900 capitalize" data-testid="text-op-cr-category">{opDetailChangeRequest.category}</p>
                </div>
                <div>
                  <span className="text-sm font-medium text-gray-500">Requested By</span>
                  <p className="text-gray-900" data-testid="text-op-cr-requested-by">
                    {opDetailChangeRequest.requestedByUserId || '-'}
                  </p>
                </div>
                <div>
                  <span className="text-sm font-medium text-gray-500">Status</span>
                  <div className="mt-1" data-testid="text-op-cr-status">
                    {(() => {
                      const st = opDetailChangeRequest.status?.toLowerCase();
                      if (st === 'submitted' || st === 'pending') return <Badge className="bg-[#52BAF3] text-white">Pending Approval</Badge>;
                      if (st === 'approved') return <Badge className="bg-green-500 text-white">Approved</Badge>;
                      if (st === 'rejected') return <Badge className="bg-red-500 text-white">Rejected</Badge>;
                      if (st === 'draft') return <Badge className="bg-gray-500 text-white">Draft</Badge>;
                      if (st === 'returned') return <Badge className="bg-yellow-500 text-white">Returned</Badge>;
                      return <Badge className="bg-gray-400 text-white">{opDetailChangeRequest.status}</Badge>;
                    })()}
                  </div>
                </div>
              </div>

              <div>
                <span className="text-sm font-medium text-gray-500">Reason</span>
                <p className="text-gray-900 mt-1" data-testid="text-op-cr-reason">{opDetailChangeRequest.reason || 'No reason provided'}</p>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <span className="text-sm font-medium text-gray-500">Created</span>
                  <p className="text-gray-900" data-testid="text-op-cr-created">{new Date(opDetailChangeRequest.createdAt).toLocaleDateString()}</p>
                </div>
                {opDetailChangeRequest.submittedAt && (
                  <div>
                    <span className="text-sm font-medium text-gray-500">Submitted</span>
                    <p className="text-gray-900" data-testid="text-op-cr-submitted">{new Date(opDetailChangeRequest.submittedAt).toLocaleDateString()}</p>
                  </div>
                )}
              </div>

              <div className="border-t pt-4">
                <div className="flex items-center gap-2 mb-3">
                  <Eye className="w-5 h-5 text-red-600" />
                  <span className="text-base font-semibold text-gray-800">Changes Made</span>
                </div>
                {opDetailChangeRequest.proposedChangesJson && Array.isArray(opDetailChangeRequest.proposedChangesJson) && (opDetailChangeRequest.proposedChangesJson as Array<Record<string, unknown>>).length > 0 ? (
                  <div className="space-y-3">
                    {(opDetailChangeRequest.proposedChangesJson as Array<Record<string, unknown>>).map((change, index) => (
                      <div key={index} className="bg-red-50 p-4 rounded-lg border border-red-200" data-testid={`op-cr-change-${index}`}>
                        <div className="mb-2">
                          <span className="font-semibold text-gray-800 text-sm uppercase tracking-wide">
                            {String(change.field || change.fieldName || change.label || `Field ${index + 1}`)}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <span className="text-xs text-gray-500 block mb-1">Previous Value</span>
                            <span className="text-gray-700 bg-white px-2 py-1 rounded border inline-block">
                              {change.oldValue !== undefined ? String(change.oldValue) :
                               change.originalValue !== undefined ? String(change.originalValue) :
                               change.previousValue !== undefined ? String(change.previousValue) : '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-xs text-gray-500 block mb-1">New Value</span>
                            <span className="text-red-600 font-bold bg-red-100 px-2 py-1 rounded border border-red-300 inline-block">
                              {change.newValue !== undefined ? String(change.newValue) :
                               change.currentValue !== undefined ? String(change.currentValue) :
                               change.proposedValue !== undefined ? String(change.proposedValue) : '—'}
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="bg-gray-50 p-4 rounded-lg border border-gray-200 text-gray-500 text-center">
                    No specific field changes recorded for this request.
                  </div>
                )}
              </div>
            </div>
            <div data-testid="dashboard-cr-approval">
              {crEngineScreenId && (opDetailChangeRequest as any)?.cruuid && (
                <ApprovalChainProgress screenId={crEngineScreenId} subjectRef={(opDetailChangeRequest as any).cruuid} />
              )}
              <ApprovalProcessSection blocks={[{ title: "Change request approval", process: dashCrProcess.data }]} />
            </div>
            <DialogFooter className="flex justify-between mt-4">
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    const changesSection = document.querySelector('[data-testid="op-cr-change-0"]');
                    if (changesSection) changesSection.scrollIntoView({ behavior: 'smooth' });
                  }}
                  data-testid="button-op-cr-view-changes"
                >
                  <Eye className="h-4 w-4 mr-1" />
                  View Changes
                </Button>
                <ApprovalNotStartedNote show={crAwaitingNoChain} isShip={false} />
                {opDetailChangeRequest.status?.toLowerCase() === 'submitted' && crUserCanActFinal && (
                  <>
                    <Button
                      variant="destructive"
                      onClick={() => {
                        const cr = opDetailChangeRequest;
                        const label = cr.title ? `Change Request • ${cr.title}` : `Change Request #${cr.id}`;
                        openRejectDialog('cr', String(cr.id), label);
                      }}
                      data-testid="button-op-cr-reject"
                    >
                      <XCircle className="h-4 w-4 mr-1" />
                      Reject
                    </Button>
                    <Button
                      variant="default"
                      className="bg-green-600 hover:bg-green-700"
                      onClick={() => setCrApproveModalId(opDetailChangeRequest.id)}
                      data-testid="button-op-cr-approve"
                    >
                      <CheckCircle className="h-4 w-4 mr-1" />
                      Approve
                    </Button>
                  </>
                )}
              </div>
              <Button variant="outline" onClick={() => setOpDetailChangeRequest(null)} data-testid="button-op-cr-close">
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <Dialog
        open={rejectDialog.open}
        onOpenChange={(open) => {
          if (!open && !rejectSubmitting) closeRejectDialog();
        }}
      >
        <DialogContent className="max-w-lg" data-testid="dialog-reject-reason">
          <DialogHeader>
            <DialogTitle>
              {rejectDialog.type === 'wo' ? 'Reject Work Order' : 'Reject Change Request'}
            </DialogTitle>
            <DialogDescription>
              {rejectDialog.label
                ? `Provide a reason for rejecting ${rejectDialog.label}. This will be visible to the requester.`
                : 'Provide a reason for rejection. This will be visible to the requester.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="reject-reason-textarea">
              Rejection reason <span className="text-red-600">*</span>
            </Label>
            <Textarea
              id="reject-reason-textarea"
              value={rejectReason}
              onChange={(e) => {
                setRejectReason(e.target.value);
                if (rejectError) setRejectError('');
              }}
              placeholder="Explain why this is being rejected (minimum 10 characters)"
              rows={5}
              maxLength={1000}
              disabled={rejectSubmitting}
              data-testid="textarea-reject-reason"
            />
            <div className="flex items-center justify-between text-xs">
              <span className={rejectError ? 'text-red-600' : 'text-gray-500'} data-testid="text-reject-error">
                {rejectError || 'Minimum 10 characters required.'}
              </span>
              <span className="text-gray-400" data-testid="text-reject-count">
                {rejectReason.length}/1000
              </span>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={closeRejectDialog}
              disabled={rejectSubmitting}
              data-testid="button-reject-cancel"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={rejectSubmitting}
              onClick={async () => {
                const reason = rejectReason.trim();
                if (reason.length < 10) {
                  setRejectError('Please provide at least 10 characters explaining the rejection.');
                  return;
                }
                if (!rejectDialog.id) return;
                if (rejectDialog.type === 'wo') {
                  setRejectSubmitting(true);
                  try {
                    const ids = rejectDialog.id === '__bulk__' ? Array.from(pendingSelectedIds) : [rejectDialog.id];
                    await rejectMutation.mutateAsync({ workOrderIds: ids, comments: reason });
                    closeRejectDialog();
                  } catch {
                    setRejectSubmitting(false);
                  }
                } else {
                  setRejectSubmitting(true);
                  try {
                    const response = await fetch(`/technical/api/change-requests/${rejectDialog.id}/reject`, {
                      method: 'PUT',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ comment: reason, reviewerId: resolvedUserName }),
                    });
                    if (!response.ok) throw new Error('Failed to reject');
                    queryClient.invalidateQueries({ queryKey: ['/technical/api/change-requests'] });
                    setOpDetailChangeRequest(null);
                    toast({ title: 'Change request rejected', description: 'The change request has been rejected' });
                    closeRejectDialog();
                  } catch {
                    toast({ title: 'Error', description: 'Failed to reject the change request', variant: 'destructive' });
                    setRejectSubmitting(false);
                  }
                }
              }}
              data-testid="button-reject-confirm"
            >
              {rejectSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 mr-1 animate-spin" />
                  Rejecting...
                </>
              ) : (
                <>
                  <XCircle className="w-4 h-4 mr-1" />
                  Confirm Rejection
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Dashboard;
