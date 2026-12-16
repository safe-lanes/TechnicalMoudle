import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Search, FileSpreadsheet, Users, Settings, Pencil, AlertTriangle, Download, Clock, History, ArrowUpDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Plus } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PeriodFilter, PeriodFilterValue, periodFilterToDateRange, getPeriodLabel } from "@/components/filters/PeriodFilter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { downloadAuthedFile } from "@/lib/authedDownload";
import { useModifyMode } from "@/hooks/useModifyMode";
import { ModifyFieldWrapper } from "@/components/modify/ModifyFieldWrapper";
import { ModifyStickyFooter } from "@/components/modify/ModifyStickyFooter";
import { useLocation } from "wouter";
import { formatProfessionalDateTime, formatProfessionalDate } from "@/lib/dateUtils";
import { useVessel } from "@/contexts/VesselContext";
import { useUIRole } from "@/contexts/UIRoleContext";
import { usePermissions } from "@/contexts/PermissionsContext";
import { useVessels } from "@/hooks/useVessels";
import { useAuth } from "@/contexts/AuthContext";
import { Marker } from "@/components/Marker";
import WOAgGridTable from "@/components/WOAgGridTable";
import type { ColDef, ICellRendererParams } from "ag-grid-community";
import ZeroRHConfirmationDialog from "@/components/ZeroRHConfirmationDialog";
import MeterReplacedConfirmationDialog from "@/components/MeterReplacedConfirmationDialog";
import { RENEWAL_ACTION_TYPES } from "@shared/schema";
import { formatLocalDateTimeDDMMMYYYY } from "@shared/dateUtils";
import { isRhValidationEnabledForComponent } from "./rhValidationPolicy";
import { getRunningHoursErrorFeedback } from "./runningHoursErrorFeedback";
import { operationForPayload, runRhSubmissionQueue, submissionFailure, type RhSubmission } from './rhSubmissionQueue';
import { RhSubmissionResult } from './RhSubmissionResult';

interface ChildRHData {
  id: string;
  componentCode: string;
  name: string;
  currentCumulativeRH: string;
  rhCounterType?: string;
  lastUpdated: string;
  stamp?: {
    stamp: string;
    stampName: string | null;
    currentRh: string;
    rhLastUpdated: string | null;
  } | null;
}

interface RunningHoursData {
  id: string;
  cuuid: string;
  vesselId?: string | null;
  component: string;
  componentCode?: string;
  sfiCode?: string;
  componentCategory: string;
  runningHours: string;
  lastUpdated: string;
  utilizationRate?: number | null;
  periodRunningHours?: number | null;
  inheritedCount?: number;
  meterReplacedLastRh?: string | null;
  meterReplacedDate?: string | null;
  currentMeterRH?: string;
  lastUpdatedBy?: string | null;
  rhAtPeriodStart?: number | null;
  periodStartDate?: string | null;
  maxPossibleHours?: number | null;
  periodDays?: number | null;
  dataQualityWarning?: string | null;
  lastUpdatedRaw?: string | null;
  averageDailyHours?: number | null;
  currentCumulativeRHRaw?: number | null;
}


