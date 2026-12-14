import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Search, Plus, Pen, Timer, AlertTriangle, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Eye, Lock, Download, FileText, Loader2, Calendar, ChevronDown, Zap, ListChecks } from "lucide-react";
import WOAgGridTable from "@/components/WOAgGridTable";
import { getWoStatusBadgeColor } from "@/components/wo/woCellRenderers";
import type { ColDef, RowClickedEvent } from 'ag-grid-community';
import WorkOrderPlanner from "./WorkOrderPlanner";
import { useLocation } from "wouter";
import { useVessel } from "@/contexts/VesselContext";
import { useQuery, useMutation } from "@tanstack/react-query";
import { BatchRoleBadge } from "@/components/pms/WorkOrderBatch";
import { queryClient, apiRequest, invalidateByUrlPrefix } from "@/lib/queryClient";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PeriodFilter, PeriodFilterValue } from "@/components/filters/PeriodFilter";
import { getDisplayStatus, getDisplayedWorkOrderDueDate, getEffectiveStatus, isDisplayedWorkOrderDueDateExpected, shouldShowNextDueHourColumn } from "@shared/utils/workOrderFilters";
import { workOrderTablePageQuery } from "./workOrdersList";
import {
  ensureSelectedRankInOptions,
  readWorkOrdersRankOverride,
  resolveWorkOrderRankFilterState,
  shouldResetWorkOrdersPage,
  writeWorkOrdersRankOverride,
  type StoredRankOverride,
} from "./workOrderRankFilter";
import type { RankApiRow } from "@/hooks/useRanks";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import PostponeWorkOrderDialog from "@/components/PostponeWorkOrderDialog";
import RePostponeWorkOrderDialog from "@/components/RePostponeWorkOrderDialog";
import PostponeApprovalDialog from "@/components/PostponeApprovalDialog";
import OverdueReasonDialog from "@/components/OverdueReasonDialog";
import UnplannedWorkOrderForm from "@/components/UnplannedWorkOrderForm";
import { useModifyMode } from "@/hooks/useModifyMode";
import { ModifyFieldWrapper } from "@/components/modify/ModifyFieldWrapper";
import { ModifyStickyFooter } from "@/components/modify/ModifyStickyFooter";
import { WorkOrder, InsertWorkOrder, WorkOrderWithLeadTime } from "@shared/schema";
import { ComputedWorkOrderStatus } from "@shared/workOrders/status";
import { useWorkOrderToast as useToast } from "@/hooks/use-work-order-toast";
import { workOrderResponseError } from "@/lib/workOrderErrorFeedback";
import { useVessels } from "@/hooks/useVessels";
import { formatProfessionalDate, calculateLeadTimeStatus } from "@/lib/dateUtils";
import { Marker } from "@/components/Marker";
import { useUIRole } from "@/contexts/UIRoleContext";
import { useAuth } from "@/contexts/AuthContext";
import { useResolvedUserName } from "@/hooks/useResolvedUserName";
import { useSyncInstanceInfo } from "@/hooks/useSyncInstanceInfo";
import { useApprovalPolicy, effectiveApprovalTier } from "@/hooks/useApprovalPolicy";
import { startApprovalQueue } from "@/lib/approvalQueue";
import { format } from "date-fns";
import { POSTPONEMENT_REASONS } from "@shared/postponementReasons";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

// Extend WorkOrderWithLeadTime to include computed status and RH data from backend
type WorkOrderWithHydratedData = WorkOrderWithLeadTime & {
  computedStatus?: ComputedWorkOrderStatus;
  dueRH?: number | null;
  nextDueHour?: number | null;
  rhEstimatedDueDate?: string | null;
  currentRH?: number | null;
  postponementReason?: string | null;
  postponementRemarks?: string | null;
  postponementEndDate?: string | null;
  postponementAuthorizedBy?: string | null;
  plannedDate?: string | null;
  componentCritical?: boolean;
};

// Using WorkOrder type from shared schema
// The WorkOrder interface is now imported from @shared/schema

// Derives the human-readable lock reason messages for a superintendent_locked WO.
// Re-computes backdatingDays client-side from submittedDate − completionDate
// (mirrors calculateBackdatingDaysForApproval on the server — no schema change needed).
function buildLockReasonMessages(wo: any): string[] {
  const reasons: string[] = [];

  const missedCycles = wo?.missedCycles ?? 0;
  if (missedCycles >= 3) {
    reasons.push(`${missedCycles} Work Order cycle${missedCycles === 1 ? '' : 's'} skipped`);
  }

  const daysLate = wo?.daysLate ?? 0;
  if (daysLate >= 21) {
    reasons.push(`Completion is ${daysLate} days past due date`);
  }

  const completionDate = wo?.completionDateTime || wo?.dateCompleted;
  const submittedDate = wo?.submittedDate;
  let backdatingDays = 0;
  if (completionDate) {
    const comp = new Date(completionDate);
    const reference = submittedDate ? new Date(submittedDate) : new Date();
    if (!isNaN(comp.getTime()) && !isNaN(reference.getTime())) {
      backdatingDays = Math.max(0, Math.floor((reference.getTime() - comp.getTime()) / (1000 * 60 * 60 * 24)));
    }
  }
  if (backdatingDays >= 7) {
    reasons.push(`Completion date is ${backdatingDays} days backdated`);
  }

  if (reasons.length === 0) {
    reasons.push('Work Order requires Technical Superintendent acknowledgement');
  }

  return reasons;
}

// Helper function to generate template code
const generateTemplateCode = (componentCode: string, taskType: string, basis: string, frequency: string, unit?: string) => {
  const taskCodes: Record<string, string> = {
    "Inspection": "INS",
    "Overhaul": "OH",
    "Service": "SRV",
    "Testing": "TST"
  };
  
  let freqTag = "";
  if (basis === "Calendar" && frequency && unit) {
    const unitCode = unit[0].toUpperCase();
    freqTag = `${unitCode}${frequency}`;
  } else if (basis === "Running Hours" && frequency) {
    freqTag = `RH${frequency}`;
  }
  
  const taskCode = taskCodes[taskType] || "";
  return `WO-${componentCode}-${taskCode}${freqTag}`.toUpperCase();
};

type WOSortField =
  | "component" | "workOrderNo" | "jobTitle" | "assignedTo" | "dueDate"
  | "status" | "dateCompleted" | "plannedDate" | "postponeUntil"
  | "postponementReason" | "daysLate" | "approvalTier";
type WOSortDir = "asc" | "desc";

const AG_FIELD_TO_SORT_FIELD: Record<string, WOSortField> = {
  component: "component",
  workOrderNo: "workOrderNo",
  jobTitle: "jobTitle",
  assignedTo: "assignedTo",
  dueDate: "dueDate",
  status: "status",
  dateCompleted: "dateCompleted",
  plannedDate: "plannedDate",
  postponementEndDate: "postponeUntil",
  postponementReason: "postponementReason",
  daysLate: "daysLate",
  approvalTier: "approvalTier",
};

// List-state persistence (WK approval-flow complaint): approving a WO navigates
// to the full-page form and back, remounting this component — page, filters and
// sort were plain useState and reset to defaults every round-trip (page 8 → page
// 1 with 100+ pending). Persist them in sessionStorage exactly like activeTab
// already was. sessionStorage = per-browser-tab, clears when the tab closes.
function readListState<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw == null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeListState(key: string, value: unknown) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

const WorkOrders: React.FC = () => {
  const [componentJobsExportIssues, setComponentJobsExportIssues] = useState<string[] | null>(null);
  const [searchTerm, setSearchTerm] = useState(() => readListState<string>('workOrdersSearch', ""));
  const [periodFilter, setPeriodFilter] = useState<PeriodFilterValue | null>(() => readListState<PeriodFilterValue | null>('workOrdersPeriodFilter', null));
  const [criticalitySelections, setCriticalitySelections] = useState<Set<string>>(() => new Set(readListState<string[]>('workOrdersCriticality', [])));
  const [criticalityPopoverOpen, setCriticalityPopoverOpen] = useState(false);
  const [selectedPostponementReason, setSelectedPostponementReason] = useState(() => readListState<string>('workOrdersPostponementReason', ""));
  const VALID_TABS = new Set(["Planned", "Due", "Overdue", "Postponed", "Unplanned", "Pending Approval", "Completed"]);
  const [activeTab, setActiveTab] = useState(() => {
    const savedTab = sessionStorage.getItem('workOrdersActiveTab');
    if (savedTab) {
      // Handle legacy "Active" tab name - map to "Planned"
      const resolved = savedTab === "Active" ? "Planned" : savedTab;
      return VALID_TABS.has(resolved) ? resolved : "Planned";
    }
    return "Planned";
  });

  useEffect(() => {
    try {
      sessionStorage.setItem('workOrdersActiveTab', activeTab);
    } catch {}
  }, [activeTab]);
  const [showPlanner, setShowPlanner] = useState(false);
  const [postponeDialogOpen, setPostponeDialogOpen] = useState(false);
  const [rePostponeDialogOpen, setRePostponeDialogOpen] = useState(false);
  const [postponeApprovalDialogOpen, setPostponeApprovalDialogOpen] = useState(false);
  const [postponeApprovalWorkOrder, setPostponeApprovalWorkOrder] = useState<WorkOrderWithHydratedData | null>(null);
  const [overdueReasonDialogOpen, setOverdueReasonDialogOpen] = useState(false);
  const [overdueReasonWorkOrder, setOverdueReasonWorkOrder] = useState<WorkOrderWithHydratedData | null>(null);
  const [unplannedWorkOrderFormOpen, setUnplannedWorkOrderFormOpen] = useState(false);
  const [selectedWorkOrder, setSelectedWorkOrder] = useState<WorkOrder | null>(null);
  const [rhLowerApprovalNotice, setRhLowerApprovalNotice] = useState<{
    submittedRH: number;
    latestRH: number;
    latestRHDate: string | null;
  } | null>(null);
  
  // Pagination state (persisted — see readListState note above)
  const [currentPage, setCurrentPage] = useState(() => readListState<number>('workOrdersPage', 1));
  const [itemsPerPage, setItemsPerPage] = useState(() => readListState<number>('workOrdersPageSize', 10));

  const [woSortField, setWoSortField] = useState<WOSortField | null>(() => readListState<WOSortField | null>('workOrdersSortField', null));
  const [woSortDir, setWoSortDir] = useState<WOSortDir>(() => readListState<WOSortDir>('workOrdersSortDir', "asc"));

  // Write-through persistence for the list state restored above.
  useEffect(() => { writeListState('workOrdersSearch', searchTerm); }, [searchTerm]);
  useEffect(() => { writeListState('workOrdersPeriodFilter', periodFilter); }, [periodFilter]);
  useEffect(() => { writeListState('workOrdersCriticality', Array.from(criticalitySelections)); }, [criticalitySelections]);
  useEffect(() => { writeListState('workOrdersPostponementReason', selectedPostponementReason); }, [selectedPostponementReason]);
  useEffect(() => { writeListState('workOrdersPage', currentPage); }, [currentPage]);
  useEffect(() => { writeListState('workOrdersPageSize', itemsPerPage); }, [itemsPerPage]);
  useEffect(() => { writeListState('workOrdersSortField', woSortField); }, [woSortField]);
  useEffect(() => { writeListState('workOrdersSortDir', woSortDir); }, [woSortDir]);

  // Modify mode integration  
  const { isModifyMode, targetId, fieldChanges } = useModifyMode();
  const [location, setLocation] = useLocation();
  const { toast } = useToast("Work Order Update Failed");
  const { vesselId, setVesselId, isMyVessels, assignedVesselIds, applyVesselScope, pickerVessels, myVesselsEmpty } = useVessel();
  // 'my' aggregate scope with no assigned vessels yields nothing — don't fetch.
  const vesselScopeReady = !!vesselId && (!isMyVessels || assignedVesselIds.length > 0);
  const vesselScopeKey = isMyVessels ? `my:${assignedVesselIds.join(',')}` : vesselId;
  const { isSailAdmin, isClientAdmin, isVessel, isHeadOfDept } = useUIRole();
  const { isOfficeUser, currentUser, domain } = useAuth();
  const accountScopeKey = `${domain ?? ''}|${currentUser?.userUuid ?? ''}|${currentUser?.role ?? ''}|${currentUser?.userType ?? ''}`;
  const rankOverrideAccountKey = `${accountScopeKey}|${currentUser?.id ?? ''}|${currentUser?.username ?? ''}`;
  const [manualRankOverride, setManualRankOverride] = useState<StoredRankOverride | null>(() =>
    readWorkOrdersRankOverride(rankOverrideAccountKey),
  );
  const effectiveManualOverride = useMemo<StoredRankOverride | null>(() => {
    if (manualRankOverride && manualRankOverride.accountKey === rankOverrideAccountKey) {
      return manualRankOverride;
    }
    return readWorkOrdersRankOverride(rankOverrideAccountKey);
  }, [rankOverrideAccountKey, manualRankOverride]);

  const needsRankIdLookup =
    !!currentUser &&
    currentUser.userType === "Ship" &&
    effectiveManualOverride === null &&
    !currentUser.rank_name?.trim() &&
    !!currentUser.rankId?.trim();

  const { data: availableRanksData, isPending: availableRanksPending } = useQuery<RankApiRow[]>({
    queryKey: ['/technical/api/admin/available-ranks'],
    staleTime: 5 * 60 * 1000,
    enabled: needsRankIdLookup,
    retry: false,
  });

  const { selectedRank, isReady: rankFilterReady } = useMemo(
    () =>
      resolveWorkOrderRankFilterState({
        currentUser,
        accountKey: rankOverrideAccountKey,
        manualOverride: effectiveManualOverride,
        availableRanks: availableRanksData,
        availableRanksPending,
      }),
    [currentUser, rankOverrideAccountKey, effectiveManualOverride, availableRanksData, availableRanksPending],
  );

  const handleRankChange = useCallback(
    (nextRank: string) => {
      const nextOverride: StoredRankOverride = {
        accountKey: rankOverrideAccountKey,
        value: nextRank,
      };
      writeWorkOrdersRankOverride(nextOverride);
      setManualRankOverride(nextOverride);
    },
    [rankOverrideAccountKey],
  );
  const browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { resolvedUserName } = useResolvedUserName();
  // Office (shore) replacement for the removed every-minute auto-scan: on shore,
  // WO generation is on-demand. The ship generates on its daily schedule.
  const { isShore } = useSyncInstanceInfo();
  // The effective tier is resolved from each row's vessel settings. This keeps
  // mixed My Vessels and fleet views aligned with the server's live policy.
  const { isSuperintendentLockEnabled } = useApprovalPolicy();
  const { data: vessels = [] } = useVessels();
  
  // Retain the existing debounce for table paging and server-backed exports.
  // Seed with the (possibly restored) searchTerm so the ""→restored transition
  // 300ms after mount doesn't trip the page-1 reset effect below.
  const [debouncedSearch, setDebouncedSearch] = useState(searchTerm);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const criticalityParam = useMemo(
    () => Array.from(criticalitySelections).sort().join(','),
    [criticalitySelections]
  );
  // Work Order Batching: all work orders, only those in a batch, or only those that are not.
  const [batchFilter, setBatchFilter] = useState<'' | 'batched' | 'not_batched'>('');

  const getReadParams = useCallback(() => {
    const params = new URLSearchParams();
    params.set('timeZone', browserTimeZone);
    applyVesselScope(params);
    if (isMyVessels) params.set('scope', 'my');
    params.set('status', activeTab);
    if (debouncedSearch) params.set('search', debouncedSearch);
    if (periodFilter) params.set('period', JSON.stringify(periodFilter));
    if (selectedRank && selectedRank !== 'all') params.set('rank', selectedRank);
    if (criticalityParam) params.set('criticality', criticalityParam);
    if (selectedPostponementReason && selectedPostponementReason !== 'all') params.set('postponementReason', selectedPostponementReason);
    if (woSortField) { params.set('sortBy', woSortField); params.set('sortDir', woSortDir); }
    if (batchFilter) params.set('batch', batchFilter);
    return params;
  }, [applyVesselScope, browserTimeZone, isMyVessels, activeTab, debouncedSearch, periodFilter, selectedRank, criticalityParam, selectedPostponementReason, woSortField, woSortDir, batchFilter]);
  const readStamp = `${accountScopeKey}|${getReadParams().toString()}`;
  const readStampRef = useRef(readStamp);
  readStampRef.current = readStamp;
  const completeReadAbort = useRef<AbortController | null>(null);
  useEffect(() => () => { completeReadAbort.current?.abort(); }, [readStamp]);

  // Only the main table uses application-server paging. Independent SQL reads
  // (exports, review queue and availability) retain their existing paths.
  const listQueryReady = vesselScopeReady && rankFilterReady;
  const listParams = getReadParams();
  listParams.set('page', String(currentPage));
  listParams.set('pageSize', String(itemsPerPage));
  const { data: listPage, isLoading, isFetching, error } = useQuery(
    workOrderTablePageQuery<WorkOrderWithHydratedData>(
      accountScopeKey, vesselScopeKey,
      `/technical/api/work-orders/list-page?${listParams.toString()}`, listQueryReady,
    ),
  );
  const paginatedWorkOrders = listQueryReady ? listPage?.items ?? [] : [];
  const totalItems = listQueryReady ? listPage?.total ?? 0 : 0;
  const statusCounts = listQueryReady ? listPage?.statusCounts ?? {} : {};
  const uniqueRanks = listQueryReady ? listPage?.rankOptions ?? [] : [];
  const rankDropdownOptions = useMemo(
    () => ensureSelectedRankInOptions(uniqueRanks, selectedRank),
    [uniqueRanks, selectedRank],
  );
  const approvalTierCounts = listQueryReady ? listPage?.approvalTierCounts : undefined;

  const { data: componentJobsAvailability, isError: componentJobsLoadError } = useQuery<{ count: number }>({
    queryKey: ['/technical/api/work-orders/component-jobs-availability', accountScopeKey, vesselScopeKey],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams();
      applyVesselScope(params);
      if (isMyVessels) params.set('scope', 'my');
      const response = await fetch(`/technical/api/work-orders/component-jobs-availability?${params.toString()}`, { signal });
      if (!response.ok) throw await workOrderResponseError(response);
      return (await response.json()).data;
    },
    enabled: vesselScopeReady,
  });

  const { data: postponementReasonMasterList } = useQuery<{ listValue: string; displayOrder: number; isActive: boolean }[]>({
    queryKey: ['/technical/api/fleet/master-lists', 'postponementReason'],
    queryFn: async () => {
      const r = await fetch('/technical/api/fleet/master-lists?listType=postponementReason');
      if (!r.ok) throw new Error(`Failed to fetch postponement reasons: ${r.status}`);
      const json = await r.json();
      return Array.isArray(json) ? json : [];
    },
  });

  const dbActivePostponementReasons: string[] =
    postponementReasonMasterList && postponementReasonMasterList.length > 0
      ? postponementReasonMasterList
          .filter((i) => i.isActive)
          .sort((a, b) => a.displayOrder - b.displayOrder)
          .map((i) => i.listValue)
      : [];

  const filterPostponementReasons: string[] = [
    ...(dbActivePostponementReasons.length > 0 ? dbActivePostponementReasons : [...POSTPONEMENT_REASONS]),
    "Other Reason",
  ];

  // Create work order mutation
  const createWorkOrderMutation = useMutation({
    mutationFn: async (data: InsertWorkOrder) => {
      const response = await apiRequest('POST', '/technical/api/work-orders', data);
      return response.json();
    },
    onSuccess: () => {
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
      toast({ title: "Success", description: "Work order created successfully" });
    },
    onError: (error: any) => {
      toast({ title: "Work Order Creation Failed", description: error.message || "Failed to create work order", variant: "destructive" });
    }
  });
  
  // Update work order mutation
  const updateWorkOrderMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: Partial<InsertWorkOrder> }) => {
      const response = await apiRequest('PATCH', `/technical/api/work-orders/${id}`, data);
      return response.json();
    },
    onSuccess: (result: any) => {
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
      const lowerRhSkipped = result?.rhUpdateSkipped || result?.rhUpdateOutcome === 'skipped_lower';
      if (lowerRhSkipped) {
        setRhLowerApprovalNotice({
          submittedRH: Number(result.submittedRH),
          latestRH: Number(result.latestRH),
          latestRHDate: result.latestRHDate || null,
        });
        toast({ title: "Approved", description: "Work order approved without lowering the live Running Hours value." });
      } else {
        toast({ title: "Success", description: "Work order updated successfully" });
      }
    },
    onError: (error: any) => {
      toast({ title: "Work Order Update Failed", description: error.message || "Failed to update work order", variant: "destructive" });
    }
  });
  
  // Delete work order mutation
  const deleteWorkOrderMutation = useMutation({
    mutationFn: async (id: string) => {
      const response = await apiRequest('DELETE', `/technical/api/work-orders/${id}`);
      return response.json();
    },
    onSuccess: () => {
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
      toast({ title: "Success", description: "Work order deleted successfully" });
    },
    onError: (error: any) => {
      toast({ title: "Work Order Delete Failed", description: error.message || "Failed to delete work order", variant: "destructive" });
    }
  });

  // Office on-demand "Generate Now" — runs the generation sweep for the selected
  // vessel (replaces the removed every-minute shore auto-scan; for setup/QA).
  const generateNowMutation = useMutation({
    mutationFn: async (targetVesselId: string) => {
      const response = await apiRequest('POST', '/technical/api/work-orders/generate-now', { vesselId: targetVesselId });
      return response.json();
    },
    onSuccess: (result: any) => {
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
      const statusRefreshMessage = result?.statusRefresh?.outcome === 'completed'
        ? `Status check completed: checked ${result.statusRefresh.scanned}, updated ${result.statusRefresh.changed}.`
        : result?.statusRefresh?.outcome === 'skipped'
          ? 'Status refresh was skipped. Run Generate Now again to retry.'
          : result?.statusRefresh?.outcome === 'failed'
            ? 'Status refresh failed. Run Generate Now again to retry.'
            : '';
      toast({
        title: result?.generated > 0 ? "Work orders generated" : "No work orders due",
        description: [result?.message || "Generation complete.", statusRefreshMessage].filter(Boolean).join(' '),
      });
    },
    onError: (error: any) => {
      toast({ title: "Generation failed", description: error.message || "Failed to generate work orders", variant: "destructive" });
    }
  });

  // Handle preview mode from "View Changes" button
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const previewChanges = urlParams.get('previewChanges');
    const changeRequestId = urlParams.get('changeRequestId');
    const targetType = urlParams.get('targetType');
    const previewTargetId = urlParams.get('targetId');
    
    // Auto-navigate to work order page if navigating from "View Changes"
    if (previewChanges === '1' && targetType === 'workOrder' && previewTargetId) {
      setLocation(`/pms/work-order/${previewTargetId}`);
    }
  }, [location, setLocation]);

  // Server metadata counts the complete selected scope, independently of filters.
  const tabs = [
    { id: "Planned", label: "Scheduled", count: statusCounts["Planned"] ?? 0 },
    { id: "Due", label: "Due", count: statusCounts["Due"] ?? 0 },
    { id: "Overdue", label: "Overdue", count: statusCounts["Overdue"] ?? 0 },
    { id: "Postponed", label: "Postponed", count: statusCounts["Postponed"] ?? 0 },
    { id: "Unplanned", label: "Unplanned", count: statusCounts["Unplanned"] ?? 0 },
    { id: "Pending Approval", label: "Pending Approval", count: statusCounts["Pending Approval"] ?? 0 },
    { id: "Completed", label: "Completed", count: statusCounts["Completed"] ?? 0 },
  ];

  const getStatusBadgeColor = getWoStatusBadgeColor;

  const woColumnDefs: ColDef[] = useMemo(() => {
    const cols: ColDef[] = [
      {
        headerName: 'Component',
        field: 'component',
        minWidth: 160,
        flex: 1,
        cellRenderer: (params: any) => {
          const wo = params.data;
          if (!wo) return null;
          const isRejectedWO = wo.wasRejected === true;
          return (
            <div className="flex items-center gap-1 min-w-0 overflow-hidden w-full">
              <span className={`truncate ${isRejectedWO ? 'text-red-600' : ''}`}>{wo.component}</span>
              {isRejectedWO && activeTab === "Due" && (
                <span className="ml-1 px-2 py-0.5 bg-red-100 text-red-700 text-xs rounded shrink-0">Previously Rejected</span>
              )}
            </div>
          );
        },
      },
      {
        headerName: 'Work Order No',
        field: 'workOrderNo',
        minWidth: 150,
        flex: 1,
        cellRenderer: (params: any) => {
          const wo = params.data;
          if (!wo) return null;
          const isRejectedWO = wo.wasRejected === true;
          const displayValue = (activeTab === "Pending Approval" || activeTab === "Completed") && wo.executionId
            ? wo.executionId
            : wo.workOrderNo || wo.templateCode;
          return (
            <span className={isRejectedWO ? 'text-red-600' : 'text-blue-600'}>{displayValue}</span>
          );
        },
      },
    ];

    cols.push(
      {
        headerName: 'Job Title',
        field: 'jobTitle',
        minWidth: 220,
        flex: 2,
        cellRenderer: (params: any) => {
          const wo = params.data;
          if (!wo) return null;
          const isRejectedWO = wo.wasRejected === true;
          return (
            <div className={`flex items-center gap-1 min-w-0 overflow-hidden w-full ${isRejectedWO ? 'text-red-600' : ''}`}>
              <span className="truncate">{wo.jobTitle}</span>
              {(wo.maintenanceBasis === "Running Hours" || wo.maintenanceBasis === "Dual Frequency") && (
                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 whitespace-nowrap shrink-0" data-testid={`badge-rh-${wo.id}`}>
                  RH
                </span>
              )}
            </div>
          );
        },
        tooltipValueGetter: (params: any) => params.data?.jobTitle || '',
      },
      {
        headerName: 'Assigned to',
        field: 'assignedTo',
        minWidth: 140,
        flex: 1,
      },
      {
        headerName: activeTab === "Pending Approval" || activeTab === "Completed" ? "Submitted Date" : activeTab === "Unplanned" ? "Created Date" : "Due Date",
        field: 'dueDate',
        minWidth: 160,
        flex: 1,
        cellRenderer: (params: any) => {
          const wo = params.data;
          if (!wo) return null;
          if (activeTab === "Pending Approval" || activeTab === "Completed") {
            return <span>{wo.submittedDate ? formatProfessionalDate(wo.submittedDate) : '—'}</span>;
          }
          if (activeTab === "Unplanned") {
            return <span>{wo.dueDate ? formatProfessionalDate(wo.dueDate) : wo.submittedDate ? formatProfessionalDate(wo.submittedDate) : '—'}</span>;
          }
          const displayedDueDate = getDisplayedWorkOrderDueDate(wo);
           const isExpectedDueDate = isDisplayedWorkOrderDueDateExpected(wo);
          return (
            <div className="flex items-center gap-2">
              <span data-testid={`text-due-date-${wo.id}`}>
                {displayedDueDate ? formatProfessionalDate(displayedDueDate) : '—'}
              </span>
               {displayedDueDate && isExpectedDueDate && (
                 <span
                   className="inline-flex items-center rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 whitespace-nowrap"
                   data-testid={`badge-expected-due-date-${wo.id}`}
                 >
                   Expected
                 </span>
               )}
              {displayedDueDate && wo.leadTimeValue && wo.leadTimeUnit && (() => {
                const leadTimeStatus = calculateLeadTimeStatus(displayedDueDate, wo.leadTimeValue, wo.leadTimeUnit);
                if (leadTimeStatus.isInLeadTimePeriod) {
                  return (
                    <div className="relative group">
                      <AlertTriangle
                        className={`h-4 w-4 ${
                          leadTimeStatus.daysUntilDue !== null && leadTimeStatus.daysUntilDue <= 3 ? 'text-red-600' :
                          leadTimeStatus.daysUntilDue !== null && leadTimeStatus.daysUntilDue <= 7 ? 'text-orange-500' :
                          'text-yellow-500'
                        }`}
                        data-testid={`icon-lead-time-warning-${wo.id}`}
                      />
                      <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 bg-gray-900 text-white text-xs rounded whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-[9999]">
                        {leadTimeStatus.daysUntilDue} day{leadTimeStatus.daysUntilDue !== 1 ? 's' : ''} until due
                      </div>
                    </div>
                  );
                }
                return null;
              })()}
            </div>
          );
        },
        comparator: (valueA: any, valueB: any, nodeA: any, nodeB: any) => {
          const woA = nodeA?.data;
          const woB = nodeB?.data;
          if (!woA || !woB) return 0;
          const useSubmitted = activeTab === "Pending Approval" || activeTab === "Completed";
          const aVal = useSubmitted ? (woA.submittedDate || "") : (getDisplayedWorkOrderDueDate(woA) || "");
          const bVal = useSubmitted ? (woB.submittedDate || "") : (getDisplayedWorkOrderDueDate(woB) || "");
          return aVal.localeCompare(bVal);
        },
      }
    );

    if (shouldShowNextDueHourColumn(activeTab)) {
      cols.push({
        headerName: 'Due Hour',
        field: 'nextDueHour',
        minWidth: 145,
        flex: 1,
        valueGetter: (params: any) => {
          const value = params.data?.nextDueHour;
          return value != null && Number.isFinite(Number(value)) ? Number(value) : null;
        },
        valueFormatter: (params: any) =>
          params.value != null ? `${Number(params.value).toLocaleString()} RH` : '—',
        cellRenderer: (params: any) => {
          const wo = params.data;
          if (!wo) return null;
          const rhTarget = params.value;
          const rhCurrent = wo.currentRH ?? (wo.currentReading != null ? Number(wo.currentReading) : null);
          const hasTarget = rhTarget != null && Number.isFinite(Number(rhTarget));
          const hasCurrent = rhCurrent != null && Number.isFinite(Number(rhCurrent));
          if (!hasTarget) return <span>—</span>;
          return (
            <div className="relative group">
              <span className="text-gray-900 font-medium" data-testid={`text-next-due-hour-${wo.id}`}>
                {Number(rhTarget).toLocaleString()} RH
              </span>
              <div className="absolute bottom-full left-0 mb-2 px-3 py-2 bg-gray-900 text-white text-xs rounded shadow-lg whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-[9999]">
                <div className="flex flex-col gap-1">
                  <span>Next Due RH: {Number(rhTarget).toLocaleString()}</span>
                  <span>Current RH: {hasCurrent ? Number(rhCurrent).toLocaleString() : '—'}</span>
                  {hasCurrent ? (
                    <span className={Number(rhTarget) - Number(rhCurrent) <= 0 ? 'text-red-300 font-semibold' : 'text-green-300'}>
                      Remaining RH: {(Number(rhTarget) - Number(rhCurrent)).toLocaleString()}
                    </span>
                  ) : (
                    <span className="text-gray-400">Remaining RH: —</span>
                  )}
                </div>
              </div>
            </div>
          );
        },
      });
    }

    if (activeTab === "Planned") {
      cols.push({
        headerName: 'Planned Date',
        field: 'plannedDate',
        minWidth: 130,
        flex: 1,
        valueFormatter: (params: any) => params.value ? formatProfessionalDate(params.value) : '—',
      });
    }

    if (activeTab === "Postponed") {
      cols.push(
        {
          headerName: 'Postpone Until',
          field: 'postponementEndDate',
          minWidth: 130,
          flex: 1,
          valueFormatter: (params: any) => params.value ? formatProfessionalDate(params.value) : '—',
        },
        {
          headerName: 'Postponement Reason',
          field: 'postponementReason',
          minWidth: 200,
          flex: 1,
          valueFormatter: (params: any) => params.value || '—',
        }
      );
    }

    if (activeTab === "Pending Approval") {
      cols.push(
        {
          headerName: 'Pending From',
          field: 'approver',
          minWidth: 130,
          flex: 0,
          cellRenderer: (params: any) => {
            const approver = params.value;
            if (!approver) return <span className="text-gray-400 text-xs">—</span>;
            return <span className="px-2 py-0.5 rounded text-xs font-medium bg-blue-50 text-blue-700" data-testid={`text-approver-${params.data?.id}`}>{approver}</span>;
          },
        },
        {
          headerName: 'Days Late',
          field: 'daysLate',
          minWidth: 110,
          flex: 0,
          cellRenderer: (params: any) => {
            const daysLate = params.value;
            if (daysLate == null || daysLate === 0) return <span className="text-green-600 text-xs font-medium">On Time</span>;
            if (daysLate >= 1 && daysLate <= 6) return <span className="text-yellow-600 text-xs font-medium">{daysLate} days late</span>;
            if (daysLate >= 7 && daysLate <= 14) return <span className="text-orange-600 text-xs font-medium">{daysLate} days late</span>;
            return <span className="text-red-600 text-xs font-bold">{daysLate} days late <AlertTriangle className="inline h-3 w-3" /></span>;
          },
        },
        {
          headerName: 'Approval Tier',
          field: 'approvalTier',
          minWidth: 130,
          flex: 0,
          cellRenderer: (params: any) => {
            const wo = params.data;
            const tier = effectiveApprovalTier(params.value, isSuperintendentLockEnabled(wo?.vesselId));
            const approverLabel = wo?.approver || 'HOD';
            if (tier === "superintendent_locked") return (
              <TooltipProvider delayDuration={150}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-800 cursor-default" data-testid={`approval-tier-locked-${wo?.id}`}>
                      <Lock className="inline h-3 w-3 mr-0.5" /> Locked
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="left" collisionPadding={8} className="max-w-[280px]">
                    <p className="font-semibold text-xs mb-1">Reason for Lock:</p>
                    {buildLockReasonMessages(wo).map((msg, i) => (
                      <p key={i} className="text-xs">• {msg}</p>
                    ))}
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            );
            if (tier === "superintendent_notification") return <span className="px-2 py-0.5 rounded text-xs font-medium bg-orange-100 text-orange-800">Supt. Notified</span>;
            if (tier === "ce_with_justification") return <span className="px-2 py-0.5 rounded text-xs font-medium bg-yellow-100 text-yellow-800">{approverLabel} + Remarks</span>;
            return <span className="px-2 py-0.5 rounded text-xs font-medium bg-green-100 text-green-800">Standard</span>;
          },
        }
      );
    }

    cols.push({
      headerName: 'Status',
      field: 'status',
      minWidth: 250, // 8-Dec-2026: room for the form approval badge next to the status
      flex: 1,
      cellRenderer: (params: any) => {
        const wo = params.data;
        if (!wo) return null;
        if (wo.status === 'Rejected') {
          return (
            <div className="flex flex-row items-center gap-1 overflow-hidden w-full min-w-0">
              <span className={`px-3 py-1 rounded-full text-xs font-medium shrink-0 ${getStatusBadgeColor('rejected')}`}>Rejected</span>
              <span className={`px-2 py-0.5 rounded text-xs shrink-0 ${getStatusBadgeColor(wo.computedStatus || 'Active')}`}>
                {wo.computedStatus === 'Due (Grace P)' ? 'Grace P' : (wo.computedStatus || 'Active')}
              </span>
            </div>
          );
        }
        return (
          <div className="flex flex-row items-center gap-1 overflow-hidden w-full min-w-0">
            <span className={`px-3 py-1 rounded-full text-xs font-medium shrink-0 ${getStatusBadgeColor(getDisplayStatus(wo))}`}>
              {getDisplayStatus(wo) === 'Due (Grace P)' ? 'Grace P' : getDisplayStatus(wo)}
            </span>
            {(wo as any).batchRole && (
              <span className="flex items-center gap-1 shrink-0" data-testid={`batch-mark-${wo.id}`}
                title={(wo as any).batchRole === 'master' ? `Master of a batch of ${(wo as any).batchSize ?? ''} work orders` : `Inherited work order of the batch of ${(wo as any).batchMasterNo ?? 'its Master'}: filled, submitted and approved from the Master`}>
                <BatchRoleBadge role={(wo as any).batchRole} />
                {(wo as any).batchRole === 'inherited' && <span className="text-[11px] text-indigo-700 whitespace-nowrap">via Master{(wo as any).batchMasterNo ? ` ${(wo as any).batchMasterNo}` : ''}</span>}
              </span>
            )}
            {wo.formApprovalPending === true && (
              <span className="px-3 py-1 rounded-full text-xs font-medium bg-indigo-100 text-indigo-800 border border-indigo-300 shrink-0" data-testid={`badge-form-approval-${wo.id}`}
                title="A form of this work order is completed and waiting for office approval">
                {isVessel ? 'Awaiting Form Approval' : 'Form Approval Pending'}
              </span>
            )}
            {(wo.missedCycles ?? 0) >= 1 && (
              <span className="px-3 py-1 rounded-full text-xs font-medium bg-amber-500 text-white" data-testid={`badge-skipped-cycles-${wo.id}`}>
                ⚠ {wo.missedCycles} Cycle{(wo.missedCycles ?? 0) > 1 ? 's' : ''} Skipped
              </span>
            )}
            {activeTab === "Overdue" && getEffectiveStatus(wo) === "Overdue" && (
              wo.overdueReason ? (
                <button
                  onClick={(e) => { e.stopPropagation(); setOverdueReasonWorkOrder(wo); setOverdueReasonDialogOpen(true); }}
                  className="px-2 py-0.5 rounded text-xs font-medium bg-green-100 text-green-800 hover:bg-green-200 text-left"
                  title={`Reason: ${wo.overdueReason}`}
                  data-testid={`badge-overdue-reason-set-${wo.id}`}
                >
                  ✓ Reason set
                </button>
              ) : (
                <button
                  onClick={(e) => { e.stopPropagation(); setOverdueReasonWorkOrder(wo); setOverdueReasonDialogOpen(true); }}
                  className="px-2 py-0.5 rounded text-xs font-medium bg-gray-100 text-gray-600 hover:bg-gray-200 border border-dashed border-gray-400 text-left"
                  data-testid={`button-set-overdue-reason-${wo.id}`}
                >
                  + Set Reason
                </button>
              )
            )}
          </div>
        );
      },
      comparator: (valueA: any, valueB: any, nodeA: any, nodeB: any) => {
        const STATUS_ORDER: Record<string, number> = {
          "Overdue": 0, "Due": 1, "Due (Grace P)": 2, "Active": 3,
          "Pending Approval": 4, "Postponed": 5, "Draft": 6, "Completed": 7,
        };
        const aS = nodeA?.data?.computedStatus || nodeA?.data?.status || "";
        const bS = nodeB?.data?.computedStatus || nodeB?.data?.status || "";
        return (STATUS_ORDER[aS] ?? 99) - (STATUS_ORDER[bS] ?? 99);
      },
    });

    if (activeTab === "Completed") {
      cols.push(
        {
          headerName: 'Approval Tier',
          field: 'approvalTier',
          minWidth: 130,
          flex: 0,
          cellRenderer: (params: any) => {
            const woCompleted = params.data;
            const tier = effectiveApprovalTier(params.value, isSuperintendentLockEnabled(woCompleted?.vesselId));
            if (tier === "superintendent_locked") return (
              <TooltipProvider delayDuration={150}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-800 cursor-default" data-testid={`approval-tier-locked-completed-${woCompleted?.id}`}>
                      <Lock className="inline h-3 w-3 mr-0.5" /> Locked
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="left" collisionPadding={8} className="max-w-[280px]">
                    <p className="font-semibold text-xs mb-1">Reason for Lock:</p>
                    {buildLockReasonMessages(woCompleted).map((msg, i) => (
                      <p key={i} className="text-xs">• {msg}</p>
                    ))}
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            );
            if (tier === "superintendent_notification") return <span className="px-2 py-0.5 rounded text-xs font-medium bg-orange-100 text-orange-800">Supt. Notified</span>;
            if (tier === "ce_with_justification") { const woApprover = woCompleted?.approver || 'HOD'; return <span className="px-2 py-0.5 rounded text-xs font-medium bg-yellow-100 text-yellow-800">{woApprover} + Remarks</span>; }
            return <span className="px-2 py-0.5 rounded text-xs font-medium bg-green-100 text-green-800">Standard</span>;
          },
        },
        {
          headerName: 'Date Completed',
          field: 'dateCompleted',
          minWidth: 140,
          flex: 1,
          valueFormatter: (params: any) => formatProfessionalDate(params.value),
        }
      );
    }

    cols.push({
      headerName: 'Actions',
      field: 'id',
      minWidth: 110,
      flex: 0,
      sortable: false,
      resizable: false,
      cellRenderer: (params: any) => {
        const wo = params.data;
        if (!wo) return null;
        return (
          <div className="flex items-center justify-center gap-2">
            {activeTab === "Pending Approval" && effectiveApprovalTier(wo.approvalTier, isSuperintendentLockEnabled(wo.vesselId)) === "superintendent_locked" ? (
              <div className="relative group" data-testid={`locked-action-${wo.id}`}>
                <Lock className="h-4 w-4 text-gray-400" />
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 bg-gray-900 text-white text-xs rounded whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-[9999]">
                  Locked — Awaiting Superintendent acknowledgment
                </div>
              </div>
            ) : (
              <>
                {getDisplayStatus(wo) !== "Completed" && (
                  <>
                    <button
                      className="p-1 hover:bg-gray-200 rounded"
                      onClick={(e) => { e.stopPropagation(); handlePencilClick(wo); }}
                      title="Edit Template"
                      data-testid={`button-edit-wo-${wo.id}`}
                    >
                      <Pen className="h-4 w-4 text-gray-600" />
                    </button>
                    {!isVessel && getDisplayStatus(wo) !== "Pending Approval" && getDisplayStatus(wo) !== "Awaiting Level 2 Review" && (
                      <button
                        className="p-1 hover:bg-gray-200 rounded"
                        onClick={(e) => { e.stopPropagation(); handleTimerClick(wo); }}
                        title="Postpone Work Order"
                        data-testid={`button-postpone-wo-${wo.id}`}
                      >
                        <Timer className="h-4 w-4 text-gray-600" />
                      </button>
                    )}
                  </>
                )}
                {getDisplayStatus(wo) === "Completed" && (
                  <button
                    className="p-1 hover:bg-gray-200 rounded"
                    onClick={(e) => { e.stopPropagation(); handleWorkOrderClick(wo); }}
                    title="View Work Order"
                    data-testid={`button-view-wo-${wo.id}`}
                  >
                    <Eye className="h-4 w-4 text-gray-600" />
                  </button>
                )}
              </>
            )}
          </div>
        );
      },
    });

    return cols;
  }, [activeTab, isVessel, isSuperintendentLockEnabled]);

  const handleWoSortChanged = (field: string | null, direction: 'asc' | 'desc') => {
    if (!field) {
      setWoSortField(null);
      setWoSortDir("asc");
    } else {
      const mapped = AG_FIELD_TO_SORT_FIELD[field];
      if (mapped) {
        setWoSortField(mapped);
        setWoSortDir(direction);
      }
    }
  };

  // The server selects a page after complete-scope filtering and approved ordering.
  const totalPages = Math.ceil(totalItems / itemsPerPage);
  
  // Reset to page 1 when filters or sort CHANGE. Non-user hydrations must be
  // skipped or they clobber the page just restored from sessionStorage (the
  // approve-and-return reset bug): (1) the initial mount run, (2) VesselContext's
  // async hydration, and (3) Ship default-rank hydration (including async rank_id lookup).
  const skipMountPageReset = useRef(true);
  const prevVesselIdRef = useRef<string | null | undefined>(undefined);
  const prevRankFilterReadyRef = useRef(false);
  useEffect(() => {
    const isMount = skipMountPageReset.current;
    if (isMount) skipMountPageReset.current = false;
    const prevVesselId = prevVesselIdRef.current;
    prevVesselIdRef.current = vesselId;
    const prevRankFilterReady = prevRankFilterReadyRef.current;
    prevRankFilterReadyRef.current = rankFilterReady;
    if (
      !shouldResetWorkOrdersPage({
        isMount,
        prevVesselId,
        vesselId,
        prevRankFilterReady,
        rankFilterReady,
      })
    ) {
      return;
    }
    setCurrentPage(1);
  }, [activeTab, debouncedSearch, periodFilter, selectedRank, rankFilterReady, criticalitySelections, selectedPostponementReason, vesselId, woSortField, woSortDir]);

  const skipMountSortReset = useRef(true);
  useEffect(() => {
    if (skipMountSortReset.current) { skipMountSortReset.current = false; return; }
    setWoSortField(null);
    setWoSortDir("asc");
  }, [activeTab]);
  
  // Clamp current page when total pages shrinks (e.g., after deletion or filter change)
  useEffect(() => {
    if (totalPages > 0 && currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [totalPages, currentPage]);

  // Pagination handlers
  const goToPage = (page: number) => {
    if (page >= 1 && page <= totalPages) {
      setCurrentPage(page);
    }
  };
  
  const handleItemsPerPageChange = (value: string) => {
    setItemsPerPage(Number(value));
    setCurrentPage(1);
  };

  // QA round 2 (PP-04/AP-04): open the review popup for a WO awaiting office approval. Since the
  // 25-Sep cutover the old Level 1/2 step rows are no longer created, so the status is the signal;
  // the legacy step check is kept for requests raised before the cutover.
  const isAwaitingOfficeReview = async (workOrder: WorkOrderWithHydratedData): Promise<boolean> => {
    if (workOrder.status === 'Awaiting Office Approval' || (workOrder as any).computedStatus === 'Awaiting Office Approval') return true;
    try {
      const res = await fetch(`/technical/api/work-orders/${workOrder.id}/postpone-approval-steps`, { credentials: 'include' });
      const steps: any[] = res.ok ? await res.json() : [];
      return steps.some((s: any) => s.status === 'Pending');
    } catch {
      return false; // network error: fall through to the postpone form, as before
    }
  };

  const handlePostponeClick = async (workOrder: WorkOrderWithHydratedData) => {
    if (isOfficeUser && await isAwaitingOfficeReview(workOrder)) {
      setPostponeApprovalWorkOrder(workOrder);
      setPostponeApprovalDialogOpen(true);
      return;
    }
    setSelectedWorkOrder(workOrder);
    setPostponeDialogOpen(true);
  };

  // Phase 2 — approval queue: capture the FULL ordered pending set (same
  // filters + sort the officer is looking at, reproduced client-side over the
  // full fetch exactly like the export builders do) and walk it on the form
  // page with approve-auto-advance.
  const [startingQueue, setStartingQueue] = useState(false);
  const handleStartReviewQueue = async () => {
    setStartingQueue(true);
    try {
      const stamp = readStampRef.current;
      completeReadAbort.current?.abort();
      const abort = new AbortController();
      completeReadAbort.current = abort;
      const response = await fetch(`/technical/api/work-orders/review-queue?${getReadParams()}`, { signal: abort.signal });
      if (!response.ok) throw await workOrderResponseError(response);
      const { data: { ids } } = await response.json() as { data: { ids: string[] } };
      if (abort.signal.aborted || stamp !== readStampRef.current) return;
      if (ids.length === 0) {
        toast({ title: "Nothing to review", description: "No work orders pending approval for the current filters." });
        return;
      }
      startApprovalQueue(ids, vesselId ?? null);
      setLocation(`/pms/work-order/${ids[0]}`);
    } catch (err: any) {
      if (err?.name !== 'AbortError')
        toast({ title: "Could not start review queue", description: err?.message, variant: "destructive" });
    } finally {
      setStartingQueue(false);
    }
  };

  const handleWorkOrderClick = (workOrder: WorkOrder) => {
    // Navigate to work order detail page (full-screen)
    setLocation(`/pms/work-order/${workOrder.id}`);
  };

  const handlePencilClick = (workOrder: WorkOrder) => {
    setLocation(`/pms/work-order/${workOrder.id}`);
  };

  const handleTimerClick = async (workOrder: WorkOrderWithHydratedData) => {
    if (isOfficeUser && await isAwaitingOfficeReview(workOrder)) {
      setPostponeApprovalWorkOrder(workOrder);
      setPostponeApprovalDialogOpen(true);
      return;
    }
    // Work Order Batching: an Inherited work order is postponed with its Master; the postponement is changed there.
    if ((workOrder as any).postponedWithMaster) {
      toast({ title: 'Postponed with its Master', description: `This work order is postponed together with its Master work order${(workOrder as any).postponedWithMasterNo ? ` ${(workOrder as any).postponedWithMasterNo}` : ''}. Change the postponement on the Master.` });
      return;
    }
    // WO already has an approved postponement — open the Re-Postponement screen
    if (workOrder.status === 'Postponement Approved' || workOrder.computedStatus === 'Postponement Approved') {
      setSelectedWorkOrder(workOrder);
      setRePostponeDialogOpen(true);
      return;
    }
    setSelectedWorkOrder(workOrder);
    setPostponeDialogOpen(true);
  };

  const postponeApproveMutation = useMutation({
    mutationFn: async ({ id, remarks }: { id: string; remarks: string }) => {
      const res = await apiRequest('POST', `/technical/api/work-orders/${id}/postpone-approve`, {
        approvalRemarks: remarks || null,
      });
      return res.json();
    },
    onSuccess: () => {
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
      toast({ title: 'Postponement Approved', description: 'Work order due date has been updated.' });
      setPostponeApprovalDialogOpen(false);
      setPostponeApprovalWorkOrder(null);
    },
    onError: (error: any) => {
      toast({ title: 'Approval Blocked', description: error, variant: 'destructive' });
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
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
      toast({ title: 'Postponement Rejected', description: 'Work order has been reverted to Due/Overdue.' });
      setPostponeApprovalDialogOpen(false);
      setPostponeApprovalWorkOrder(null);
    },
    onError: (error: any) => {
      toast({ title: 'Postponement Rejection Failed', description: error, variant: 'destructive' });
    },
  });

  const handleApprove = (workOrderId: string, approverRemarks?: string) => {
    const workOrder = paginatedWorkOrders.find(wo => wo.executionId === workOrderId || wo.id === workOrderId);
    if (!workOrder) return;
    
    // Use the actual completion date from the work order (user-entered date when work was completed)
    // Priority: completionDateTime > dateCompleted > undefined (let backend handle validation)
    // Keep full ISO timestamp - do not trim to date-only to preserve time information
    const actualCompletionDate = workOrder.completionDateTime || workOrder.dateCompleted || undefined;
    
    // Calculate next due date/reading based on actual completion date
    let nextDueDate = undefined;
    let nextDueReading = undefined;
    
    if (workOrder.maintenanceBasis === "Calendar" && actualCompletionDate) {
      const completionDate = new Date(actualCompletionDate);
      // Validate date is parseable before calculating next due
      if (!isNaN(completionDate.getTime())) {
        const freq = parseInt(workOrder.frequencyValue || "0");
        if (workOrder.frequencyUnit === "Days") {
          completionDate.setDate(completionDate.getDate() + freq);
        } else if (workOrder.frequencyUnit === "Weeks") {
          completionDate.setDate(completionDate.getDate() + (freq * 7));
        } else if (workOrder.frequencyUnit === "Months") {
          completionDate.setMonth(completionDate.getMonth() + freq);
        } else if (workOrder.frequencyUnit === "Years") {
          completionDate.setFullYear(completionDate.getFullYear() + freq);
        }
        nextDueDate = completionDate.toISOString().split('T')[0];
      }
    } else if (workOrder.maintenanceBasis === "Running Hours" && workOrder.currentReading) {
      nextDueReading = (parseInt(workOrder.currentReading) + parseInt(workOrder.frequencyValue || "0")).toString();
    }
    
    const updateData: Record<string, any> = {
      status: "Completed",
      approvalAction: "approved",
      approver: resolvedUserName,
      approverRemarks,
      approvalDate: new Date().toISOString(),
      nextDueDate,
      nextDueReading
    };
    
    // Only set dateCompleted if we have an actual completion date from the work order
    if (actualCompletionDate) {
      updateData.dateCompleted = actualCompletionDate;
    }
    
    updateWorkOrderMutation.mutate({ id: workOrder.id, data: updateData });
  };

  const handleReject = (workOrderId: string, rejectionComments: string) => {
    const workOrder = paginatedWorkOrders.find(wo => wo.executionId === workOrderId || wo.id === workOrderId);
    if (!workOrder) return;
    
    const updateData = {
      status: "Rejected",
      approver: resolvedUserName,
      approverRemarks: rejectionComments,
      rejectionDate: new Date().toISOString()
    };
    
    updateWorkOrderMutation.mutate({ id: workOrder.id, data: updateData });
  };

  const postponeRequestMutation = useMutation({
    mutationFn: async ({ id, data, method }: { id: string; data: any; method: 'POST' | 'PUT' }) => {
      const response = await apiRequest(method, `/technical/api/work-orders/${id}/postpone-request`, data);
      return response.json();
    },
    onSuccess: () => {
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
      toast({ title: "Postponement Submitted", description: "Your postponement request has been sent to the office for approval." });
      setPostponeDialogOpen(false);
    },
    onError: (error: any) => {
      toast({ title: "Postponement Failed", description: error, variant: "destructive" });
    },
  });

  const rePostponeRequestMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => {
      const response = await apiRequest('POST', `/technical/api/work-orders/${id}/re-postpone-request`, data);
      return response.json();
    },
    onSuccess: () => {
      invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
      toast({ title: "Re-Postponement Submitted", description: "Your re-postponement request has been sent to the office for approval." });
      setRePostponeDialogOpen(false);
    },
    onError: (error: any) => {
      toast({ title: "Re-postponement Failed", description: error, variant: "destructive" });
    },
  });

  const handlePostponeConfirm = (workOrderId: string, postponeData: any) => {
    const wo = paginatedWorkOrders.find(w => w.id === workOrderId);
    const isResubmit = wo?.status === 'Awaiting Office Approval' || wo?.computedStatus === 'Awaiting Office Approval' ||
                       wo?.status === 'Postponement Rejected' || wo?.computedStatus === 'Postponement Rejected';
    postponeRequestMutation.mutate({
      id: workOrderId,
      method: isResubmit ? 'PUT' : 'POST',
      data: {
        postponeDate: postponeData.postponeDate,
        nextDueDate: postponeData.nextDueDate,
        reason: postponeData.reason,
        postponementRemarks: postponeData.postponementRemarks,
        approver: postponeData.approver || 'Office',
        duration: postponeData.duration,
      },
    });
  };

  const handleRePostponeConfirm = (workOrderId: string, postponeData: any) => {
    rePostponeRequestMutation.mutate({
      id: workOrderId,
      data: {
        postponeDate: postponeData.postponeDate,
        nextDueDate: postponeData.nextDueDate,
        reason: postponeData.reason,
        postponementRemarks: postponeData.postponementRemarks,
        approver: postponeData.approver || 'Office',
        duration: postponeData.duration,
      },
    });
  };

  const handleAddWorkOrderClick = () => {
    setLocation('/pms/work-order/new/general');
  };

  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportingType, setExportingType] = useState<string | null>(null);

  const vesselName = useMemo(() => {
    if (!vesselId) return 'All Vessels';
    const vessel = vessels.find(v => v.id === vesselId);
    return vessel?.name || vesselId;
  }, [vesselId, vessels]);

  const exportServerFile = async (kind: 'wo-excel' | 'wo-pdf' | 'component-jobs') => {
    const stamp = readStampRef.current;
    const params = getReadParams().toString();
    completeReadAbort.current?.abort();
    const abort = new AbortController();
    completeReadAbort.current = abort;
    setExportingType(kind === 'component-jobs' ? 'cj-excel' : kind);
    try {
      const now = new Date();
      const timestamp = format(now, 'yyyyMMdd_HHmm');
      const title = activeTab === 'Postponed' ? 'Postponed_Work_Orders' : 'All_Work_Orders';
      const safeVessel = vesselName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
      const filename = kind === 'component-jobs'
        ? `${safeVessel}_Jobs_${format(now, 'dd-MM-yyyy')}.xlsx`
        : kind === 'wo-excel' ? `${safeVessel}_${title}_${timestamp}.xlsx`
        : `${vesselName && vesselName !== 'All Vessels' ? `${safeVessel}_` : ''}${title}_${timestamp}.pdf`;
      const metadata = await fetch(`/technical/api/work-orders/exports?${params}`, {
        method: 'POST', signal: abort.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind, vesselName, filename, generatedAtLabel: format(now, 'dd MMM yyyy HH:mm'),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          locale: Intl.DateTimeFormat().resolvedOptions().locale,
        }),
      });
      if (!metadata.ok) throw await workOrderResponseError(metadata);
      const { data } = await metadata.json() as {
        data: { token: string; filename: string; rowCount: number; issues: string[] };
      };
      if (abort.signal.aborted || stamp !== readStampRef.current) return;
      const response = await fetch(`/technical/api/work-orders/exports/${data.token}?${params}`, { signal: abort.signal });
      if (!response.ok) throw await workOrderResponseError(response);
      const blob = await response.blob();
      if (abort.signal.aborted || stamp !== readStampRef.current) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = data.filename;
      document.body.appendChild(anchor);
      try { anchor.click(); } finally {
        anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      if (kind === 'component-jobs') setComponentJobsExportIssues(data.issues);
      toast({
        title: data.issues.length ? 'Export Complete — Review Needed' : 'Export Complete',
        description: `Exported ${data.rowCount} ${kind === 'component-jobs' ? 'component jobs' : 'work orders'} to ${kind === 'wo-pdf' ? 'PDF' : 'Excel'}${data.issues.length ? ` with ${data.issues.length} review notices.` : '.'}`,
      });
    } catch (error: any) {
      if (error?.name !== 'AbortError' && stamp === readStampRef.current)
        toast({ title: 'Export Failed', description: error?.message || 'Failed to generate export', variant: 'destructive' });
    } finally { setExportingType(null); }
  };

  const exportWorkOrdersExcel = async () => {
    await exportServerFile('wo-excel');
  };

  const exportWorkOrdersPdf = async () => {
    await exportServerFile('wo-pdf');
  };

  const exportComponentJobsExcel = async () => {
    if (!componentJobsAvailability?.count) {
      toast({ title: "No Data", description: "No component jobs available to export.", variant: "destructive" });
      return;
    }
    await exportServerFile('component-jobs');
  };

  if (showPlanner) {
    return (
      <WorkOrderPlanner
        onBack={() => setShowPlanner(false)}
        vesselId={vesselId || ""}
        vesselName={vesselName || ""}
      />
    );
  }

  return (
    <div className="flex flex-col h-full space-y-4">
      {/* Header with Status Tabs */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-2xl font-bold text-gray-900 shrink-0" data-testid="C1">
          <Marker id="C1" />Work Orders (W.O)
        </h1>
        
        {/* Status Tabs */}
        <div className="bg-gray-100 rounded-md p-1 flex items-center gap-0.5">
          {tabs.map((tab, index) => {
            const markerId = index === 0 ? "C4" : index === 1 ? "C5" : index === 2 ? "C6" : index === 3 ? "C33" : index === 4 ? "C98" : index === 5 ? "C7" : "C8";
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap ${
                  activeTab === tab.id
                    ? "bg-[#52baf3] text-white"
                    : "text-gray-700 hover:bg-gray-200"
                }`}
                data-testid={markerId}
              >
                <Marker id={markerId} />
                {tab.label}
                {tab.id !== "Completed" && tab.count > 0 && (
                  <span className="ml-2 px-1.5 py-0.5 bg-red-500 text-white rounded-full text-xs">
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        
        <div className="flex gap-2 items-center">
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-2 bg-white dark:bg-gray-800 text-[#0f172a] dark:text-white border-gray-300 dark:border-gray-600"
            onClick={() => setShowPlanner(true)}
            data-testid="button-planner-view"
          >
            <Calendar className="h-4 w-4" />
            Planner
          </Button>
          {isShore && (isSailAdmin || isClientAdmin || isHeadOfDept) && (
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-2 bg-white dark:bg-gray-800 text-[#0f172a] dark:text-white border-gray-300 dark:border-gray-600"
            onClick={() => { if (vesselId && vesselId !== 'all' && vesselId !== 'my') generateNowMutation.mutate(vesselId); }}
            disabled={generateNowMutation.isPending || !vesselId || vesselId === 'all' || vesselId === 'my'}
            title={(!vesselId || vesselId === 'all' || vesselId === 'my') ? 'Select a specific vessel to generate work orders' : 'Generate due work orders for this vessel now'}
            data-testid="button-generate-now"
          >
            {generateNowMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
            Generate Now
          </Button>
          )}
          {(isSailAdmin || isClientAdmin || isHeadOfDept || isVessel) && (
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-2 bg-white dark:bg-gray-800 text-[#0f172a] dark:text-white border-gray-300 dark:border-gray-600"
            onClick={() => setExportDialogOpen(true)}
            data-testid="button-export-wo"
          >
            <Download className="h-4 w-4" />
            Export
          </Button>
          )}
          {isSailAdmin && (
          <Button 
            size="sm" 
            className="bg-[#5dc86f] hover:bg-[#4db85f] text-white hidden"
            onClick={handleAddWorkOrderClick}
            data-testid="C2"
          >
            <Marker id="C2" />
            <Plus className="h-4 w-4 mr-1" />
            Add W.O
          </Button>
          )}
          <Button 
            size="sm" 
            className="bg-[#5dc86f] hover:bg-[#4db85f] text-white"
            onClick={() => setLocation('/pms/work-order/unplanned/new')}
            data-testid="C3"
          >
            <Marker id="C3" />
            <Plus className="h-4 w-4 mr-1" />
            Unplanned W.O
          </Button>
        </div>
      </div>

      {/* Filters - Single Row */}
      <div className="flex items-center gap-3 flex-wrap">
        {isOfficeUser && (
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-gray-600">Vessel:</span>
            <Select value={(vesselId === 'all' || vesselId === 'my') ? '' : vesselId} onValueChange={setVesselId}>
              <SelectTrigger
                className="w-[200px] h-8 bg-white border-gray-300 text-sm text-gray-700 shadow-sm hover:bg-gray-50"
                data-testid="C15"
              >
                <Marker id="C15" />
                <SelectValue placeholder="Choose vessel" />
              </SelectTrigger>
              <SelectContent>
                {myVesselsEmpty ? (
                  <div className="px-2 py-1.5 text-sm text-gray-500" data-testid="select-no-assigned-vessels">
                    No assigned vessels
                  </div>
                ) : (
                  pickerVessels.map(vessel => (
                    <SelectItem key={vessel.id} value={vessel.id}>
                      {vessel.name}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
          </div>
        )}

        <div className="relative w-64" data-testid="C10">
          <Marker id="C10" />
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
          <Input
            placeholder="Search work orders..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-10 h-8 bg-white border-gray-300 text-sm text-gray-700 placeholder:text-gray-500 shadow-sm"
          />
        </div>

        <div data-testid="C11">
          <Marker id="C11" />
          <PeriodFilter
            value={periodFilter}
            onChange={setPeriodFilter}
            className="w-40 h-8 bg-white border-gray-300 text-sm text-gray-700 shadow-sm"
          />
        </div>

        <Select value={selectedRank} onValueChange={handleRankChange}>
          <SelectTrigger
            className="w-40 h-8 bg-white border-gray-300 text-sm text-gray-700 shadow-sm hover:bg-gray-50"
            data-testid="C12"
          >
            <Marker id="C12" />
            <SelectValue placeholder="All Ranks" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Ranks</SelectItem>
            {rankDropdownOptions.map((rank) => (
              <SelectItem key={rank} value={rank}>
                {rank}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Popover open={criticalityPopoverOpen} onOpenChange={setCriticalityPopoverOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              className="w-44 h-8 justify-between px-3 bg-white border-gray-300 text-sm font-normal text-gray-700 shadow-sm hover:bg-gray-50 hover:text-gray-700"
              data-testid="C14"
            >
              <Marker id="C14" />
              <span className="truncate">
                {(() => {
                  if (criticalitySelections.size === 0 || criticalitySelections.size === 3) return "Criticality";
                  const labels: string[] = [];
                  if (criticalitySelections.has("critical")) labels.push("Critical Jobs");
                  if (criticalitySelections.has("non-critical")) labels.push("Non Critical Jobs");
                  if (criticalitySelections.has("critical-component")) labels.push("Critical Equipment Jobs");
                  return labels.join(", ");
                })()}
              </span>
              <ChevronDown className="h-4 w-4 ml-1 shrink-0 opacity-50" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-56 p-1" align="start">
            <div className="space-y-0.5">
              {(() => {
                const INDIVIDUAL_OPTIONS = ["critical", "non-critical", "critical-component"];
                const OPTIONS = [
                  { value: "all", label: "All" },
                  { value: "critical", label: "Critical Jobs" },
                  { value: "non-critical", label: "Non Critical Jobs" },
                  { value: "critical-component", label: "Critical Equipment Jobs" },
                ];
                return OPTIONS.map((opt) => {
                const isAll = opt.value === "all";
                const isChecked = isAll
                  ? criticalitySelections.size === 3
                  : criticalitySelections.has(opt.value);
                const handleToggle = () => {
                  setCriticalitySelections((prev) => {
                    const next = new Set(prev);
                    if (isAll) {
                      if (prev.size === 3) {
                        next.clear();
                      } else {
                        INDIVIDUAL_OPTIONS.forEach((v) => next.add(v));
                      }
                    } else {
                      if (next.has(opt.value)) {
                        next.delete(opt.value);
                      } else {
                        next.add(opt.value);
                      }
                    }
                    return next;
                  });
                };
                return (
                  <label
                    key={opt.value}
                    className="flex items-center gap-2 cursor-pointer px-2 py-1.5 rounded-sm text-sm text-gray-700 hover:bg-accent hover:text-accent-foreground transition-colors"
                    data-testid={`criticality-${opt.value}`}
                  >
                    <Checkbox
                      checked={isChecked}
                      onCheckedChange={handleToggle}
                    />
                    <span>{opt.label}</span>
                  </label>
                );
              });
              })()}
            </div>
          </PopoverContent>
        </Popover>

        <Select
          value={batchFilter || "all"}
          onValueChange={(v) => setBatchFilter((v === "all" ? "" : v) as '' | 'batched' | 'not_batched')}
        >
          <SelectTrigger
            className="w-32 h-8 bg-white border-gray-300 text-sm text-gray-700 shadow-sm hover:bg-gray-50"
            title="Work orders completed together as a batch (one Master and its Inherited work orders)"
            data-testid="select-batch-filter"
          >
            <SelectValue placeholder="Batch: all" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Batch: all</SelectItem>
            <SelectItem value="batched">In a batch</SelectItem>
            <SelectItem value="not_batched">Not in a batch</SelectItem>
          </SelectContent>
        </Select>

        <Button
          variant="outline"
          className="h-8 bg-white border-gray-300 text-sm font-normal text-gray-700 shadow-sm hover:bg-gray-50 hover:text-gray-900"
          onClick={() => {
            setSearchTerm("");
            setPeriodFilter(null);
            handleRankChange("");
            setCriticalitySelections(new Set());
            setSelectedPostponementReason("");
            setBatchFilter('');
          }}
          data-testid="button-clear-filters"
        >
          Clear
        </Button>
      </div>

      {/* Pending Approval Summary Stat Bar */}
      {activeTab === "Pending Approval" && (() => {
        const lockedCount = approvalTierCounts?.superintendent_locked ?? 0;
        const notifiedCount = approvalTierCounts?.superintendent_notification ?? 0;
        const ceRemarksCount = approvalTierCounts?.ce_with_justification ?? 0;
        const standardCount = approvalTierCounts?.standard ?? 0;
        const statCards = [
          { icon: Lock, label: "Locked (Supt. Required)", count: lockedCount, bg: "bg-red-100 dark:bg-red-900/30", text: "text-red-800 dark:text-red-300", testId: "stat-locked" },
          { icon: AlertTriangle, label: "Supt. Notified", count: notifiedCount, bg: "bg-orange-100 dark:bg-orange-900/30", text: "text-orange-800 dark:text-orange-300", testId: "stat-supt-notified" },
          { icon: Pen, label: "HOD Remarks Required", count: ceRemarksCount, bg: "bg-yellow-100 dark:bg-yellow-900/30", text: "text-yellow-800 dark:text-yellow-300", testId: "stat-ce-remarks" },
          { icon: Eye, label: "Standard Approval", count: standardCount, bg: "bg-green-100 dark:bg-green-900/30", text: "text-green-800 dark:text-green-300", testId: "stat-standard" },
        ];
        return (
          <div className="flex items-stretch gap-3" data-testid="pending-approval-stat-bar">
            <div className="grid grid-cols-4 gap-3 flex-1">
              {statCards.map((card) => (
                <div
                  key={card.testId}
                  className={`flex items-center gap-3 rounded-md px-4 py-3 ${card.count === 0 ? "bg-gray-100 dark:bg-gray-800 opacity-60" : card.bg}`}
                  data-testid={card.testId}
                >
                  <card.icon className={`h-5 w-5 ${card.count === 0 ? "text-gray-400" : card.text}`} />
                  <div>
                    <div className={`text-xl font-bold ${card.count === 0 ? "text-gray-400" : card.text}`} data-testid={`${card.testId}-count`}>{card.count}</div>
                    <div className={`text-xs ${card.count === 0 ? "text-gray-400" : card.text}`}>{card.label}</div>
                  </div>
                </div>
              ))}
            </div>
            {/* Phase 2 — approval queue: walk every pending WO with approve-auto-advance,
                no pagination round-trips. Locked WOs appear in the queue locked (Skip only). */}
            <Button
              className="h-auto px-4 bg-[#1E5A8E] hover:bg-[#174a78] text-white shrink-0"
              disabled={startingQueue || totalItems === 0}
              onClick={handleStartReviewQueue}
              data-testid="button-start-review-queue"
            >
              {startingQueue ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <ListChecks className="h-4 w-4 mr-2" />}
              Review Queue{totalItems > 0 ? ` (${totalItems})` : ''}
            </Button>
          </div>
        );
      })()}

      {error && (
        <p role="alert" className="text-sm text-red-600">
          Work orders could not be loaded: {error instanceof Error ? error.message : 'Please try again.'}
        </p>
      )}
      {/* Work Orders Table - AG Grid */}
      <div className="flex-1 overflow-hidden">
        <WOAgGridTable
          columnDefs={woColumnDefs}
          rowData={paginatedWorkOrders}
          loading={vesselScopeReady && (!rankFilterReady || isLoading || isFetching)}
          height="100%"
          onRowClicked={(event: RowClickedEvent) => {
            const target = event.event?.target as HTMLElement;
            if (target?.closest('button')) return;
            if (event.data) handleWorkOrderClick(event.data);
          }}
          onSortChanged={handleWoSortChanged}
          getRowClass={(params: any) => {
            const isRejected = params.data?.wasRejected === true;
            if (isRejected) return 'wo-rejected-row';
            return undefined;
          }}
          noRowsMessage={
            error ? "Work orders could not be loaded."
            : myVesselsEmpty ? "No assigned vessels available."
            : !vesselScopeReady ? "Select a vessel to load work orders."
            : activeTab === "Postponed"
              ? "No postponed work orders found for the selected filters."
              : "No work orders found for the selected filters."
          }
          testId="work-orders-grid"
        />
      </div>

      {/* Pagination Footer */}
      <div className="p-4 bg-gray-50 border-t border-gray-200 flex items-center justify-between" data-testid="pagination-footer">
        <div className="flex items-center gap-2 text-sm text-gray-600">
          <span>Show</span>
          <Select value={String(itemsPerPage)} onValueChange={handleItemsPerPageChange}>
            <SelectTrigger className="w-20 h-8" data-testid="select-items-per-page">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="5">5</SelectItem>
              <SelectItem value="10">10</SelectItem>
              <SelectItem value="20">20</SelectItem>
              <SelectItem value="50">50</SelectItem>
              <SelectItem value="100">100</SelectItem>
            </SelectContent>
          </Select>
          <span>items per page</span>
        </div>
        
        <div className="flex items-center gap-2 text-sm text-gray-600" data-testid="pagination-info">
          <span>
            Showing {totalItems === 0 ? 0 : (currentPage - 1) * itemsPerPage + 1} - {Math.min(currentPage * itemsPerPage, totalItems)} of {totalItems} work orders
          </span>
        </div>
        
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => goToPage(1)}
            disabled={currentPage === 1}
            className="h-8 w-8 p-0"
            data-testid="button-first-page"
          >
            <ChevronsLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => goToPage(currentPage - 1)}
            disabled={currentPage === 1}
            className="h-8 w-8 p-0"
            data-testid="button-prev-page"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          
          <div className="flex items-center gap-1 px-2">
            <span className="text-sm text-gray-600">Page</span>
            <Input
              type="number"
              min={1}
              max={totalPages || 1}
              value={currentPage}
              onChange={(e) => {
                const value = parseInt(e.target.value);
                if (!isNaN(value)) goToPage(value);
              }}
              className="w-14 h-8 text-center"
              data-testid="input-page-number"
            />
            <span className="text-sm text-gray-600">of {totalPages || 1}</span>
          </div>
          
          <Button
            variant="outline"
            size="sm"
            onClick={() => goToPage(currentPage + 1)}
            disabled={currentPage >= totalPages}
            className="h-8 w-8 p-0"
            data-testid="button-next-page"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => goToPage(totalPages)}
            disabled={currentPage >= totalPages}
            className="h-8 w-8 p-0"
            data-testid="button-last-page"
          >
            <ChevronsRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Postpone Work Order Dialog */}
      <PostponeWorkOrderDialog
        isOpen={postponeDialogOpen}
        onClose={() => setPostponeDialogOpen(false)}
        workOrder={selectedWorkOrder}
        onConfirm={handlePostponeConfirm}
      />

      {/* Re-Postponement Dialog — opened when WO status is 'Postponement Approved' */}
      <RePostponeWorkOrderDialog
        isOpen={rePostponeDialogOpen}
        onClose={() => setRePostponeDialogOpen(false)}
        workOrder={selectedWorkOrder}
        onConfirm={handleRePostponeConfirm}
      />

      {/* Office: Postponement Approval Dialog */}
      <PostponeApprovalDialog
        isOpen={postponeApprovalDialogOpen}
        onClose={() => { setPostponeApprovalDialogOpen(false); setPostponeApprovalWorkOrder(null); }}
        workOrder={postponeApprovalWorkOrder}
        onApprove={(id, remarks) => postponeApproveMutation.mutate({ id, remarks })}
        onReject={(id, remarks) => postponeRejectMutation.mutate({ id, remarks })}
        isSubmitting={postponeApproveMutation.isPending || postponeRejectMutation.isPending}
      />

      {/* Overdue Reason Dialog */}
      <OverdueReasonDialog
        workOrder={overdueReasonWorkOrder}
        open={overdueReasonDialogOpen}
        onClose={() => {
          setOverdueReasonDialogOpen(false);
          setOverdueReasonWorkOrder(null);
        }}
        onSaved={() => {
          invalidateByUrlPrefix(['/technical/api/work-orders', '/technical/api/jobs']);
        }}
      />

      <AlertDialog open={!!rhLowerApprovalNotice}>
        <AlertDialogContent data-testid="dialog-list-rh-lower-approval">
          <AlertDialogHeader>
            <AlertDialogTitle>Work Order Approved — Running Hours Unchanged</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3">
                <p>The Work Order was approved, but the lower submitted reading was not applied to live Running Hours.</p>
                <div className="rounded-md border bg-muted/40 p-3 text-sm">
                  <div><strong>Submitted reading:</strong> {rhLowerApprovalNotice?.submittedRH} RH</div>
                  <div>
                    <strong>Latest live reading:</strong> {rhLowerApprovalNotice?.latestRH} RH
                    {rhLowerApprovalNotice?.latestRHDate ? ` (${rhLowerApprovalNotice.latestRHDate})` : ''}
                  </div>
                </div>
                <p>The submitted value remains in the Work Order completion history.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction onClick={() => setRhLowerApprovalNotice(null)}>OK</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Unplanned Work Order Form */}
      <UnplannedWorkOrderForm
        isOpen={unplannedWorkOrderFormOpen}
        onClose={() => setUnplannedWorkOrderFormOpen(false)}
        vesselId={vesselId}
        onSubmit={async (formData) => {
          console.log('[API_UNPLANNED_WO] Submitting unplanned WO:', formData);
          try {
            await createWorkOrderMutation.mutateAsync(formData);
            setUnplannedWorkOrderFormOpen(false);
          } catch (error) {
            console.error('[API_UNPLANNED_WO] Error:', error);
            throw error;
          }
        }}
      />

      {(isSailAdmin || isClientAdmin || isHeadOfDept || isVessel) && (
      <Dialog open={exportDialogOpen} onOpenChange={setExportDialogOpen}>
        <DialogContent className="sm:max-w-md" data-testid="dialog-export-wo">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">Export Work Orders</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="border rounded-lg p-4 space-y-3" data-testid="export-section-component-jobs">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#1E5A8E]" />
                <span className="font-medium text-gray-900">Export Component Jobs</span>
              </div>
              <p className="text-sm text-gray-500">All jobs linked to components for this vessel in import sheet format</p>
              {componentJobsLoadError && <p className="text-sm text-red-600">Jobs could not be loaded. Refresh this page before exporting.</p>}
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={exportComponentJobsExcel}
                  disabled={!!exportingType || !componentJobsAvailability?.count}
                  data-testid="button-export-cj-excel"
                >
                  {exportingType === 'cj-excel' ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Download className="h-4 w-4 mr-1" />}
                  Excel
                </Button>
              </div>
            </div>

            <div className="border rounded-lg p-4 space-y-3" data-testid="export-section-all-wo">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#1E5A8E]" />
                <span className="font-medium text-gray-900">
                  {activeTab === "Postponed" ? "Export Postponed Work Orders" : "Export All Work Orders"}
                </span>
              </div>
              <p className="text-sm text-gray-500">
                {activeTab === "Postponed"
                  ? "Postponed work orders with postponement details, end dates, and authorization"
                  : "Complete listing of all work orders with status, due dates, and assignments"}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={exportWorkOrdersExcel}
                  disabled={!!exportingType}
                  data-testid="button-export-wo-excel"
                >
                  {exportingType === 'wo-excel' ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Download className="h-4 w-4 mr-1" />}
                  Excel
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={exportWorkOrdersPdf}
                  disabled={!!exportingType}
                  data-testid="button-export-wo-pdf"
                >
                  {exportingType === 'wo-pdf' ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <FileText className="h-4 w-4 mr-1" />}
                  PDF
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      )}


      <Dialog open={componentJobsExportIssues !== null} onOpenChange={open => { if (!open) setComponentJobsExportIssues(null); }}>
        <DialogContent className="sm:max-w-2xl" data-testid="dialog-component-jobs-export-review">
          <DialogHeader>
            <DialogTitle>Component Jobs Export — Import Review</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-gray-600">
            The workbook has been downloaded. Saved values have not been changed.
            Run the job import preview before importing: ranks, spare codes, existing jobs and
            vessel/component references still need to pass the current import checks.
            Importing in Add mode may reject jobs that already exist.
          </p>
          <p className="text-sm text-gray-600">
            The template&apos;s legacy dropdowns include Testing, Repair, Replacement, Calibration
            and Critical priority, which current job import validation rejects.
            Tool quantities are preserved in Name:Quantity text; the current importer does not
            restore them as separate quantities.
          </p>
          {componentJobsExportIssues && componentJobsExportIssues.length > 0 ? (
            <div className="max-h-72 overflow-y-auto rounded border p-3 text-sm" data-testid="component-jobs-export-issues">
              <p className="font-medium mb-2">{componentJobsExportIssues.length} review notices</p>
              <ul className="list-disc pl-5 space-y-1">
                {componentJobsExportIssues.map((issue, index) => <li className="break-words" key={index}>{issue}</li>)}
              </ul>
            </div>
          ) : (
            <p className="text-sm">No missing required fields or known value-format issues were found by the export checks. This is not an import approval.</p>
          )}
          <div className="flex justify-end">
            <Button onClick={() => setComponentJobsExportIssues(null)}>Close</Button>
          </div>
        </DialogContent>
      </Dialog>
      {/* Modify Mode Sticky Footer */}
      {isModifyMode && (
        <ModifyStickyFooter
          isVisible={true}
          hasChanges={Object.keys(fieldChanges).length > 0}
          changedFieldsCount={Object.keys(fieldChanges).length}
          onCancel={() => { window.location.href = '/pms/modify'; }}
          onSubmitChangeRequest={() => {
            // Submit change request logic will be implemented
            console.log('Submitting changes:', fieldChanges);
          }}
        />
      )}
    </div>
  );
};

export default WorkOrders;