const RunningHours = () => {
  const [, navigate] = useLocation();
  const { currentUser, isOfficeUser } = useAuth();
  const [searchTerm, setSearchTerm] = useState("");
  const [periodFilter, setPeriodFilter] = useState<PeriodFilterValue | null>(null);
  const [isUpdateDialogOpen, setIsUpdateDialogOpen] = useState(false);
  const [selectedComponent, setSelectedComponent] = useState<RunningHoursData | null>(null);
  // Derived from the selected vessel's synced PMS settings. Default ON keeps
  // validation safe if the vessel has not yet received a settings record.
  const [rhValidationEnabled, setRhValidationEnabled] = useState(true);
  
  // Modify mode integration  
  const { isModifyMode, targetId, fieldChanges } = useModifyMode();
  const [updateMode, setUpdateMode] = useState<"setTotal" | "addDelta">("setTotal");
  const [meterReplaced, setMeterReplaced] = useState(false);
  const [updateForm, setUpdateForm] = useState({
    oldValue: "",
    newValue: "",
    dateUpdated: "",
    comments: "",
    oldMeterFinal: "",
    newMeterStart: "0"
  });
  const [isBulkUpdateOpen, setIsBulkUpdateOpen] = useState(false);
  const bulkBusy = useRef(false);
  const singleBusy = useRef(false);
  const singleOperation = useRef<RhSubmission>();
  const [singleOutcome, setSingleOutcome] = useState<RhSubmission>();
  const bulkOperations = useRef<Record<string, RhSubmission>>({});
  const [bulkOutcomes, setBulkOutcomes] = useState<Record<string, RhSubmission>>({});
  const [bulkProgress, setBulkProgress] = useState({ index: 0, total: 0 });
  const hasUnknownBulk = Object.values(bulkOutcomes).some(row => row.status === 'Unknown');
  const [bulkUpdateMode, setBulkUpdateMode] = useState<"setTotal" | "addDelta">("setTotal");
  const [bulkUpdateData, setBulkUpdateData] = useState<{[key: string]: {
    value: string;
    meterReplaced: boolean;
    oldMeterFinal: string;
    newMeterStart: string;
  }}>({});
  const [bulkUpdateErrors, setBulkUpdateErrors] = useState<{[key: string]: string}>({});
  const [bulkUpdateGlobal, setBulkUpdateGlobal] = useState({
    dateUpdated: new Date().toISOString().split('T')[0],
    comments: ""
  });
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  
  // Overview & History component list pagination state (matches Work Orders)
  const [overviewPage, setOverviewPage] = useState(1);
  const [overviewItemsPerPage, setOverviewItemsPerPage] = useState(10);
  const [historyCompPage, setHistoryCompPage] = useState(1);
  const [historyCompItemsPerPage, setHistoryCompItemsPerPage] = useState(10);

  // History view state
  const [activeTab, setActiveTab] = useState<"main" | "history">("main");
  const [historyPage, setHistoryPage] = useState(1);
  const [historyItemsPerPage, setHistoryItemsPerPage] = useState(10);
  const [historySortOrder, setHistorySortOrder] = useState<"asc" | "desc">("desc");
  const [historySearch, setHistorySearch] = useState("");
  const [historyPeriodFilter, setHistoryPeriodFilter] = useState<PeriodFilterValue | null>(null);
  const [historyComponentFilter, setHistoryComponentFilter] = useState("");
  const [selectedHistoryComponent, setSelectedHistoryComponent] = useState<RunningHoursData | null>(null);
  const [historyComponentSearch, setHistoryComponentSearch] = useState("");
  
  // Child RH popup state
  const [isChildRHOpen, setIsChildRHOpen] = useState(false);
  const [selectedParentForChildRH, setSelectedParentForChildRH] = useState<RunningHoursData | null>(null);
  
  // Child RH edit state
  const [editingChildId, setEditingChildId] = useState<string | null>(null);
  const [editingChildRH, setEditingChildRH] = useState<string>("");
  const [editingChildComments, setEditingChildComments] = useState<string>("");
  
  // Zero RH Renewal Confirmation Dialog state
  const [isZeroRHDialogOpen, setIsZeroRHDialogOpen] = useState(false);
  const [pendingZeroRHUpdate, setPendingZeroRHUpdate] = useState<{
    componentId: string;
    componentName: string;
    componentCode: string;
    previousRH: number;
    dateUpdated: string;
    dateLocal: string;
    comments: string;
    rhValidationEnabled: boolean;
  } | null>(null);
  
  // Meter Replaced Confirmation Dialog state
  const [isMeterReplacedDialogOpen, setIsMeterReplacedDialogOpen] = useState(false);
  const [meterReplacedConfirmation, setMeterReplacedConfirmation] = useState<{
    renewalActionType: typeof RENEWAL_ACTION_TYPES[number];
    renewalReason: string;
    renewalReference?: string;
    renewalEvidenceUrls?: string[];
  } | null>(null);
  
  const { toast } = useToast();
  const { vesselId, setVesselId, isMyVessels, assignedVesselIds, pickerVessels, myVesselsEmpty } = useVessel();
  // 'my' aggregates across the assigned mini-fleet via the 'all' read path with a
  // vesselIds allow-list. The path segment becomes 'all'; the allow-list narrows it.
  const rhScopeSegment = isMyVessels ? 'all' : vesselId;
  const rhScopeKey = isMyVessels ? `my:${assignedVesselIds.join(',')}` : vesselId;
  const rhScopeReady = !!vesselId && (!isMyVessels || assignedVesselIds.length > 0);
  const { isSailAdmin, isClientAdmin, isExternal } = useUIRole();
  const { canEdit: canEditPerm } = usePermissions();
  const canEditRH = canEditPerm("pms-running-hrs");
  const { data: vessels = [] } = useVessels();
  const { data: pmsVesselSettings = [] } = useQuery<Array<{ vesselId: string; rhValidationEnabled?: boolean }>>({
    queryKey: ['/technical/api/pms-vessel-settings'],
  });
  const isRhValidationEnabledForVessel = useCallback((componentVesselId?: string | null) => {
    // A missing vessel/settings row must fail closed. In My Vessels mode this
    // resolves from each component's own vessel instead of applying one page
    // switch to a mixed-policy aggregate.
    return isRhValidationEnabledForComponent(componentVesselId, vesselId, pmsVesselSettings);
  }, [pmsVesselSettings, vesselId]);

  const vesselRhValidationEnabled = useMemo(
    () => isMyVessels ? true : isRhValidationEnabledForVessel(vesselId),
    [isMyVessels, isRhValidationEnabledForVessel, vesselId],
  );
  const selectedComponentRhValidationEnabled = useMemo(
    () => isRhValidationEnabledForVessel(selectedComponent?.vesselId),
    [isRhValidationEnabledForVessel, selectedComponent?.vesselId],
  );

  useEffect(() => {
    setRhValidationEnabled(vesselRhValidationEnabled);
    setBulkUpdateErrors({});
  }, [vesselRhValidationEnabled]);
  
  // Fetch children RH data when popup is open
  const { data: childrenRHData, isLoading: isLoadingChildren } = useQuery<{
    parent: { componentCode: string; name: string; currentCumulativeRH: string };
    children: ChildRHData[];
  }>({
    queryKey: ['/technical/api/running-hours/children', selectedParentForChildRH?.componentCode, rhScopeKey],
    queryFn: async () => {
      // Use the normalized scope segment ('all' under My Vessels) — the raw scope
      // value is not a concrete vessel id and would resolve no components.
      const response = await fetch(`/technical/api/running-hours/children/${selectedParentForChildRH?.componentCode}?vesselId=${rhScopeSegment}`);
      if (!response.ok) throw new Error('Failed to fetch children RH');
      return response.json();
    },
    enabled: isChildRHOpen && !!selectedParentForChildRH?.componentCode
  });
  
  const openChildRHPopup = (item: RunningHoursData) => {
    setSelectedParentForChildRH(item);
    setIsChildRHOpen(true);
  };
  
  // Fetch parent components with RH-based child jobs
  const periodDateRange = useMemo(() => periodFilterToDateRange(periodFilter), [periodFilter]);
  const periodLabel = useMemo(() => getPeriodLabel(periodFilter) || 'Monthly', [periodFilter]);

  const { data: rawRunningHoursData = [], isLoading: isLoadingParents, refetch } = useQuery<any[]>({
    queryKey: ['/technical/api/running-hours/parents', rhScopeKey, periodFilter],
    queryFn: async () => {
      const params = new URLSearchParams({ vesselId: rhScopeSegment });
      if (isMyVessels) params.append('vesselIds', assignedVesselIds.join(','));
      if (periodDateRange) {
        params.append('periodFrom', periodDateRange.from.toISOString());
        params.append('periodTo', periodDateRange.to.toISOString());
      } else {
        params.append('period', 'monthly');
      }
      const response = await fetch(`/technical/api/running-hours/parents?${params}`);
      if (!response.ok) throw new Error('Failed to fetch running hour parents');
      return response.json();
    },
    enabled: rhScopeReady
  });

  // Map API data to display format
  const runningHoursData: RunningHoursData[] = Array.isArray(rawRunningHoursData) ? rawRunningHoursData.map((parent: any) => ({
    id: parent.id,
    cuuid: parent.cuuid || parent.id,
    component: parent.name || '',
    componentCode: parent.componentCode || '',
    sfiCode: parent.sfiCode || '',
    componentCategory: parent.category || '',
    runningHours: `${parseFloat(parent.currentCumulativeRH || '0').toLocaleString()} hrs`,
    // "Last Updated" shows the MAX of RH-specific sources (audit date, last_updated,
    // rh_master_updated_at) — computed server-side and sent as latestUpdate.
    lastUpdated: formatProfessionalDateTime(parent.latestUpdate || parent.lastUpdated),
    lastUpdatedRaw: parent.latestUpdate || parent.lastUpdated || null,
    utilizationRate: parent.utilizationRate ?? 0,
    periodRunningHours: parent.periodRunningHours ?? 0,
    inheritedCount: parent.inheritedCount || 0,
    meterReplacedLastRh: parent.meterReplacedLastRh || null,
    meterReplacedDate: parent.meterReplacedDate || null,
    currentMeterRH: parent.currentMeterRH || '0',
    lastUpdatedBy: parent.lastUpdatedBy || null,
    rhAtPeriodStart: parent.rhAtPeriodStart ?? null,
    periodStartDate: parent.periodStartDate ?? null,
    maxPossibleHours: parent.maxPossibleHours ?? null,
    periodDays: parent.periodDays ?? null,
    dataQualityWarning: parent.dataQualityWarning ?? null,
    averageDailyHours: parent.averageDailyHours ?? null,
    currentCumulativeRHRaw: parseFloat(parent.currentCumulativeRH || '0')
  })) : [];

  const filteredRunningHoursData = runningHoursData.filter(item =>
    !searchTerm || item.component.toLowerCase().includes(searchTerm.toLowerCase()) ||
    (item.sfiCode || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    (item.componentCode || '').toLowerCase().includes(searchTerm.toLowerCase())
  );

  const overviewTotalItems = filteredRunningHoursData.length;
  const overviewTotalPages = Math.ceil(overviewTotalItems / overviewItemsPerPage);
  const safeOverviewPage = overviewTotalPages > 0 ? Math.min(overviewPage, overviewTotalPages) : 1;
  const paginatedRunningHoursData = filteredRunningHoursData.slice(
    (safeOverviewPage - 1) * overviewItemsPerPage,
    safeOverviewPage * overviewItemsPerPage
  );
  const goToOverviewPage = (page: number) => {
    const maxPage = Math.max(1, overviewTotalPages);
    setOverviewPage(Math.min(Math.max(1, page), maxPage));
  };

  useEffect(() => {
    setOverviewPage(1);
  }, [searchTerm, periodFilter, vesselId]);

  const filteredHistoryComponents = runningHoursData.filter(item =>
    !historyComponentSearch || item.component.toLowerCase().includes(historyComponentSearch.toLowerCase()) ||
    (item.componentCode || '').toLowerCase().includes(historyComponentSearch.toLowerCase())
  );

  const historyCompTotalItems = filteredHistoryComponents.length;
  const historyCompTotalPages = Math.ceil(historyCompTotalItems / historyCompItemsPerPage);
  const safeHistoryCompPage = historyCompTotalPages > 0 ? Math.min(historyCompPage, historyCompTotalPages) : 1;
  const paginatedHistoryComponents = filteredHistoryComponents.slice(
    (safeHistoryCompPage - 1) * historyCompItemsPerPage,
    safeHistoryCompPage * historyCompItemsPerPage
  );
  const goToHistoryCompPage = (page: number) => {
    const maxPage = Math.max(1, historyCompTotalPages);
    setHistoryCompPage(Math.min(Math.max(1, page), maxPage));
  };

  useEffect(() => {
    setHistoryCompPage(1);
  }, [historyComponentSearch, vesselId]);

  // ============================================================
  // AG Grid Column Definitions for Running Hours tables
  // ============================================================
  const overviewColumnDefs: ColDef[] = useMemo(() => [
    {
      field: 'component',
      headerName: 'Component Name',
      flex: 2,
      minWidth: 180,
      tooltipField: 'component',
      cellRenderer: (params: ICellRendererParams) => (
        <span data-testid={params.node.rowIndex === 0 ? 'D13' : undefined}>
          {params.node.rowIndex === 0 && <Marker id="D13" />}
          {params.value}
        </span>
      ),
    },
    {
      field: 'sfiCode',
      headerName: 'Component Code',
      flex: 1,
      minWidth: 130,
      cellRenderer: (params: ICellRendererParams) => {
        const item = params.data as RunningHoursData;
        return (
          <span data-testid={params.node.rowIndex === 0 ? 'D14' : undefined}>
            {params.node.rowIndex === 0 && <Marker id="D14" />}
            {item.sfiCode && item.componentCode ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  sessionStorage.setItem('targetComponentCode', item.componentCode!);
                  navigate('/pms/components');
                }}
                className="text-sm text-blue-600 hover:text-blue-800 hover:underline cursor-pointer"
                data-testid={`link-sfi-code-${item.id}`}
              >
                {item.sfiCode}
              </button>
            ) : (
              <span className="text-sm text-gray-400">—</span>
            )}
          </span>
        );
      },
    },
    {
      field: 'componentCategory',
      headerName: 'Component Category',
      flex: 1,
      minWidth: 140,
      tooltipField: 'componentCategory',
      cellRenderer: (params: ICellRendererParams) => (
        <span data-testid={params.node.rowIndex === 0 ? 'D15' : undefined}>
          {params.node.rowIndex === 0 && <Marker id="D15" />}
          {params.value}
        </span>
      ),
    },
    {
      field: 'runningHours',
      headerName: 'Running Hours',
      flex: 1,
      minWidth: 130,
      cellRenderer: (params: ICellRendererParams) => (
        <span className="font-medium text-gray-900" data-testid={params.node.rowIndex === 0 ? 'D16' : undefined}>
          {params.node.rowIndex === 0 && <Marker id="D16" />}
          {params.value}
        </span>
      ),
    },
    {
      field: 'lastUpdated',
      headerName: 'Last Updated',
      flex: 1,
      minWidth: 140,
      cellRenderer: (params: ICellRendererParams) => (
        <span data-testid={params.node.rowIndex === 0 ? 'D17' : undefined}>
          {params.node.rowIndex === 0 && <Marker id="D17" />}
          {params.value}
        </span>
      ),
    },
    {
      field: 'utilizationRate',
      headerName: `Utilization Rate (${periodLabel})`,
      flex: 1,
      minWidth: 170,
      filter: 'agNumberColumnFilter',
      tooltipValueGetter: (p) => {
        const item = p.data as RunningHoursData;
        if (!item) return '';
        const rate = item.utilizationRate ?? 0;
        const periodStart = item.periodStartDate ? new Date(item.periodStartDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
        const periodEnd = periodDateRange ? periodDateRange.to.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
        const days = item.periodDays ?? 0;
        const currentRH = item.currentCumulativeRHRaw?.toLocaleString() ?? '0';
        const rhStart = item.rhAtPeriodStart?.toLocaleString() ?? '0';
        const rhAccum = item.periodRunningHours ?? 0;
        const maxHrs = item.maxPossibleHours ?? 0;
        const avgDaily = item.averageDailyHours ?? 0;
        let tooltip = `${periodLabel} Utilization: ${rate.toFixed(1)}%\n\nCalculation Details:\n━━━━━━━━━━━━━━━━━━━━━━\nPeriod: ${periodStart} to ${periodEnd} (${days} days)\nCurrent RH: ${currentRH} hrs\nRH at Period Start: ${rhStart} hrs\nRH Accumulated: ${rhAccum} hrs\nMaximum Possible: ${maxHrs.toLocaleString()} hrs (${days} days × 24 hrs/day)\n\nFormula: (${rhAccum} / ${maxHrs.toLocaleString()}) × 100 = ${rate.toFixed(1)}%`;
        if (avgDaily > 0) {
          tooltip += `\n\nInterpretation: This machinery ran on average ${avgDaily} hours per day over the last ${days} days.`;
        }
        if (item.dataQualityWarning) {
          const warnings: Record<string, string> = {
            'no_baseline': '⚠️ No audit data before period start — used oldest available entry as baseline.',
            'no_audit_history': '⚠️ No audit history found — used 0 as baseline.',
            'meter_reset': '⚠️ Meter reset detected — RH decreased during this period.',
            'capped_100': '⚠️ Calculated rate exceeded 100% — capped at 100.0%.'
          };
          tooltip += `\n\n${warnings[item.dataQualityWarning] || '⚠️ Data quality issue detected.'}`;
        }
        return tooltip;
      },
      cellRenderer: (params: ICellRendererParams) => {
        const item = params.data as RunningHoursData;
        const rate = item.utilizationRate ?? 0;
        const colorClass =
          rate === 0 ? 'text-gray-400' :
          rate <= 50 ? 'text-green-600' :
          rate <= 75 ? 'text-yellow-600' :
          rate <= 90 ? 'text-orange-500' :
          'text-red-600';
        return (
          <span className="flex items-center gap-1" data-testid={params.node.rowIndex === 0 ? 'D18' : undefined}>
            {params.node.rowIndex === 0 && <Marker id="D18" />}
            <span className={`font-medium ${colorClass}`}>{rate.toFixed(1)}%</span>
            {item.dataQualityWarning && (
              <AlertTriangle className="h-3.5 w-3.5 text-amber-500 flex-shrink-0" data-testid={`warning-utilization-${item.id}`} />
            )}
          </span>
        );
      },
    },
    {
      field: 'inheritedCount',
      headerName: 'Inherited RH',
      flex: 1,
      minWidth: 120,
      filter: 'agNumberColumnFilter',
      cellRenderer: (params: ICellRendererParams) => {
        const item = params.data as RunningHoursData;
        if (item.inheritedCount && item.inheritedCount > 0) {
          return (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-blue-600 hover:text-blue-800 hover:bg-blue-50"
              onClick={(e) => { e.stopPropagation(); openChildRHPopup(item); }}
              title="View Inherited Components"
              data-testid={params.node.rowIndex === 0 ? 'D23' : `button-inherited-rh-${item.id}`}
            >
              <Users className="h-4 w-4 mr-1" />
              <span className="text-xs font-medium">{item.inheritedCount}</span>
            </Button>
          );
        }
        return <span className="text-gray-400 text-xs">—</span>;
      },
    },
    {
      headerName: 'Update RH',
      colId: 'updateRh',
      flex: 1,
      minWidth: 110,
      sortable: false,
      filter: false,
      cellRenderer: (params: ICellRendererParams) => {
        const item = params.data as RunningHoursData;
        if (!canEditRH) return <span className="text-gray-400 text-xs">—</span>;
        return (
          <Button
            variant="outline"
            size="sm"
            className="h-8 w-8 p-0"
            onClick={(e) => { e.stopPropagation(); openUpdateDialog(item); }}
            title="Update Running Hours"
            data-testid={params.node.rowIndex === 0 ? 'D19' : `button-update-rh-${item.id}`}
          >
            {params.node.rowIndex === 0 && <Marker id="D19" />}
            <Settings className="h-4 w-4 text-gray-600" />
          </Button>
        );
      },
    },
    {
      field: 'lastUpdatedBy',
      headerName: 'Last Updated By',
      flex: 1,
      minWidth: 140,
      tooltipField: 'lastUpdatedBy',
      cellRenderer: (params: ICellRendererParams) => {
        const item = params.data as RunningHoursData;
        return (
          <span className="truncate" data-testid={`text-last-updated-by-${item.id}`}>
            {item.lastUpdatedBy || <span className="text-gray-400">—</span>}
          </span>
        );
      },
    },
  ], [periodLabel, periodDateRange, canEditRH, navigate]);

  const historyComponentColumnDefs: ColDef[] = useMemo(() => [
    {
      field: 'component',
      headerName: 'Component Name',
      flex: 2,
      minWidth: 180,
      tooltipField: 'component',
      cellRenderer: (params: ICellRendererParams) => {
        const item = params.data as RunningHoursData;
        return (
          <span className="font-medium text-gray-900 truncate" data-testid={`history-comp-name-${item.id}`}>
            {params.value}
          </span>
        );
      },
    },
    {
      field: 'componentCode',
      headerName: 'Component Code',
      flex: 1,
      minWidth: 130,
      cellRenderer: (params: ICellRendererParams) => {
        const item = params.data as RunningHoursData;
        return <span data-testid={`history-comp-code-${item.id}`}>{params.value}</span>;
      },
    },
    {
      field: 'componentCategory',
      headerName: 'Component Category',
      flex: 1,
      minWidth: 140,
      cellRenderer: (params: ICellRendererParams) => {
        const item = params.data as RunningHoursData;
        return <span data-testid={`history-comp-cat-${item.id}`}>{params.value}</span>;
      },
    },
    {
      field: 'runningHours',
      headerName: 'Running Hours',
      flex: 1,
      minWidth: 130,
      cellRenderer: (params: ICellRendererParams) => {
        const item = params.data as RunningHoursData;
        return <span data-testid={`history-comp-rh-${item.id}`}>{params.value}</span>;
      },
    },
    {
      field: 'lastUpdated',
      headerName: 'Last Updated',
      flex: 1,
      minWidth: 140,
      cellRenderer: (params: ICellRendererParams) => {
        const item = params.data as RunningHoursData;
        return <span className="text-xs" data-testid={`history-comp-updated-${item.id}`}>{params.value}</span>;
      },
    },
    {
      headerName: 'Actions',
      colId: 'historyActions',
      flex: 1,
      minWidth: 140,
      sortable: false,
      filter: false,
      cellRenderer: (params: ICellRendererParams) => {
        const item = params.data as RunningHoursData;
        return (
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs text-[#52baf3] border-[#52baf3] hover:bg-[#52baf3] hover:text-white"
            onClick={(e) => { e.stopPropagation(); handleSelectHistoryComponent(item); }}
            data-testid={`button-view-history-${item.id}`}
          >
            <History className="h-3.5 w-3.5 mr-1" />
            View History
          </Button>
        );
      },
    },
  ], []);

  const historyEntriesColumnDefs: ColDef[] = useMemo(() => [
    {
      field: 'updatedAt',
      headerName: 'Date/Time',
      flex: 1.2,
      minWidth: 150,
      sort: 'desc',
      filter: 'agDateColumnFilter',
      valueFormatter: (p) => formatHistoryDate(p.value),
      cellRenderer: (params: ICellRendererParams) => (
        <span data-testid={`history-date-${params.data.id}`}>{formatHistoryDate(params.value)}</span>
      ),
    },
    {
      field: 'componentCode',
      headerName: 'Component Code',
      flex: 1,
      minWidth: 130,
      cellRenderer: (params: ICellRendererParams) => (
        <span data-testid={`history-code-${params.data.id}`}>{params.value}</span>
      ),
    },
    {
      field: 'componentName',
      headerName: 'Component Name',
      flex: 1.5,
      minWidth: 160,
      tooltipField: 'componentName',
      cellRenderer: (params: ICellRendererParams) => (
        <span className="truncate" data-testid={`history-name-${params.data.id}`}>
          {params.value || '-'}
        </span>
      ),
    },
    {
      field: 'previousRh',
      headerName: 'Previous RH',
      flex: 1,
      minWidth: 120,
      filter: 'agNumberColumnFilter',
      type: 'numericColumn',
      cellStyle: { justifyContent: 'flex-end' },
      cellRenderer: (params: ICellRendererParams) => (
        <span data-testid={`history-prev-rh-${params.data.id}`}>
          {parseFloat(params.value || '0').toLocaleString()} hrs
        </span>
      ),
    },
    {
      field: 'newRh',
      headerName: 'New RH',
      flex: 1,
      minWidth: 120,
      filter: 'agNumberColumnFilter',
      type: 'numericColumn',
      cellStyle: { justifyContent: 'flex-end' },
      cellRenderer: (params: ICellRendererParams) => (
        <span className="font-medium" data-testid={`history-new-rh-${params.data.id}`}>
          {parseFloat(params.value || '0').toLocaleString()} hrs
        </span>
      ),
    },
    {
      field: 'deltaRh',
      headerName: 'Change',
      flex: 1,
      minWidth: 110,
      filter: 'agNumberColumnFilter',
      type: 'numericColumn',
      cellStyle: { justifyContent: 'flex-end' },
      cellRenderer: (params: ICellRendererParams) => {
        const delta = parseFloat(params.value || '0');
        const colorClass = delta < 0 ? 'text-red-600' : delta > 0 ? 'text-green-600' : 'text-gray-400';
        return (
          <span className={`font-semibold ${colorClass}`} data-testid={`history-delta-${params.data.id}`}>
            {delta > 0 ? '+' : ''}{delta.toLocaleString()} hrs
          </span>
        );
      },
    },
    {
      field: 'updatedBy',
      headerName: 'Updated By',
      flex: 1,
      minWidth: 130,
      tooltipField: 'updatedBy',
      cellRenderer: (params: ICellRendererParams) => (
        <span className="truncate" data-testid={`history-user-${params.data.id}`}>
          {params.value || '-'}
        </span>
      ),
    },
    {
      field: 'updateSource',
      headerName: 'Source',
      flex: 1,
      minWidth: 130,
      cellRenderer: (params: ICellRendererParams) => {
        const row = params.data;
        return (
          <span data-testid={`history-source-${row.id}`} className="flex items-center">
            <span className={`px-2 py-1 rounded text-xs ${getSourceBadgeStyle(row.updateSource)}`}>
              {(row.updateSource || '').toUpperCase()}
            </span>
            {row.notes && (
              <span className="ml-2 text-gray-400 text-xs truncate" title={row.notes}>
                ({row.notes.length > 20 ? row.notes.slice(0, 20) + '...' : row.notes})
              </span>
            )}
          </span>
        );
      },
    },
  ], []);


  const historyDateRange = useMemo(() => periodFilterToDateRange(historyPeriodFilter), [historyPeriodFilter]);

  const formatLocalDate = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const { data: historyResult, isLoading: isLoadingHistory } = useQuery<{
    data: any[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  }>({
    queryKey: ['/technical/api/running-hours/history', vesselId, historyPage, historyItemsPerPage, historySortOrder, historySearch, historyPeriodFilter, selectedHistoryComponent?.cuuid],
    queryFn: async () => {
      const params = new URLSearchParams({
        vesselId: vesselId || '',
        page: String(historyPage),
        pageSize: String(historyItemsPerPage),
        sortOrder: historySortOrder,
      });
      if (historySearch) params.set('search', historySearch);
      if (historyDateRange) {
        params.set('dateFrom', formatLocalDate(historyDateRange.from));
        params.set('dateTo', formatLocalDate(historyDateRange.to));
      }
      if (selectedHistoryComponent) params.set('componentId', selectedHistoryComponent.cuuid);
      const response = await fetch(`/technical/api/running-hours/history?${params.toString()}`);
      if (!response.ok) throw new Error('Failed to fetch history');
      return response.json();
    },
    enabled: activeTab === 'history' && !!selectedHistoryComponent
  });

  useEffect(() => {
    setHistoryPage(1);
  }, [historyItemsPerPage, historySearch, historyPeriodFilter, selectedHistoryComponent, vesselId]);

  useEffect(() => {
    setSelectedHistoryComponent(null);
    setHistoryComponentSearch("");
  }, [vesselId]);

  useEffect(() => {
    if (activeTab !== 'history') {
      setHistoryPeriodFilter(null);
      setHistorySearch("");
      setHistoryPage(1);
    }
  }, [activeTab]);

  const goToHistoryPage = (page: number) => {
    const totalPages = historyResult?.totalPages || 1;
    const p = Math.max(1, Math.min(page, totalPages));
    setHistoryPage(p);
  };

  const exportHistoryToCSV = async () => {
    const params = new URLSearchParams({
      vesselId: vesselId || '',
      sortOrder: historySortOrder,
    });
    if (historySearch) params.set('search', historySearch);
    if (historyDateRange) {
      params.set('dateFrom', formatLocalDate(historyDateRange.from));
      params.set('dateTo', formatLocalDate(historyDateRange.to));
    }
    if (selectedHistoryComponent) params.set('componentId', selectedHistoryComponent.cuuid);
    try {
      await downloadAuthedFile(`/technical/api/running-hours/history/export?${params.toString()}`);
    } catch (error) {
      toast({
        title: "Export failed",
        description: "Failed to export running hours history. Please try again.",
        variant: "destructive",
      });
    }
  };

  const clearHistoryFilters = () => {
    setHistorySearch("");
    setHistoryPeriodFilter(null);
    setHistoryPage(1);
  };

  const handleSelectHistoryComponent = (item: RunningHoursData) => {
    setSelectedHistoryComponent(item);
    setHistoryPage(1);
    setHistorySearch("");
    setHistoryPeriodFilter(null);
    setHistorySortOrder("desc");
  };

  const handleBackToComponentList = () => {
    setSelectedHistoryComponent(null);
    setHistoryPage(1);
    setHistorySearch("");
    setHistoryPeriodFilter(null);
  };

  const formatHistoryDate = (dateStr: string | null) => {
    if (!dateStr) return '-';
    try {
      const date = new Date(dateStr);
      if (isNaN(date.getTime())) return '-';
      return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' +
        date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
    } catch { return '-'; }
  };

  const getSourceBadgeStyle = (source: string) => {
    switch (source?.toLowerCase()) {
      case 'manual': return 'bg-blue-100 text-blue-800';
      case 'cascade': return 'bg-purple-100 text-purple-800';
      case 'bulk_import': return 'bg-orange-100 text-orange-800';
      case 'work_order': return 'bg-green-100 text-green-800';
      default: return 'bg-gray-100 text-gray-800';
    }
  };

  // Cascade update mutation
  const cascadeUpdateMutation = useMutation({
    mutationFn: async (data: any) => {
      if (singleBusy.current) throw new Error('An update is already running.');
      const operation = operationForPayload(data, singleOperation.current);
      singleBusy.current = true;
      singleOperation.current = { ...operation, status: 'Saving' };
      setSingleOutcome(singleOperation.current);
      try {
        const response = await apiRequest('POST', '/technical/api/running-hours/cascade', { ...operation.payload, requestId: operation.requestId });
        singleOperation.current = { ...operation, status: 'Saved' };
        setSingleOutcome(singleOperation.current);
        return response;
      } catch (error) {
        singleOperation.current = { ...operation, ...submissionFailure(error) };
        setSingleOutcome(singleOperation.current);
        throw error;
      } finally {
        singleBusy.current = false;
      }
    },
    onSuccess: () => {
      // Invalidate all related queries with refetchType 'all' to force refetch even inactive queries
      queryClient.invalidateQueries({ queryKey: ['/technical/api/running-hours/parents'], refetchType: 'all' });
      queryClient.invalidateQueries({ queryKey: ['/technical/api/rh-config'], refetchType: 'all' });
      queryClient.invalidateQueries({ queryKey: ['/technical/api/components'], refetchType: 'all' });
      queryClient.invalidateQueries({ queryKey: ['/technical/api/rh-config/master-components'], refetchType: 'all' });
      toast({ title: "Success", description: "Running hours updated successfully" });
      setIsUpdateDialogOpen(false);
      handleCancelUpdate();
    },
    onError: (error: any) => {
      toast({
        ...getRunningHoursErrorFeedback(error, "Failed to update running hours"),
        variant: "destructive"
      });
    }
  });

  const refreshRhData = () => Promise.all([
    '/technical/api/running-hours/parents', '/technical/api/rh-config',
    '/technical/api/components', '/technical/api/rh-config/master-components',
  ].map(prefix => queryClient.invalidateQueries({
    predicate: query => typeof query.queryKey[0] === 'string' &&
      (query.queryKey[0] === prefix || query.queryKey[0].startsWith(`${prefix}?`) || query.queryKey[0].startsWith(`${prefix}/`)),
    refetchType: 'all',
  })));

  const discardBulkRow = (id: string) => {
    if (bulkBusy.current) return;
    delete bulkOperations.current[id];
    setBulkOutcomes({ ...bulkOperations.current });
    setBulkUpdateData(prev => { const next = { ...prev }; delete next[id]; return next; });
    setBulkUpdateErrors(prev => { const next = { ...prev }; delete next[id]; return next; });
    void refreshRhData();
  };

  // One independent component transaction at a time; every outcome is retained.
  const bulkUpdateRunningHours = useMutation({
    mutationFn: async (updates: any[]) => {
      if (bulkBusy.current) return;
      bulkBusy.current = true;
      try {
      const entries: Array<[string, RhSubmission]> = updates.map(update => {
        const payload = {
          parentComponentId: update.componentId,
          mode: update.mode,
          value: update.value,
          dateUpdated: update.dateUpdated,
          comments: update.comments || '',
          userId: currentUser?.fullName || currentUser?.username || 'system',
          userUuid: currentUser?.userUuid || undefined,
          rhValidationEnabled: update.rhValidationEnabled,
          meterReplaced: update.meterReplaced,
          oldMeterFinal: update.oldMeterFinal,
          newMeterStart: update.newMeterStart
        };
        const operation = operationForPayload(payload, bulkOperations.current[update.componentId]);
        bulkOperations.current[update.componentId] = operation;
        return [update.componentId, operation];
      });
      await runRhSubmissionQueue(entries, payload => apiRequest('POST', '/technical/api/running-hours/cascade', payload),
        (id, operation, index, total) => {
          bulkOperations.current[id] = operation;
          setBulkOutcomes({ ...bulkOperations.current });
          setBulkProgress({ index, total });
          if (operation.status === 'Saved') {
            setBulkUpdateData(prev => { const next = { ...prev }; delete next[id]; return next; });
            setBulkUpdateErrors(prev => { const next = { ...prev }; delete next[id]; return next; });
          }
        });
      } finally {
        bulkBusy.current = false;
      }
    },
    onSuccess: async () => {
      await refreshRhData();
      const outcomes = Object.values(bulkOperations.current);
      const saved = outcomes.filter(row => row.status === 'Saved').length;
      const failed = outcomes.filter(row => row.status === 'Failed').length;
      const unknown = outcomes.filter(row => row.status === 'Unknown').length;
      toast({
        title: failed || unknown ? "Bulk update needs attention" : "Bulk update completed",
        description: `${saved} saved, ${failed} failed, ${unknown} unknown. Unknown rows can only be retried or discarded.`,
      });
    },
    onError: (error: any) => {
      toast({
        ...getRunningHoursErrorFeedback(error, "Failed to perform bulk update"),
        variant: "destructive",
      });
    },
  });

  // Mutation for updating individual child component RH
  const updateChildRHMutation = useMutation({
    mutationFn: async (data: { componentId: string; newRHValue: number; comments?: string; rhValidationEnabled: boolean }) => {
      return await apiRequest('PUT', `/technical/api/running-hours/child/${data.componentId}`, {
        newRHValue: data.newRHValue,
        comments: data.comments || '',
        userId: currentUser?.fullName || currentUser?.username || 'system',
        userUuid: currentUser?.userUuid || undefined,
        rhValidationEnabled: data.rhValidationEnabled,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/technical/api/running-hours/children'], refetchType: 'all' });
      queryClient.invalidateQueries({ queryKey: ['/technical/api/components'], refetchType: 'all' });
      toast({ title: "Success", description: "Child running hours updated successfully" });
      setEditingChildId(null);
      setEditingChildRH("");
      setEditingChildComments("");
    },
    onError: (error: any) => {
      toast({
        ...getRunningHoursErrorFeedback(error, "Failed to update child running hours"),
        variant: "destructive"
      });
    }
  });

  // Start editing a child component
  const startEditingChild = (child: ChildRHData) => {
    setEditingChildId(child.id);
    setEditingChildRH(child.currentCumulativeRH || "0");
    setEditingChildComments("");
  };

  // Cancel editing
  const cancelEditingChild = () => {
    setEditingChildId(null);
    setEditingChildRH("");
    setEditingChildComments("");
  };

  // Save child RH edit
  const saveChildRHEdit = () => {
    if (!editingChildId) return;
    
    const newValue = parseFloat(editingChildRH.replace(/,/g, ''));
    if (isNaN(newValue) || newValue < 0) {
      toast({
        title: "Error",
        description: "Please enter a valid positive number for running hours",
        variant: "destructive"
      });
      return;
    }
    
    // Note: RH = 0 validation popup does NOT apply to inherited components
    // Inherited components can be edited freely including setting to 0
    // The zero RH renewal confirmation is only for MASTER components
    
    updateChildRHMutation.mutate({
      componentId: editingChildId,
      newRHValue: newValue,
      comments: editingChildComments,
      // Children share the selected master's vessel policy.
      rhValidationEnabled: isRhValidationEnabledForVessel(selectedParentForChildRH?.vesselId),
    });
  };

  const clearFilters = () => {
    setSearchTerm("");
    setPeriodFilter(null);
  };

  // Export to CSV function
  const exportToCSV = () => {
    // Prepare CSV headers
    const headers = [
      "Vessel",
      "Component",
      "Component Code",
      "Component Category",
      "Running Hours (cumulative)",
      "Last Updated (local)",
      `Utilization Rate % (${periodLabel})`,
      `Period Running Hours (${periodLabel})`,
      "Last Updated By",
      "Notes"
    ];

    const rows = filteredRunningHoursData.map(item => [
      vesselId,
      item.component,
      item.componentCode || "",
      item.componentCategory,
      item.runningHours.replace(" hrs", ""),
      item.lastUpdated,
      `${(item.utilizationRate ?? 0).toFixed(1)}%`,
      `${(item.periodRunningHours ?? 0)}`,
      item.lastUpdatedBy || "",
      ""
    ]);

    // Convert to CSV format
    const csvContent = [
      headers.join(","),
      ...rows.map(row => row.map(cell => `"${cell}"`).join(","))
    ].join("\n");

    // Create blob and download
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    const now = new Date();
    const filename = `running-hours_${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}.csv`;
    
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    
    toast({
      title: "Export Complete",
      description: `Exported ${filteredRunningHoursData.length} records to ${filename}`,
    });
  };

  const openUpdateDialog = (component: RunningHoursData) => {
    if (singleBusy.current) return;
    singleOperation.current = undefined;
    setSingleOutcome(undefined);
    setSelectedComponent(component);
    
    // Check if component has had meter replacement
    const hasMeterReplacement = component.meterReplacedLastRh && parseFloat(component.meterReplacedLastRh) > 0;
    
    // For components with meter replacement, show the current meter reading (not the total)
    // Old value = current meter reading on the NEW meter
    const oldValueToShow = hasMeterReplacement 
      ? (component.currentMeterRH || '0')
      : component.runningHours.replace(" hrs", "").replace(/,/g, "");
    
    setUpdateForm({
      oldValue: oldValueToShow,
      newValue: "",
      dateUpdated: "",
      comments: "",
      oldMeterFinal: "",
      newMeterStart: "0"
    });
    setUpdateMode("setTotal");
    setMeterReplaced(false);
    setIsUpdateDialogOpen(true);
  };

  const handleUpdateFormChange = (field: string, value: string) => {
    if (singleBusy.current || singleOperation.current?.status === 'Unknown') return;
    setUpdateForm(prev => ({
      ...prev,
      [field]: value
    }));
  };

  const handleSaveUpdate = () => {
    if (singleBusy.current) return;
    if (singleOperation.current?.status === 'Unknown') {
      cascadeUpdateMutation.mutate(singleOperation.current.payload);
      return;
    }
    if (!selectedComponent) return;
    
    if (individualValidationError) return;
    
    // Validate date is provided
    if (!updateForm.dateUpdated || updateForm.dateUpdated.trim() === "") {
      toast({
        title: "Error",
        description: "Date is required. Please select a date.",
        variant: "destructive",
      });
      return;
    }
    
    // Validate date not in future
    const selectedDate = new Date(updateForm.dateUpdated);
    const today = new Date();
    today.setHours(23, 59, 59, 999);
    
    if (selectedDate > today) {
      toast({
        title: "Error",
        description: "Date cannot be in the future",
        variant: "destructive",
      });
      return;
    }
    
    // Validate meter replacement confirmation when meter replaced checkbox is checked
    if (meterReplaced && !meterReplacedConfirmation) {
      toast({
        title: "Error",
        description: "Meter replacement confirmation is required. Please complete the confirmation dialog.",
        variant: "destructive",
      });
      setIsMeterReplacedDialogOpen(true);
      return;
    }
    
    // Validate mandatory fields for meter replacement (per requirements)
    if (meterReplaced) {
      if (!updateForm.oldMeterFinal || updateForm.oldMeterFinal.trim() === "") {
        toast({
          title: "Error",
          description: "Old Meter Final reading is required for meter replacement.",
          variant: "destructive",
        });
        return;
      }
      // Date is already validated above, but it's also mandatory for meter replacement
    }
    
    // Format date in vessel local time. Locale-independent formatter: en-GB
    // toLocaleDateString abbreviates September as "Sept" (4 letters), which
    // crashes the server-side TO_TIMESTAMP parse of date_updated_local.
    const dateLocal = formatLocalDateTimeDDMMMYYYY(selectedDate);
    
    const effectiveNewValue = meterReplaced && (!updateForm.newValue || updateForm.newValue.trim() === "")
      ? updateForm.newMeterStart || "0"
      : updateForm.newValue;
    const newValue = parseFloat(effectiveNewValue);
    const previousRH = parseFloat(updateForm.oldValue.replace(/,/g, ''));
    
    if (isNaN(newValue)) {
      toast({
        title: "Error",
        description: "Please enter a valid number for the new value.",
        variant: "destructive",
      });
      return;
    }
    
    // Check if user is trying to set RH to 0 - require confirmation (skip if meter replaced, already confirmed)
    if (updateMode === 'setTotal' && newValue === 0 && !meterReplaced && selectedComponentRhValidationEnabled) {
      setPendingZeroRHUpdate({
        componentId: selectedComponent.id,
        componentName: selectedComponent.component,
        componentCode: selectedComponent.componentCode || '',
        previousRH: previousRH,
        dateUpdated: updateForm.dateUpdated,
        dateLocal: dateLocal,
        comments: updateForm.comments,
        rhValidationEnabled: selectedComponentRhValidationEnabled,
      });
      setIsZeroRHDialogOpen(true);
      return;
    }
    
    cascadeUpdateMutation.mutate({
      parentComponentId: selectedComponent.id,
      mode: updateMode,
      value: newValue,
      dateUpdated: dateLocal,
      comments: updateForm.comments,
      userId: currentUser?.fullName || currentUser?.username || 'system',
      userUuid: currentUser?.userUuid || undefined,
      rhValidationEnabled: selectedComponentRhValidationEnabled,
      meterReplaced,
      oldMeterFinal: meterReplaced ? updateForm.oldMeterFinal : undefined,
      newMeterStart: meterReplaced ? updateForm.newMeterStart : undefined,
      isRenewalReset: meterReplaced ? true : undefined,
      renewalActionType: meterReplaced && meterReplacedConfirmation ? meterReplacedConfirmation.renewalActionType : undefined,
      renewalReason: meterReplaced && meterReplacedConfirmation ? meterReplacedConfirmation.renewalReason : undefined,
      renewalReference: meterReplaced && meterReplacedConfirmation ? meterReplacedConfirmation.renewalReference : undefined,
      renewalEvidenceUrls: meterReplaced && meterReplacedConfirmation ? meterReplacedConfirmation.renewalEvidenceUrls : undefined,
    });
  };
  
  // Handle confirmation from Zero RH Dialog
  const handleZeroRHConfirm = (renewalData: {
    renewalActionType: typeof RENEWAL_ACTION_TYPES[number];
    renewalReason: string;
    renewalReference?: string;
    renewalEvidenceUrls?: string[];
  }) => {
    if (!pendingZeroRHUpdate) return;
    
    cascadeUpdateMutation.mutate({
      parentComponentId: pendingZeroRHUpdate.componentId,
      mode: 'setTotal',
      value: 0,
      dateUpdated: pendingZeroRHUpdate.dateLocal,
      comments: pendingZeroRHUpdate.comments,
      userId: currentUser?.fullName || currentUser?.username || 'system',
      userUuid: currentUser?.userUuid || undefined,
      rhValidationEnabled: pendingZeroRHUpdate.rhValidationEnabled,
      meterReplaced: true,
      isRenewalReset: true,
      renewalActionType: renewalData.renewalActionType,
      renewalReason: renewalData.renewalReason,
      renewalReference: renewalData.renewalReference,
      renewalEvidenceUrls: renewalData.renewalEvidenceUrls,
    });
    
    setPendingZeroRHUpdate(null);
  };
  
  // Handle cancel from Zero RH Dialog - restore input
  const handleZeroRHCancel = () => {
    setIsZeroRHDialogOpen(false);
    setPendingZeroRHUpdate(null);
    // Keep the dialog open so user can change the value
  };

  const handleCancelUpdate = () => {
    if (singleBusy.current) return;
    if (singleOperation.current?.status === 'Unknown') void refreshRhData();
    singleOperation.current = undefined;
    setSingleOutcome(undefined);
    setIsUpdateDialogOpen(false);
    setSelectedComponent(null);
    setUpdateForm({
      oldValue: "",
      newValue: "",
      dateUpdated: "",
      comments: "",
      oldMeterFinal: "",
      newMeterStart: "0"
    });
    setUpdateMode("setTotal");
    setMeterReplaced(false);
    setMeterReplacedConfirmation(null);
  };
  
  // Handler for meter replaced checkbox - opens confirmation dialog immediately
  const handleMeterReplacedChange = (checked: boolean) => {
    if (checked) {
      setIsMeterReplacedDialogOpen(true);
    } else {
      setMeterReplaced(false);
      setMeterReplacedConfirmation(null);
    }
  };
  
  // Handler for meter replacement confirmation dialog confirm
  const handleMeterReplacedConfirm = (data: {
    renewalActionType: typeof RENEWAL_ACTION_TYPES[number];
    renewalReason: string;
    renewalReference?: string;
    renewalEvidenceUrls?: string[];
  }) => {
    setMeterReplacedConfirmation(data);
    setMeterReplaced(true);
    setIsMeterReplacedDialogOpen(false);
  };
  
  // Handler for meter replacement confirmation dialog cancel
  const handleMeterReplacedCancel = () => {
    setIsMeterReplacedDialogOpen(false);
    setMeterReplaced(false);
    setMeterReplacedConfirmation(null);
  };

  const openBulkUpdate = () => {
    bulkOperations.current = {};
    setBulkOutcomes({});
    setBulkProgress({ index: 0, total: 0 });
    setBulkUpdateData({});
    setBulkUpdateErrors({});
    setBulkUpdateMode("setTotal");
    setBulkUpdateGlobal({
      dateUpdated: new Date().toISOString().split('T')[0],
      comments: ""
    });
    setIsBulkUpdateOpen(true);
  };

  const isBulkUpdateDirty = (() => {
    const todayStr = new Date().toISOString().split('T')[0];
    if (bulkUpdateGlobal.comments.trim() !== "") return true;
    if (bulkUpdateGlobal.dateUpdated !== todayStr) return true;
    for (const key of Object.keys(bulkUpdateData)) {
      const row = bulkUpdateData[key];
      if (row.value && row.value.trim() !== "") return true;
      if (row.meterReplaced) return true;
    }
    return false;
  })();

  const handleBulkUpdateClose = () => {
    if (bulkBusy.current) return;
    if (isBulkUpdateDirty) {
      setShowDiscardConfirm(true);
    } else {
      setIsBulkUpdateOpen(false);
    }
  };

  const handleDiscardChanges = () => {
    if (bulkBusy.current) return;
    bulkOperations.current = {};
    setBulkOutcomes({});
    void refreshRhData();
    setShowDiscardConfirm(false);
    setIsBulkUpdateOpen(false);
    setBulkUpdateData({});
    setBulkUpdateErrors({});
    setBulkUpdateMode("setTotal");
    setBulkUpdateGlobal({
      dateUpdated: new Date().toISOString().split('T')[0],
      comments: ""
    });
  };

  const handleKeepEditing = () => {
    setShowDiscardConfirm(false);
  };

  const handleBulkUpdateChange = (componentId: string, field: string, value: any) => {
    if (bulkBusy.current || bulkOperations.current[componentId]?.status === 'Unknown') return;
    delete bulkOperations.current[componentId];
    setBulkOutcomes({ ...bulkOperations.current });
    if (field === 'meterReplaced' && value === true) {
      const component = runningHoursData.find(c => c.id === componentId);
      const hasPriorReplacement = component?.meterReplacedLastRh && parseFloat(component.meterReplacedLastRh) > 0;
      const currentRH = component 
        ? (hasPriorReplacement 
            ? (component.currentMeterRH || '0')
            : component.runningHours.replace(" hrs", "").replace(/,/g, ""))
        : "";
      setBulkUpdateData(prev => ({
        ...prev,
        [componentId]: {
          ...prev[componentId],
          meterReplaced: true,
          oldMeterFinal: currentRH,
          newMeterStart: prev[componentId]?.newMeterStart || "0"
        }
      }));
    } else if (field === 'meterReplaced' && value === false) {
      setBulkUpdateData(prev => ({
        ...prev,
        [componentId]: {
          ...prev[componentId],
          meterReplaced: false,
          oldMeterFinal: "",
          newMeterStart: "0"
        }
      }));
    } else {
      setBulkUpdateData(prev => ({
        ...prev,
        [componentId]: {
          ...prev[componentId],
          [field]: value
        }
      }));
    }
    if (bulkUpdateErrors[componentId] && field === 'value') {
      setBulkUpdateErrors(prev => {
        const newErrors = { ...prev };
        delete newErrors[componentId];
        return newErrors;
      });
    }
  };

  const getIndividualValidationError = (): string | null => {
    if (!updateForm.newValue || updateForm.newValue.trim() === "") return null;
    const newVal = parseFloat(updateForm.newValue);
    if (isNaN(newVal)) return null;
    if (updateMode === "setTotal") {
      if (newVal < 0) {
        return "New value cannot be negative.";
      }
      if (!meterReplaced) {
        const currentRH = parseFloat(updateForm.oldValue.replace(/,/g, ''));
        if (selectedComponentRhValidationEnabled && !isNaN(currentRH) && newVal < currentRH) {
          return `New value cannot be less than current running hours (${currentRH.toLocaleString()} hrs). Use 'Meter Replaced' if the meter was reset.`;
        }
      }
    } else if (updateMode === "addDelta") {
      if (selectedComponentRhValidationEnabled && newVal <= 0) {
        return "Delta value must be a positive number. Running hours can only increase.";
      }
    }
    return null;
  };

  const getBulkRowValidationError = (componentId: string): string | null => {
    if (bulkOperations.current[componentId]?.status === 'Unknown') return null;
    const updateData = bulkUpdateData[componentId];
    if (!updateData || !updateData.value || updateData.value.trim() === "") return null;
    const inputValue = parseFloat(updateData.value.replace(/,/g, ''));
    if (isNaN(inputValue)) return null;
    if (bulkUpdateMode === "setTotal") {
      if (inputValue < 0) {
        return "New value cannot be negative.";
      }
      if (!updateData.meterReplaced) {
        const component = runningHoursData.find(c => c.id === componentId);
        if (component) {
          const currentRH = parseFloat(component.runningHours.replace(" hrs", "").replace(/,/g, ""));
          if (isRhValidationEnabledForVessel(component.vesselId) && !isNaN(currentRH) && inputValue < currentRH) {
            return `New value cannot be less than current running hours (${currentRH.toLocaleString()} hrs). Use 'Meter Replaced' if the meter was reset.`;
          }
        }
      }
    } else if (bulkUpdateMode === "addDelta") {
      const component = runningHoursData.find(c => c.id === componentId);
      if (isRhValidationEnabledForVessel(component?.vesselId) && inputValue <= 0) {
        return "Delta value must be a positive number. Running hours can only increase.";
      }
    }
    return null;
  };

  const individualValidationError = getIndividualValidationError();

  const hasBulkValidationErrors = runningHoursData.some(item => getBulkRowValidationError(item.id) !== null);

  const handleBulkSave = () => {
    if (bulkBusy.current) return;
    if (hasBulkValidationErrors) return;
    
    const errors: {[key: string]: string} = {};
    const updates = [];
    
    // Validate global date
    if (!bulkUpdateGlobal.dateUpdated) {
      toast({
        title: "Date Required",
        description: "Please select the date when running hours were updated",
        variant: "destructive"
      });
      return;
    }
    
    // Parse user-selected date and format it
    const selectedDate = new Date(bulkUpdateGlobal.dateUpdated);
    selectedDate.setHours(23, 59, 59, 999);
    
    // Locale-independent formatter (see individual-update handler note re "Sept").
    const dateLocal = formatLocalDateTimeDDMMMYYYY(selectedDate);
    
    // Process each component with updates
    for (const component of runningHoursData) {
      const updateData = bulkUpdateData[component.id];
      const previous = bulkOperations.current[component.id];
      if (previous?.status === 'Unknown') {
        updates.push({ ...previous.payload, componentId: component.id });
        continue;
      }
      if (!updateData || !updateData.value || updateData.value.trim() === "") continue;
      
      // Validate numeric input
      const inputValue = parseFloat(updateData.value.replace(/,/g, ''));
      if (isNaN(inputValue)) {
        errors[component.id] = "Please enter a valid number";
        continue;
      }
      
      // Block zero values in bulk update - must use individual update with renewal confirmation
      const componentRhValidationEnabled = isRhValidationEnabledForVessel(component.vesselId);
      if (bulkUpdateMode === 'setTotal' && inputValue === 0 && componentRhValidationEnabled) {
        errors[component.id] = "Cannot set RH to 0 in bulk update. Use individual update for renewal/replacement.";
        continue;
      }
      
      if (bulkUpdateMode === 'setTotal' && !updateData.meterReplaced && componentRhValidationEnabled) {
        const currentRH = parseFloat(component.runningHours.replace(" hrs", "").replace(/,/g, ""));
        if (!isNaN(currentRH) && inputValue < currentRH) {
          errors[component.id] = `New value cannot be less than current running hours (${currentRH.toLocaleString()} hrs).`;
          continue;
        }
      }
      
      if (bulkUpdateMode === 'addDelta' && inputValue <= 0 && componentRhValidationEnabled) {
        errors[component.id] = "Delta value must be a positive number.";
        continue;
      }
      
      updates.push({
        componentId: component.id,
        mode: bulkUpdateMode,
        value: inputValue,
        dateUpdated: dateLocal,
        comments: bulkUpdateGlobal.comments,
        rhValidationEnabled: componentRhValidationEnabled,
        meterReplaced: updateData.meterReplaced || false,
        oldMeterFinal: updateData.meterReplaced ? updateData.oldMeterFinal : undefined,
        newMeterStart: updateData.meterReplaced ? updateData.newMeterStart : undefined
      });
    }
    
    if (Object.keys(errors).length > 0) {
      setBulkUpdateErrors(errors);
      return;
    }
    
    if (updates.length === 0) {
      toast({
        title: "No changes",
        description: "No values were entered for update",
      });
      return;
    }
    
    bulkUpdateRunningHours.mutate(updates);
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Header - Fixed */}
      <div className="flex-shrink-0 space-y-4 pb-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h1 className="text-2xl font-bold text-gray-900 shrink-0" data-testid="D1"><Marker id="D1" />Running Hours</h1>
          <div className="bg-gray-100 rounded-md p-1 flex items-center gap-1" data-testid="rh-tab-switcher">
            <button
              onClick={() => setActiveTab("main")}
              className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${activeTab === 'main' ? 'bg-[#52baf3] text-white' : 'text-gray-700 hover:bg-gray-200'}`}
              data-testid="tab-main"
            >
              Overview
            </button>
            <button
              onClick={() => setActiveTab("history")}
              className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors flex items-center gap-1.5 ${activeTab === 'history' ? 'bg-[#52baf3] text-white' : 'text-gray-700 hover:bg-gray-200'}`}
              data-testid="tab-history"
            >
              <History className="h-3.5 w-3.5" />
              History
            </button>
          </div>
          {activeTab === 'main' && (
            <div className="flex gap-2 items-center">
              <div
                className={`flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
                  isMyVessels
                    ? 'border-sky-200 bg-sky-50 text-sky-800'
                    : rhValidationEnabled
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-amber-300 bg-amber-50 text-amber-900'
                }`}
                title="Configured per vessel in PMS Settings"
                data-testid="rh-validation-status"
              >
                <span className="font-medium">RH Validation</span>
                <span className="font-semibold">{isMyVessels ? 'PER VESSEL' : rhValidationEnabled ? 'ON' : 'OFF'}</span>
              </div>
              <Button 
                variant="outline" 
                size="sm"
                className="h-8 gap-2 bg-white dark:bg-gray-800 text-[#0f172a] dark:text-white border-gray-300 dark:border-gray-600"
                onClick={exportToCSV}
                data-testid="D3"
              >
                <Marker id="D3" /><Download className="h-4 w-4" />
                Export
              </Button>
              {canEditRH && (
              <Button 
                className="bg-[#5dc86f] hover:bg-[#4db85f] text-white"
                size="sm"
                onClick={openBulkUpdate}
                data-testid="D5"
              >
                <Marker id="D5" /><Plus className="h-4 w-4 mr-1" />
                Bulk Update RH
              </Button>
              )}
            </div>
          )}
        </div>

        {/* Filters - Single Row - Main Tab */}
        {activeTab === 'main' && (
          <div className="flex items-center gap-3 flex-wrap">
            {isOfficeUser && (
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-gray-600">Vessel:</span>
                <Select value={(vesselId === 'all' || vesselId === 'my') ? '' : vesselId} onValueChange={setVesselId}>
                  <SelectTrigger className="w-[200px] h-8 rounded-md bg-white border-gray-300 text-sm text-gray-700 shadow-sm" data-testid="vessel-selector-rh">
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

            <div className="relative w-72" data-testid="D2">
              <Marker id="D2" />
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 h-4 w-4" />
              <Input
                placeholder="Search Component"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-10 h-8 rounded-md bg-white border-gray-300 text-sm text-gray-700 placeholder:text-gray-500 shadow-sm"
              />
            </div>

            <div className="flex items-center gap-2" data-testid="utilization-period-selector">
              <Clock className="h-4 w-4 text-gray-500" />
              <span className="text-sm text-gray-600 whitespace-nowrap">Utilization Period:</span>
              <PeriodFilter value={periodFilter} onChange={setPeriodFilter} className="w-[200px] h-8 rounded-md bg-white border-gray-300 text-sm text-gray-700 shadow-sm" />
            </div>

            <Button variant="outline" onClick={clearFilters} className="h-8 rounded-md bg-white border-gray-300 text-sm font-normal text-gray-700 shadow-sm hover:bg-gray-50 hover:text-gray-900" data-testid="D4">
              <Marker id="D4" />Clear
            </Button>
          </div>
        )}

        {/* Search Row - History Tab (component list) */}
        {activeTab === 'history' && !selectedHistoryComponent && (
          <div className="flex items-center gap-3 flex-wrap">
            <div className="relative flex-1 max-w-sm" data-testid="history-component-search-wrapper">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 h-4 w-4" />
              <Input
                placeholder="Search Component"
                value={historyComponentSearch}
                onChange={(e) => setHistoryComponentSearch(e.target.value)}
                className="pl-10 h-8 rounded-md bg-white border-gray-300 text-sm text-gray-700 placeholder:text-gray-500 shadow-sm"
                data-testid="input-history-component-search"
              />
            </div>
          </div>
        )}

        {/* Search and Filter Row - History Tab (individual component history) */}
        {activeTab === 'history' && selectedHistoryComponent && (
          <div className="flex items-center gap-3 flex-wrap">
            <Button variant="outline" size="sm" onClick={handleBackToComponentList} className="h-9 flex items-center gap-1.5" data-testid="button-back-to-components">
              <ChevronLeft className="h-4 w-4" />
              Back
            </Button>

            <div className="flex items-center gap-2 text-sm font-medium text-gray-900">
              <span>{selectedHistoryComponent.component}</span>
              <span className="text-gray-400">({selectedHistoryComponent.componentCode})</span>
            </div>

            <div className="flex-1" />

            <div className="relative max-w-xs" data-testid="history-search-wrapper">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 h-4 w-4" />
              <Input
                placeholder="Search history..."
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                className="pl-10 h-8 rounded-md bg-white border-gray-300 text-sm text-gray-700 placeholder:text-gray-500 shadow-sm"
                data-testid="input-history-search"
              />
            </div>

            <PeriodFilter
              value={historyPeriodFilter}
              onChange={setHistoryPeriodFilter}
              className="min-w-[180px] h-8 rounded-md bg-white border-gray-300 text-sm text-gray-700 shadow-sm"
            />

            <Button variant="outline" size="sm" className="text-xs text-[#8798ad] border-[#e1e8ed] h-9" onClick={exportHistoryToCSV} data-testid="button-export-history">
              <Download className="h-3.5 w-3.5 mr-1" />
              Export CSV
            </Button>

            <Button variant="outline" size="sm" onClick={clearHistoryFilters} className="h-8 rounded-md bg-white border-gray-300 text-sm font-normal text-gray-700 shadow-sm hover:bg-gray-50 hover:text-gray-900" data-testid="button-clear-history-filters">
              Clear
            </Button>
          </div>
        )}
      </div>
      {/* History Tab - Component List (Step 1) */}
      {activeTab === 'history' && !selectedHistoryComponent && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0">
            <WOAgGridTable
              columnDefs={historyComponentColumnDefs}
              rowData={paginatedHistoryComponents}
              onRowClicked={(e) => handleSelectHistoryComponent(e.data)}
              suppressRowClickSelection={false}
              noRowsMessage={
                isLoadingParents
                  ? 'Loading components...'
                  : historyComponentSearch
                  ? 'No components match your search.'
                  : 'No components available.'
              }
              testId="rh-history-components-grid"
            />
          </div>
          <div className="p-4 bg-gray-50 border-t border-gray-200 flex items-center justify-between flex-shrink-0" data-testid="history-components-pagination-footer">
            <div className="flex items-center gap-2 text-sm text-gray-600">
              <span>Show</span>
              <Select value={String(historyCompItemsPerPage)} onValueChange={(val) => { setHistoryCompItemsPerPage(Number(val)); setHistoryCompPage(1); }}>
                <SelectTrigger className="w-20 h-8" data-testid="select-history-comp-items-per-page">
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

            <div className="flex items-center gap-2 text-sm text-gray-600" data-testid="history-components-pagination-info">
              <span>
                Showing {historyCompTotalItems === 0 ? 0 : (safeHistoryCompPage - 1) * historyCompItemsPerPage + 1} - {Math.min(safeHistoryCompPage * historyCompItemsPerPage, historyCompTotalItems)} of {historyCompTotalItems} components
              </span>
            </div>

            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                onClick={() => goToHistoryCompPage(1)}
                disabled={safeHistoryCompPage <= 1}
                className="h-8 w-8 p-0"
                data-testid="history-comp-button-first-page"
              >
                <ChevronsLeft className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => goToHistoryCompPage(safeHistoryCompPage - 1)}
                disabled={safeHistoryCompPage <= 1}
                className="h-8 w-8 p-0"
                data-testid="history-comp-button-prev-page"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>

              <div className="flex items-center gap-1 px-2">
                <span className="text-sm text-gray-600">Page</span>
                <Input
                  type="number"
                  min={1}
                  max={historyCompTotalPages || 1}
                  value={safeHistoryCompPage}
                  onChange={(e) => {
                    const value = parseInt(e.target.value);
                    if (!isNaN(value)) goToHistoryCompPage(value);
                  }}
                  className="w-14 h-8 text-center"
                  data-testid="history-comp-input-page-number"
                />
                <span className="text-sm text-gray-600">of {historyCompTotalPages || 1}</span>
              </div>

              <Button
                variant="outline"
                size="sm"
                onClick={() => goToHistoryCompPage(safeHistoryCompPage + 1)}
                disabled={safeHistoryCompPage >= historyCompTotalPages}
                className="h-8 w-8 p-0"
                data-testid="history-comp-button-next-page"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => goToHistoryCompPage(historyCompTotalPages)}
                disabled={safeHistoryCompPage >= historyCompTotalPages}
                className="h-8 w-8 p-0"
                data-testid="history-comp-button-last-page"
              >
                <ChevronsRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      )}
      {/* History Tab - Individual Component History (Step 2) */}
      {activeTab === 'history' && selectedHistoryComponent && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0">
            <WOAgGridTable
              columnDefs={historyEntriesColumnDefs}
              rowData={historyResult?.data || []}
              onSortChanged={(field, dir) => {
                if (field === 'updatedAt') {
                  setHistorySortOrder(dir);
                }
              }}
              noRowsMessage={
                isLoadingHistory
                  ? 'Loading history...'
                  : 'No history records found for this component.'
              }
              testId="rh-history-entries-grid"
            />
          </div>

          {(() => {
            const historyTotal = historyResult?.total ?? 0;
            const historyCurrentPage = historyResult?.page ?? historyPage;
            const historyPageSize = historyResult?.pageSize ?? historyItemsPerPage;
            const historyTotalPages = historyResult?.totalPages ?? Math.ceil(historyTotal / historyPageSize);
            return (
              <div className="p-4 bg-gray-50 border-t border-gray-200 flex items-center justify-between flex-shrink-0" data-testid="history-pagination-footer">
                <div className="flex items-center gap-2 text-sm text-gray-600">
                  <span>Show</span>
                  <Select value={String(historyItemsPerPage)} onValueChange={(val) => { setHistoryItemsPerPage(Number(val)); setHistoryPage(1); }}>
                    <SelectTrigger className="w-20 h-8" data-testid="select-history-items-per-page">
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
                <div className="flex items-center gap-2 text-sm text-gray-600" data-testid="history-pagination-info">
                  <span>
                    Showing {historyTotal === 0 ? 0 : ((historyCurrentPage - 1) * historyPageSize) + 1} - {Math.min(historyCurrentPage * historyPageSize, historyTotal)} of {historyTotal} records
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Button variant="outline" size="sm" onClick={() => goToHistoryPage(1)} disabled={historyCurrentPage <= 1} className="h-8 w-8 p-0" data-testid="history-pagination-first">
                    <ChevronsLeft className="h-4 w-4" />
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => goToHistoryPage(historyCurrentPage - 1)} disabled={historyCurrentPage <= 1} className="h-8 w-8 p-0" data-testid="history-pagination-prev">
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <div className="flex items-center gap-1 px-2">
                    <span className="text-sm text-gray-600">Page</span>
                    <Input
                      type="number"
                      min={1}
                      max={historyTotalPages || 1}
                      value={historyPage}
                      onChange={(e) => { const v = parseInt(e.target.value); if (!isNaN(v)) goToHistoryPage(v); }}
                      className="w-14 h-8 text-center"
                      data-testid="input-history-page-number"
                    />
                    <span className="text-sm text-gray-600">of {historyTotalPages || 1}</span>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => goToHistoryPage(historyCurrentPage + 1)} disabled={historyCurrentPage >= historyTotalPages} className="h-8 w-8 p-0" data-testid="history-pagination-next">
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => goToHistoryPage(historyTotalPages)} disabled={historyCurrentPage >= historyTotalPages} className="h-8 w-8 p-0" data-testid="history-pagination-last">
                    <ChevronsRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            );
          })()}
        </div>
      )}
      {/* Main Table - Scrollable */}
      {activeTab === 'main' && (<>
      {/* Hidden marker anchors preserved for QA testing */}
      <div className="sr-only" aria-hidden="true">
        <span data-testid="D6"><Marker id="D6" />Component Name</span>
        <span data-testid="D7"><Marker id="D7" />Component Code</span>
        <span data-testid="D8"><Marker id="D8" />Component Category</span>
        <span data-testid="D9"><Marker id="D9" />Running Hours</span>
        <span data-testid="D10"><Marker id="D10" />Last Updated</span>
        <span data-testid="D11"><Marker id="D11" />Utilization Rate ({periodLabel})</span>
        <span data-testid="D22">Inherited RH</span>
        <span data-testid="D12"><Marker id="D12" />Update RH</span>
        <span data-testid="D24">Last Updated By</span>
      </div>
      <div className="flex-1 min-h-0 bg-white rounded-lg border border-gray-200 overflow-hidden">
        <WOAgGridTable
          columnDefs={overviewColumnDefs}
          rowData={paginatedRunningHoursData}
          noRowsMessage={
            isLoadingParents
              ? 'Loading running hours data...'
              : searchTerm
              ? 'No results found.'
              : 'No running hours data available'
          }
          testId="rh-overview-grid"
        />
      </div>

      {/* Pagination Footer - matches Work Orders */}
      <div className="p-4 bg-gray-50 border-t border-gray-200 flex items-center justify-between flex-shrink-0" data-testid="D21">
        <Marker id="D21" />
        <div className="flex items-center gap-2 text-sm text-gray-600">
          <span>Show</span>
          <Select value={String(overviewItemsPerPage)} onValueChange={(val) => { setOverviewItemsPerPage(Number(val)); setOverviewPage(1); }}>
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
            Showing {overviewTotalItems === 0 ? 0 : (safeOverviewPage - 1) * overviewItemsPerPage + 1} - {Math.min(safeOverviewPage * overviewItemsPerPage, overviewTotalItems)} of {overviewTotalItems} components
          </span>
        </div>

        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => goToOverviewPage(1)}
            disabled={safeOverviewPage <= 1}
            className="h-8 w-8 p-0"
            data-testid="button-first-page"
          >
            <ChevronsLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => goToOverviewPage(safeOverviewPage - 1)}
            disabled={safeOverviewPage <= 1}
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
              max={overviewTotalPages || 1}
              value={safeOverviewPage}
              onChange={(e) => {
                const value = parseInt(e.target.value);
                if (!isNaN(value)) goToOverviewPage(value);
              }}
              className="w-14 h-8 text-center"
              data-testid="input-page-number"
            />
            <span className="text-sm text-gray-600">of {overviewTotalPages || 1}</span>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => goToOverviewPage(safeOverviewPage + 1)}
            disabled={safeOverviewPage >= overviewTotalPages}
            className="h-8 w-8 p-0"
            data-testid="button-next-page"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => goToOverviewPage(overviewTotalPages)}
            disabled={safeOverviewPage >= overviewTotalPages}
            className="h-8 w-8 p-0"
            data-testid="button-last-page"
          >
            <ChevronsRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
      </>)}
      {/* Update Running Hours Dialog */}
      <Dialog open={isUpdateDialogOpen} onOpenChange={open => {
        if (!open && !singleBusy.current && singleOperation.current?.status !== 'Unknown') handleCancelUpdate();
      }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-[#52baf3] border-b border-[#52baf3] pb-2">
              Update Running Hours - {selectedComponent?.component}
            </DialogTitle>
          </DialogHeader>
          <fieldset disabled={cascadeUpdateMutation.isPending || singleOutcome?.status === 'Unknown'} className="space-y-4 py-4 min-w-0">
            {/* Meter Replacement History Info - shown if component has had meter replaced */}
            {selectedComponent?.meterReplacedLastRh && parseFloat(selectedComponent.meterReplacedLastRh) > 0 && (
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg">
                <p className="text-sm text-blue-800 font-medium mb-2">Meter Replacement History</p>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div>
                    <span className="text-gray-600">Previous Total (before replacement):</span>
                    <span className="ml-2 font-medium">{parseFloat(selectedComponent.meterReplacedLastRh).toLocaleString()} hrs</span>
                  </div>
                  <div>
                    <span className="text-gray-600">Current Meter Reading:</span>
                    <span className="ml-2 font-medium">{parseFloat(selectedComponent.currentMeterRH || '0').toLocaleString()} hrs</span>
                  </div>
                </div>
                <div className="mt-1 text-xs text-blue-600">
                  Total Running Hours = {parseFloat(selectedComponent.meterReplacedLastRh).toLocaleString()} + {parseFloat(selectedComponent.currentMeterRH || '0').toLocaleString()} = {(parseFloat(selectedComponent.meterReplacedLastRh) + parseFloat(selectedComponent.currentMeterRH || '0')).toLocaleString()} hrs
                </div>
              </div>
            )}

            {/* Mode Toggle */}
            <div>
              <Label className="text-sm text-gray-600">Mode</Label>
              <RadioGroup value={updateMode} onValueChange={(value: any) => setUpdateMode(value)} className="mt-2">
                <div className="flex items-center space-x-4">
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="setTotal" id="setTotal" />
                    <Label htmlFor="setTotal">Set Total</Label>
                  </div>
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="addDelta" id="addDelta" />
                    <Label htmlFor="addDelta">Add Delta</Label>
                  </div>
                </div>
              </RadioGroup>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-sm text-gray-600">
                  {selectedComponent?.meterReplacedLastRh && parseFloat(selectedComponent.meterReplacedLastRh) > 0 
                    ? "Current Meter Reading" 
                    : "Old Value"}
                </Label>
                <Input 
                  value={updateForm.oldValue}
                  readOnly
                  className="mt-1 bg-gray-100"
                  data-testid="input-old-value"
                />
              </div>
              <div>
                <Label className="text-sm text-gray-600">
                  {updateMode === "addDelta" ? "Delta Value" : "New Value"}
                </Label>
                <Input 
                  type="number"
                  value={updateForm.newValue}
                  onChange={(e) => handleUpdateFormChange('newValue', e.target.value)}
                  className={`mt-1 ${individualValidationError ? 'border-red-500' : ''}`}
                  placeholder={updateMode === "addDelta" ? "100" : "20000"}
                  data-testid="input-new-value"
                />
                {individualValidationError && (
                  <p className="text-red-500 text-xs mt-1" data-testid="text-validation-error">{individualValidationError}</p>
                )}
              </div>
            </div>
            
            <div>
              <div className="flex items-center justify-between">
                <Label className="text-sm text-gray-600">Date Updated</Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-6 text-xs px-2 text-blue-600 border-blue-300 hover:bg-blue-50"
                  data-testid="button-same-as-last-date"
                  onClick={() => {
                    const raw = selectedComponent?.lastUpdatedRaw;
                    if (raw) {
                      const parsed = new Date(raw);
                      if (!isNaN(parsed.getTime())) {
                        const yyyy = parsed.getFullYear();
                        const mm = String(parsed.getMonth() + 1).padStart(2, '0');
                        const dd = String(parsed.getDate()).padStart(2, '0');
                        handleUpdateFormChange('dateUpdated', `${yyyy}-${mm}-${dd}`);
                      } else {
                        toast({ title: "No previous date", description: "Could not parse the last update date for this component.", variant: "destructive" });
                      }
                    } else {
                      toast({ title: "No previous date", description: "No previous running hours update found for this component.", variant: "destructive" });
                    }
                  }}
                >
                  <Clock className="h-3 w-3 mr-1" />
                  Same as last Date
                </Button>
              </div>
              <Input 
                type="date"
                value={updateForm.dateUpdated}
                onChange={(e) => handleUpdateFormChange('dateUpdated', e.target.value)}
                className="mt-1"
                max={new Date().toISOString().split('T')[0]}
              />
            </div>

            {/* Meter Replaced Checkbox - Sail Admin only */}
            {(isSailAdmin || isExternal) && (
              <div className="flex items-center space-x-2">
                <Checkbox 
                  id="meterReplaced"
                  checked={meterReplaced}
                  onCheckedChange={(checked) => handleMeterReplacedChange(checked as boolean)}
                  data-testid="checkbox-meter-replaced"
                />
                <Label htmlFor="meterReplaced" className="text-sm">Meter replaced?</Label>
                {meterReplaced && meterReplacedConfirmation && (
                  <span className="text-xs text-green-600 ml-2">
                    ({meterReplacedConfirmation.renewalActionType})
                  </span>
                )}
              </div>
            )}

            {/* Meter Replacement Fields - Sail Admin only */}
            {(isSailAdmin || isExternal) && meterReplaced && (
              <div className="grid grid-cols-2 gap-4 p-3 bg-gray-50 rounded">
                <div>
                  <Label className="text-sm text-gray-600">Old Meter Final *</Label>
                  <Input 
                    type="number"
                    value={updateForm.oldMeterFinal}
                    onChange={(e) => handleUpdateFormChange('oldMeterFinal', e.target.value)}
                    className="mt-1"
                    placeholder="Final reading"
                    required
                  />
                </div>
                <div>
                  <Label className="text-sm text-gray-600">New Meter Start *</Label>
                  <Input 
                    type="number"
                    value={updateForm.newMeterStart}
                    onChange={(e) => handleUpdateFormChange('newMeterStart', e.target.value)}
                    className="mt-1"
                    placeholder="0"
                  />
                </div>
              </div>
            )}

            <div>
              <Label className="text-sm text-gray-600">Comments</Label>
              <Textarea 
                value={updateForm.comments}
                onChange={(e) => handleUpdateFormChange('comments', e.target.value)}
                className="mt-1 resize-none"
                rows={3}
                placeholder={meterReplaced ? "Reason for meter replacement" : "Comments"}
              />
            </div>
          </fieldset>
          {singleOutcome?.status === 'Unknown' && (
            <p role="status" className="text-sm text-amber-700">
              Outcome unknown. Values are locked. Retry the same operation, or discard and refresh.
              Discard does not cancel an in-flight save.
            </p>
          )}
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="outline" onClick={handleCancelUpdate} disabled={cascadeUpdateMutation.isPending}>
              {singleOutcome?.status === 'Unknown' ? 'Discard and refresh' : 'Cancel'}
            </Button>
            <Button 
              className="bg-[#52baf3] hover:bg-[#4aa3d9] text-white" 
              onClick={handleSaveUpdate}
              disabled={(singleOutcome?.status !== 'Unknown' && !!individualValidationError) || !canEditRH || cascadeUpdateMutation.isPending}
            >
              {cascadeUpdateMutation.isPending ? "Saving..." : singleOutcome?.status === 'Unknown' ? 'Retry' : 'Save'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {/* Bulk Update Dialog */}
      <Dialog open={isBulkUpdateOpen} onOpenChange={(open) => { if (!open) handleBulkUpdateClose(); }}>
        <DialogContent className="w-[90vw] max-w-none h-[90vh] flex flex-col" onEscapeKeyDown={(e) => { if (showDiscardConfirm) e.preventDefault(); }}>
          <DialogHeader className="pb-4 space-y-3">
            <DialogTitle className="text-[#52baf3] text-xl">
              Bulk Update Running Hours
            </DialogTitle>
            {/* Mode Toggle for Bulk Update */}
            <div className="flex items-center space-x-4">
              <Label className="text-sm text-gray-600">Mode:</Label>
              <RadioGroup disabled={bulkUpdateRunningHours.isPending || hasUnknownBulk} value={bulkUpdateMode} onValueChange={(value: any) => setBulkUpdateMode(value)} className="flex flex-row space-x-4">
                <div className="flex items-center space-x-2">
                  <RadioGroupItem value="setTotal" id="bulkSetTotal" />
                  <Label htmlFor="bulkSetTotal">Set Total</Label>
                </div>
                <div className="flex items-center space-x-2">
                  <RadioGroupItem value="addDelta" id="bulkAddDelta" />
                  <Label htmlFor="bulkAddDelta">Add Delta</Label>
                </div>
              </RadioGroup>
            </div>
            
            {/* Global Date and Comments - applies to all updates */}
            <div className="grid grid-cols-2 gap-4 pt-2 border-t border-gray-200">
              <div>
                <Label className="text-sm text-gray-700 font-medium">Date Updated <span className="text-red-500">*</span></Label>
                <Input 
                  type="date"
                  value={bulkUpdateGlobal.dateUpdated}
                  disabled={bulkUpdateRunningHours.isPending || hasUnknownBulk}
                  onChange={(e) => setBulkUpdateGlobal(prev => ({ ...prev, dateUpdated: e.target.value }))}
                  max={new Date().toISOString().split('T')[0]}
                  className="mt-1"
                  data-testid="input-bulk-date"
                />
                <p className="text-xs text-gray-500 mt-1">When were the running hours readings taken?</p>
              </div>
              <div>
                <Label className="text-sm text-gray-700 font-medium">Comments</Label>
                <Input 
                  type="text"
                  value={bulkUpdateGlobal.comments}
                  disabled={bulkUpdateRunningHours.isPending || hasUnknownBulk}
                  onChange={(e) => setBulkUpdateGlobal(prev => ({ ...prev, comments: e.target.value }))}
                  placeholder="e.g., Monthly update, After dry dock"
                  className="mt-1"
                  data-testid="input-bulk-comments"
                />
                <p className="text-xs text-gray-500 mt-1">Optional notes about this update</p>
              </div>
            </div>
          </DialogHeader>
          
          <p role="status" className="text-sm" data-testid="rh-bulk-progress">
            {bulkUpdateRunningHours.isPending ? `Saving ${bulkProgress.index} of ${bulkProgress.total}` :
              bulkProgress.total ? 'Run finished. Review the results below.' : 'Updates are saved one component at a time.'}
            {hasUnknownBulk && ' Unknown rows are locked. Retry uses the same request ID; discard refreshes RH and does not cancel a server save.'}
          </p>
          <div className="flex-1 overflow-auto">
            <div className="bg-white rounded-lg border border-gray-200">
              {/* Table Header */}
              <div className="bg-[#52baf3] text-white px-4 py-3">
                <div className="grid grid-cols-6 gap-4 text-sm font-medium">
                  <div>Component Name</div>
                  <div>Component Code</div>
                  <div>Previous Running Hours</div>
                  <div>{bulkUpdateMode === "addDelta" ? "Delta Hours" : "Present Running Hours"}</div>
                  <div>Meter Replaced?</div>
                  <div>Status</div>
                </div>
              </div>

              {/* Table Body */}
              <div className="divide-y divide-gray-200">
                {runningHoursData.map((item) => {
                  const updateData = bulkUpdateData[item.id] || { value: "", meterReplaced: false };
                  const bulkRowError = getBulkRowValidationError(item.id);
                  const outcome = bulkOutcomes[item.id];
                  const rowLocked = bulkUpdateRunningHours.isPending || outcome?.status === 'Unknown';
                  return (
                    <div key={item.id} className="px-4 py-3">
                      <div className="grid grid-cols-6 gap-4 text-sm items-center">
                        <div className="text-gray-900 font-medium">{item.component}</div>
                        <div className="text-gray-700">{item.sfiCode || item.componentCode || "—"}</div>
                        <div className="text-gray-700">{item.runningHours}</div>
                        <div className="space-y-1">
                          <Input 
                            type="number"
                            value={updateData.value || ""}
                            disabled={rowLocked}
                            onChange={(e) => handleBulkUpdateChange(item.id, 'value', e.target.value)}
                            placeholder={bulkUpdateMode === "addDelta" ? "Enter delta" : "Enter new value"}
                            className={`w-full ${bulkRowError ? 'border-red-500' : ''}`}
                          />
                          {bulkRowError && (
                            <div className="text-red-500 text-xs" data-testid={`text-bulk-validation-error-${item.id}`}>
                              {bulkRowError}
                            </div>
                          )}
                          {bulkUpdateErrors[item.id] && (
                            <div className="text-red-500 text-xs">
                              {bulkUpdateErrors[item.id]}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center justify-center">
                          <Checkbox 
                            checked={updateData.meterReplaced || false}
                            disabled={rowLocked}
                            onCheckedChange={(checked) => handleBulkUpdateChange(item.id, 'meterReplaced', checked)}
                          />
                        </div>
                        <RhSubmissionResult id={item.id} operation={outcome} ready={!!updateData.value?.trim()}
                          busy={bulkUpdateRunningHours.isPending} canEdit={canEditRH}
                          retry={() => outcome && bulkUpdateRunningHours.mutate([{ ...outcome.payload, componentId: item.id }])}
                          discard={() => discardBulkRow(item.id)} />
                      </div>
                      {/* Meter replacement fields if checkbox is checked */}
                      {updateData.meterReplaced && (
                        <div className="grid grid-cols-2 gap-4 mt-2 pl-10 pr-4">
                          <div>
                            <Label className="text-xs text-gray-600">Old Meter Final</Label>
                            <Input 
                              type="number"
                              value={updateData.oldMeterFinal || ""}
                              disabled={rowLocked}
                              onChange={(e) => handleBulkUpdateChange(item.id, 'oldMeterFinal', e.target.value)}
                              placeholder="Final reading"
                              className="h-8 text-sm"
                            />
                          </div>
                          <div>
                            <Label className="text-xs text-gray-600">New Meter Start</Label>
                            <Input 
                              type="number"
                              value={updateData.newMeterStart || ""}
                              disabled={rowLocked}
                              onChange={(e) => handleBulkUpdateChange(item.id, 'newMeterStart', e.target.value)}
                              placeholder="0"
                              className="h-8 text-sm"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          
          <div className="flex justify-end gap-2 pt-4 border-t">
            <Button variant="outline" onClick={handleBulkUpdateClose} disabled={bulkUpdateRunningHours.isPending} data-testid="button-bulk-cancel">
              Cancel
            </Button>
            <Button 
              className="bg-[#52baf3] hover:bg-[#4aa3d9] text-white" 
              onClick={handleBulkSave}
              disabled={hasBulkValidationErrors || !canEditRH || bulkUpdateRunningHours.isPending}
            >
              {bulkUpdateRunningHours.isPending ? "Saving..." : "Save"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {/* Unsaved Changes Confirmation Dialog */}
      <Dialog open={showDiscardConfirm} onOpenChange={(open) => { if (!open) handleKeepEditing(); }}>
        <DialogContent className="max-w-md" onPointerDownOutside={(e) => e.preventDefault()}>
          <div className="flex flex-col items-center text-center space-y-4 py-2">
            <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center">
              <AlertTriangle className="h-6 w-6 text-red-600" />
            </div>
            <DialogHeader className="space-y-2">
              <DialogTitle className="text-lg font-semibold" data-testid="text-unsaved-title">Unsaved Changes</DialogTitle>
              <p className="text-sm text-gray-600" data-testid="text-unsaved-message">
                You have unsaved running hour entries. If you close now, all entered values will be lost. Do you want to discard your changes?
              </p>
            </DialogHeader>
            <div className="flex gap-3 w-full pt-2">
              <Button
                variant="destructive"
                className="flex-1"
                onClick={handleDiscardChanges}
                data-testid="button-discard-changes"
              >
                Discard Changes
              </Button>
              <Button
                variant="outline"
                className="flex-1"
                onClick={handleKeepEditing}
                data-testid="button-keep-editing"
              >
                Keep Editing
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      {/* Child RH Popup - View and edit children's running hours */}
      <Dialog open={isChildRHOpen} onOpenChange={(open) => {
        if (!open) {
          cancelEditingChild();
        }
        setIsChildRHOpen(open);
      }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle className="text-[#52baf3] border-b border-[#52baf3] pb-2">
              Inherited Components — {selectedParentForChildRH?.component}
            </DialogTitle>
          </DialogHeader>
          <div className="py-4">
            {isLoadingChildren ? (
              <div className="text-center text-gray-500 py-8">Loading inherited components...</div>
            ) : childrenRHData?.children && childrenRHData.children.length > 0 ? (
              <div className="space-y-2">
                <div className="mb-4 p-3 bg-blue-50 rounded-lg">
                  <p className="text-sm text-blue-800">
                    <strong>Inherited Running Hours:</strong> These components inherit running hours from the master component.
                    {isSailAdmin && " Click the pencil icon to edit individual component running hours."}
                  </p>
                </div>
                <div className="border rounded-lg overflow-hidden">
                  <div className={`bg-gray-100 px-4 py-2 grid ${isSailAdmin ? 'grid-cols-[1fr_auto_100px_120px_60px]' : 'grid-cols-[1fr_auto_100px_120px]'} gap-4 text-sm font-medium text-gray-700`}>
                    <div>Component Name</div>
                    <div>Component Code</div>
                    <div className="text-right">Running Hours</div>
                    <div>Last Updated</div>
                    {isSailAdmin && <div className="text-center">Edit</div>}
                  </div>
                  <div className="divide-y max-h-[400px] overflow-y-auto">
                    {childrenRHData.children.map((child) => (
                      <div key={child.id} className="px-4 py-3 hover:bg-gray-50">
                        {editingChildId === child.id ? (
                          <div className="space-y-3">
                            <div className="grid grid-cols-[1fr_auto_100px_120px_60px] gap-4 text-sm items-center">
                              <div className="text-gray-900 font-medium">{child.name}</div>
                              <div className="text-gray-600">{child.componentCode}</div>
                              <div>
                                <Input 
                                  type="number"
                                  value={editingChildRH}
                                  onChange={(e) => setEditingChildRH(e.target.value)}
                                  className="h-8 text-sm text-right"
                                  placeholder="0"
                                  data-testid={`input-edit-child-rh-${child.id}`}
                                />
                              </div>
                              <div className="text-gray-600 text-xs">
                                {child.lastUpdated !== '-' ? formatProfessionalDateTime(child.lastUpdated) : '-'}
                              </div>
                              <div className="flex gap-1 justify-center">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 w-7 p-0 text-green-600 hover:text-green-800 hover:bg-green-50"
                                  onClick={saveChildRHEdit}
                                  disabled={updateChildRHMutation.isPending || !canEditRH}
                                  title="Save"
                                  data-testid={`button-save-child-rh-${child.id}`}
                                >
                                  {updateChildRHMutation.isPending ? "..." : "✓"}
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 w-7 p-0 text-red-600 hover:text-red-800 hover:bg-red-50"
                                  onClick={cancelEditingChild}
                                  title="Cancel"
                                  data-testid={`button-cancel-child-rh-${child.id}`}
                                >
                                  ✕
                                </Button>
                              </div>
                            </div>
                            <div className="pl-0">
                              <Input 
                                type="text"
                                value={editingChildComments}
                                onChange={(e) => setEditingChildComments(e.target.value)}
                                className="h-8 text-sm"
                                placeholder="Comments (optional)"
                                data-testid={`input-edit-child-comments-${child.id}`}
                              />
                            </div>
                          </div>
                        ) : (
                          <>
                          <div className={`grid ${isSailAdmin ? 'grid-cols-[1fr_auto_100px_120px_60px]' : 'grid-cols-[1fr_auto_100px_120px]'} gap-4 text-sm items-center`}>
                            <div className="text-gray-900">{child.name}</div>
                            <div className="text-gray-600">{child.componentCode}</div>
                            <div className="text-right font-medium text-gray-900">
                              {parseFloat(child.currentCumulativeRH || '0').toLocaleString()} hrs
                            </div>
                            <div className="text-gray-600 text-xs">
                              {child.lastUpdated !== '-' ? formatProfessionalDateTime(child.lastUpdated) : '-'}
                            </div>
                            {isSailAdmin && (
                              <div className="flex justify-center">
                                {canEditRH && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 w-7 p-0 text-gray-500 hover:text-blue-600 hover:bg-blue-50"
                                    onClick={() => startEditingChild(child)}
                                    title="Edit Running Hours"
                                    data-testid={`button-edit-child-rh-${child.id}`}
                                  >
                                    <Pencil className="h-4 w-4" />
                                  </Button>
                                )}
                              </div>
                            )}
                          </div>
                          {child.stamp && (
                            <div className={`grid ${isSailAdmin ? 'grid-cols-[1fr_auto_100px_120px_60px]' : 'grid-cols-[1fr_auto_100px_120px]'} gap-4 text-xs items-center mt-1`} data-testid={`row-stamp-rh-${child.id}`}>
                              <div className="text-amber-700">
                                Stamp: <span className="font-medium">{child.stamp.stamp}</span>
                                {child.stamp.stampName ? ` — ${child.stamp.stampName}` : ''}
                              </div>
                              <div></div>
                              <div className="text-right font-medium text-amber-700">
                                {parseFloat(child.stamp.currentRh || '0').toLocaleString()} hrs
                              </div>
                              <div className="text-amber-700">
                                {child.stamp.rhLastUpdated ? formatProfessionalDateTime(child.stamp.rhLastUpdated) : '-'}
                              </div>
                              {isSailAdmin && <div></div>}
                            </div>
                          )}
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-center text-gray-500 py-8">
                No inherited components found for this master component.
              </div>
            )}
          </div>
          <div className="flex justify-end pt-4 border-t">
            <Button variant="outline" onClick={() => {
              cancelEditingChild();
              setIsChildRHOpen(false);
            }}>
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {/* Zero RH Renewal Confirmation Dialog */}
      {pendingZeroRHUpdate && (
        <ZeroRHConfirmationDialog
          isOpen={isZeroRHDialogOpen}
          onClose={handleZeroRHCancel}
          componentName={pendingZeroRHUpdate.componentName}
          componentCode={pendingZeroRHUpdate.componentCode}
          previousRH={pendingZeroRHUpdate.previousRH}
          entryDate={pendingZeroRHUpdate.dateLocal}
          onConfirm={handleZeroRHConfirm}
        />
      )}
      {/* Meter Replaced Confirmation Dialog */}
      {selectedComponent && (
        <MeterReplacedConfirmationDialog
          isOpen={isMeterReplacedDialogOpen}
          onClose={handleMeterReplacedCancel}
          componentName={selectedComponent.component}
          componentCode={selectedComponent.componentCode || ''}
          currentRH={parseFloat(selectedComponent.runningHours.replace(" hrs", "").replace(/,/g, ""))}
          onConfirm={handleMeterReplacedConfirm}
        />
      )}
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

export default RunningHours;