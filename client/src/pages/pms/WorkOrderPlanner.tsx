import { useState, useMemo, useEffect, useCallback } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { useWorkOrderToast as useToast } from "@/hooks/use-work-order-toast";
import { workOrderResponseError } from "@/lib/workOrderErrorFeedback";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import WOAgGridTable from "@/components/WOAgGridTable";
import type { ColDef } from 'ag-grid-community';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ArrowLeft,
  Search,
  FileText,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Loader2,
  X,
  CalendarCheck,
  Download,
} from "lucide-react";
import { pdfReportGenerator } from "@/lib/pdfReportGenerator";
import { format } from "date-fns";
import { PlannerDateInput } from "@/components/pms/PlannerDateInput";
import { formatPlannerDueInfo } from "@/lib/plannerDatePresentation";
import { BatchRoleBadge, ManageBatchDialog, batchErrorText, refreshBatchViews } from "@/components/pms/WorkOrderBatch";
import { Layers } from "lucide-react";

interface PlannerItem {
  jobId: string;
  jobCode: string;
  jobTitle: string;
  jobType: "CALENDAR" | "RH";
  componentId: string;
  componentCode: string;
  componentName: string;
  assignedTo: string;
  maintenanceBasis: string;
  frequency: string;
  dueInfo: string;
  status: string;
  woNo: string | null;
  woStatus: string | null;
  plannedDate: string | null;
  woId?: string | null;
  wouuid?: string | null;
  woDepartment?: string | null;
  batchRole?: "master" | "inherited" | null;
  batchMasterId?: string | null;
  batchMasterNo?: string | null;
  batchSize?: number | null;
}

interface PlannerResponse {
  items: PlannerItem[];
  total: number;
}

interface WorkOrderPlannerProps {
  onBack: () => void;
  vesselId: string;
  vesselName: string;
}

type SortField = "componentName" | "jobTitle" | "maintenanceBasis" | "frequency" | "dueInfo" | "status" | "assignedTo" | "woNo" | "plannedDate";
type SortDirection = "asc" | "desc";

const STATUS_PRIORITY: Record<string, number> = {
  "Overdue": 0,
  "Due (Grace P)": 1,
  "Due": 2,
  "Upcoming": 3,
};

const AG_FIELD_TO_PLANNER_SORT: Record<string, SortField> = {
  componentName: "componentName",
  jobTitle: "jobTitle",
  maintenanceBasis: "maintenanceBasis",
  frequency: "frequency",
  dueInfo: "dueInfo",
  status: "status",
  assignedTo: "assignedTo",
  woNo: "woNo",
  plannedDate: "plannedDate",
};

function itemKey(item: PlannerItem): string {
  return `${item.jobId}::${item.componentId}`;
}

function comparePlannerItems(a: PlannerItem, b: PlannerItem, field: SortField, direction: SortDirection): number {
  let cmp = 0;
  switch (field) {
    case "componentName":
      cmp = (a.componentName || "").localeCompare(b.componentName || "");
      break;
    case "jobTitle":
      cmp = (a.jobTitle || "").localeCompare(b.jobTitle || "");
      break;
    case "maintenanceBasis":
      cmp = (a.maintenanceBasis || "").localeCompare(b.maintenanceBasis || "");
      break;
    case "frequency":
      cmp = (a.frequency || "").localeCompare(b.frequency || "");
      break;
    case "dueInfo": {
      const aIsRH = a.dueInfo.includes("RH");
      const bIsRH = b.dueInfo.includes("RH");
      if (aIsRH && bIsRH) {
        cmp = parseFloat(a.dueInfo.replace(/[^0-9.]/g, "")) - parseFloat(b.dueInfo.replace(/[^0-9.]/g, ""));
      } else if (!aIsRH && !bIsRH) {
        cmp = (a.dueInfo || "").localeCompare(b.dueInfo || "");
      } else {
        cmp = aIsRH ? 1 : -1;
      }
      break;
    }
    case "status":
      cmp = (STATUS_PRIORITY[a.status] ?? 99) - (STATUS_PRIORITY[b.status] ?? 99);
      break;
    case "assignedTo":
      cmp = (a.assignedTo || "").localeCompare(b.assignedTo || "");
      break;
    case "woNo":
      cmp = (a.woNo || "").localeCompare(b.woNo || "");
      break;
    case "plannedDate":
      cmp = (a.plannedDate || "9999").localeCompare(b.plannedDate || "9999");
      break;
  }
  return direction === "desc" ? -cmp : cmp;
}

export default function WorkOrderPlanner({ onBack, vesselId, vesselName }: WorkOrderPlannerProps) {
  const { toast } = useToast("Planner Save Failed");

  const [selectedDays, setSelectedDays] = useState("30");
  const [customDays, setCustomDays] = useState("");
  const [selectedRank, setSelectedRank] = useState("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [plannerStateFilter, setPlannerStateFilter] = useState("all");
  // Work Order Batching: Batch filter, Create Batch window, Manage Batch window.
  const [batchFilter, setBatchFilter] = useState("all");
  const [createBatchOpen, setCreateBatchOpen] = useState(false);
  const [batchMasterChoice, setBatchMasterChoice] = useState<string | null>(null);
  const [createBatchError, setCreateBatchError] = useState<string | null>(null);
  const [manageBatchFor, setManageBatchFor] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);

  const [sortField, setSortField] = useState<SortField | null>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [bulkDate, setBulkDate] = useState("");
  const [showOverwriteDialog, setShowOverwriteDialog] = useState(false);
  const [overwriteContext, setOverwriteContext] = useState<{
    planned: Array<{ jobId: string; componentId: string }>;
    unplanned: Array<{ jobId: string; componentId: string }>;
    date: string;
  } | null>(null);

  const effectiveDays = selectedDays === "custom"
    ? (parseInt(customDays) || 30)
    : parseInt(selectedDays);

  const queryParams = useMemo(() => {
    const params: Record<string, string> = {
      vesselId,
      days: String(effectiveDays),
    };
    if (selectedRank && selectedRank !== "all") {
      params.rank = selectedRank;
    }
    if (searchTerm) {
      params.search = searchTerm;
    }
    return params;
  }, [vesselId, effectiveDays, selectedRank, searchTerm]);

  const { data, isLoading, isFetching } = useQuery<PlannerResponse>({
    queryKey: ["/technical/api/work-orders/planner", queryParams],
    queryFn: async () => {
      const searchParams = new URLSearchParams(queryParams);
      const response = await fetch(`/technical/api/work-orders/planner?${searchParams.toString()}`);
      if (!response.ok) throw new Error("Failed to fetch planner data");
      return response.json();
    },
    enabled: !!vesselId && vesselId !== 'all',
    staleTime: 30000,
  });

  const rawItems = data?.items || [];

  const rankQueryParams = useMemo(() => {
    const params: Record<string, string> = {
      vesselId,
      days: String(effectiveDays),
    };
    if (searchTerm) {
      params.search = searchTerm;
    }
    return params;
  }, [vesselId, effectiveDays, searchTerm]);

  const { data: rankData } = useQuery<PlannerResponse>({
    queryKey: ["/technical/api/work-orders/planner", rankQueryParams],
    queryFn: async () => {
      const searchParams = new URLSearchParams(rankQueryParams);
      const response = await fetch(`/technical/api/work-orders/planner?${searchParams.toString()}`);
      if (!response.ok) throw new Error("Failed to fetch planner data");
      return response.json();
    },
    enabled: !!vesselId && vesselId !== 'all' && selectedRank !== 'all',
    staleTime: 60000,
  });

  const uniqueRanks = useMemo(() => {
    const sourceItems = selectedRank !== 'all' && rankData?.items ? rankData.items : rawItems;
    const ranks = sourceItems
      .map(item => item.assignedTo?.trim())
      .filter((rank): rank is string => !!rank && rank.length > 0 && rank !== "Unassigned");
    return Array.from(new Set(ranks)).sort((a, b) => a.localeCompare(b));
  }, [rawItems, rankData, selectedRank]);

  const filteredItems = useMemo(() => {
    let result = rawItems;
    if (plannerStateFilter === "unplanned") {
      result = result.filter(item => !item.plannedDate);
    } else if (plannerStateFilter === "planned") {
      result = result.filter(item => !!item.plannedDate);
    }
    if (batchFilter === "in-batch") {
      result = result.filter(item => !!item.batchRole);
    } else if (batchFilter === "master") {
      result = result.filter(item => item.batchRole === "master");
    } else if (batchFilter === "not-in-batch") {
      result = result.filter(item => !item.batchRole);
    }
    return result;
  }, [rawItems, plannerStateFilter, batchFilter]);

  const sortedItems = useMemo(() => {
    if (!sortField) return filteredItems;
    return [...filteredItems].sort((a, b) => comparePlannerItems(a, b, sortField, sortDirection));
  }, [filteredItems, sortField, sortDirection]);

  const totalItems = sortedItems.length;
  const totalPages = Math.ceil(totalItems / itemsPerPage);

  useEffect(() => {
    setCurrentPage(1);
  }, [queryParams, plannerStateFilter, batchFilter, sortField, sortDirection]);

  useEffect(() => {
    if (totalPages > 0 && currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [totalPages, currentPage]);

  const paginatedItems = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    return sortedItems.slice(start, start + itemsPerPage);
  }, [sortedItems, currentPage, itemsPerPage]);

  useEffect(() => {
    setSelectedKeys(new Set());
    setBulkDate("");
  }, [queryParams, plannerStateFilter, batchFilter]);

  const savePlannedDateMutation = useMutation({
    mutationFn: async ({ jobId, componentId, plannedDate }: { jobId: string; componentId: string; plannedDate: string | null }) => {
      const response = await apiRequest("PATCH", "/technical/api/work-orders/planner/planned-date", {
        vesselId,
        jobId,
        componentId,
        plannedDate,
      });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/technical/api/work-orders/planner"] });
      toast({ title: "Saved", description: "Planned date updated" });
    },
    onError: (error) => {
      toast({ title: "Planner Save Failed", description: error, variant: "destructive" });
    },
  });

  const bulkSaveMutation = useMutation({
    mutationFn: async ({ items, plannedDate }: { items: Array<{ jobId: string; componentId: string }>; plannedDate: string }) => {
      const response = await apiRequest("PATCH", "/technical/api/work-orders/planner/bulk-planned-date", {
        vesselId,
        items,
        plannedDate,
      });
      return response.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/technical/api/work-orders/planner"] });
      setSelectedKeys(new Set());
      setBulkDate("");
      toast({ title: "Bulk Update Complete", description: `${data.total} planned date${data.total !== 1 ? "s" : ""} saved` });
    },
    onError: (error) => {
      toast({ title: "Planner Bulk Save Failed", description: error, variant: "destructive" });
    },
  });

  const handlePlannedDateChange = (item: PlannerItem, value: string) => {
    return savePlannedDateMutation.mutateAsync({
      jobId: item.jobId,
      componentId: item.componentId,
      plannedDate: value || null,
    });
  };

  const handlePlannerSortChanged = (field: string | null, direction: 'asc' | 'desc') => {
    if (!field) {
      setSortField(null);
      setSortDirection("asc");
    } else {
      const mapped = AG_FIELD_TO_PLANNER_SORT[field];
      if (mapped) {
        setSortField(mapped);
        setSortDirection(direction);
      }
    }
  };

  const toggleRowSelection = useCallback((key: string) => {
    setSelectedKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const toggleSelectAllVisible = useCallback(() => {
    const visibleKeys = paginatedItems.filter(item => !!item.componentId).map(itemKey);
    const allSelected = visibleKeys.length > 0 && visibleKeys.every(k => selectedKeys.has(k));
    if (allSelected) {
      setSelectedKeys(prev => {
        const next = new Set(prev);
        visibleKeys.forEach(k => next.delete(k));
        return next;
      });
    } else {
      setSelectedKeys(prev => {
        const next = new Set(prev);
        visibleKeys.forEach(k => next.add(k));
        return next;
      });
    }
  }, [paginatedItems, selectedKeys]);

  const isAllVisibleSelected = useMemo(() => {
    const visibleKeys = paginatedItems.filter(item => !!item.componentId).map(itemKey);
    return visibleKeys.length > 0 && visibleKeys.every(k => selectedKeys.has(k));
  }, [paginatedItems, selectedKeys]);

  const isSomeVisibleSelected = useMemo(() => {
    const visibleKeys = paginatedItems.filter(item => !!item.componentId).map(itemKey);
    return visibleKeys.some(k => selectedKeys.has(k)) && !isAllVisibleSelected;
  }, [paginatedItems, selectedKeys, isAllVisibleSelected]);

  const handleBulkApply = () => {
    if (!bulkDate || selectedKeys.size === 0) return;

    const selectedItems = sortedItems.filter(item => selectedKeys.has(itemKey(item)));
    const planned = selectedItems.filter(item => !!item.plannedDate).map(item => ({ jobId: item.jobId, componentId: item.componentId }));
    const unplanned = selectedItems.filter(item => !item.plannedDate).map(item => ({ jobId: item.jobId, componentId: item.componentId }));

    if (planned.length > 0) {
      setOverwriteContext({ planned, unplanned, date: bulkDate });
      setShowOverwriteDialog(true);
    } else {
      bulkSaveMutation.mutate({ items: unplanned, plannedDate: bulkDate });
    }
  };

  const handleOverwriteChoice = (choice: "unplanned" | "all") => {
    if (!overwriteContext) return;
    const items = choice === "all"
      ? [...overwriteContext.planned, ...overwriteContext.unplanned]
      : overwriteContext.unplanned;
    if (items.length > 0) {
      bulkSaveMutation.mutate({ items, plannedDate: overwriteContext.date });
    }
    setShowOverwriteDialog(false);
    setOverwriteContext(null);
  };

  // ── Work Order Batching: Create Batch from the selected rows ──
  const selectedPlannerItems = useMemo(
    () => sortedItems.filter(item => selectedKeys.has(itemKey(item))),
    [sortedItems, selectedKeys],
  );
  const batchable = selectedPlannerItems.filter(item => !!item.wouuid);
  const openCreateBatch = () => {
    const existingMaster = batchable.find(item => item.batchRole === "master");
    setBatchMasterChoice(existingMaster?.wouuid ?? batchable[0]?.wouuid ?? null);
    setCreateBatchError(null);
    setCreateBatchOpen(true);
  };
  const createBatchMutation = useMutation({
    mutationFn: async () => {
      const others = batchable.filter(item => item.wouuid !== batchMasterChoice).map(item => item.wouuid);
      const response = await apiRequest("POST", "/technical/api/work-order-batches", { masterId: batchMasterChoice, workOrderIds: others, source: "planner" });
      return response.json();
    },
    onSuccess: (res) => {
      refreshBatchViews();
      setCreateBatchOpen(false);
      setSelectedKeys(new Set());
      toast({ title: "Batch created", description: `Master ${res?.batch?.master?.workOrderNo ?? ""} with ${res?.batch?.members?.length ?? 0} Inherited work order${res?.batch?.members?.length === 1 ? "" : "s"}` });
    },
    onError: (error) => setCreateBatchError(batchErrorText(error)),
  });

  const handleExportExcel = async () => {
    try {
      const response = await fetch(`/technical/api/work-orders/planner/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: sortedItems }),
      });
      if (!response.ok) throw await workOrderResponseError(response);

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${vesselName}_Work_Order_Planner_${format(new Date(), "yyyyMMdd_HHmm")}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);

      toast({ title: "Export Complete", description: "Planner exported to Excel" });
    } catch (error) {
      toast({ title: "Export Failed", description: error, variant: "destructive" });
    }
  };

  const handleExportPdf = () => {
    try {
      const columns = [
        { header: "S.No", field: "sno", width: 10 },
        { header: "Component", field: "component", width: 30 },
        { header: "Job Code", field: "jobCode", width: 20 },
        { header: "Job Title", field: "jobTitle", width: 35 },
        { header: "Basis", field: "basis", width: 15 },
        { header: "Frequency", field: "frequency", width: 18 },
        { header: "Due Date/RH", field: "dueInfo", width: 20 },
        { header: "Status", field: "statusIndicator", width: 18 },
        { header: "Assigned To", field: "assignedTo", width: 20 },
        { header: "W.O No", field: "woNo", width: 25 },
        { header: "Planned Date", field: "plannedDate", width: 18 },
        { header: "Batch / Master WO", field: "batch", width: 26 },
      ];

      const tableData = sortedItems.map((item, idx) => ({
        sno: idx + 1,
        component: item.componentName,
        jobCode: item.jobCode,
        jobTitle: item.jobTitle,
        basis: item.maintenanceBasis,
        frequency: item.frequency,
        dueInfo: item.dueInfo,
        statusIndicator: item.status,
        assignedTo: item.assignedTo,
        woNo: item.woNo || "-",
        plannedDate: item.plannedDate || "-",
        batch: item.batchRole === 'master' ? 'MASTER' : item.batchRole === 'inherited' ? `INHERITED of ${item.batchMasterNo ?? ''}` : '',
      }));

      pdfReportGenerator.generateReport(
        {
          title: "Work Order Planner",
          subtitle: `Planning Horizon: ${effectiveDays} Days | Projected RH: ${(24 * effectiveDays).toLocaleString()} hrs`,
          vessel: vesselName,
          orientation: "landscape",
          pageSize: "a4",
        },
        columns,
        tableData
      );

      toast({ title: "Export Complete", description: "Planner exported to PDF" });
    } catch {
      toast({ title: "Export Failed", description: "Failed to export planner PDF", variant: "destructive" });
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "Overdue":
        return <Badge variant="destructive" className="text-xs" data-testid="badge-status-overdue">Overdue</Badge>;
      case "Due (Grace P)":
        return <Badge className="bg-amber-500 text-white text-xs" data-testid="badge-status-grace">Grace Period</Badge>;
      case "Due":
        return <Badge className="bg-orange-500 text-white text-xs" data-testid="badge-status-due">Due</Badge>;
      case "Upcoming":
        return <Badge variant="secondary" className="text-xs" data-testid="badge-status-upcoming">Upcoming</Badge>;
      default:
        return <Badge variant="outline" className="text-xs">{status}</Badge>;
    }
  };

  const plannerRowData = useMemo(() => {
    return paginatedItems.map((item, idx) => ({
      ...item,
      _globalIdx: (currentPage - 1) * itemsPerPage + idx + 1,
    }));
  }, [paginatedItems, currentPage, itemsPerPage]);

  const plannerColumnDefs: ColDef[] = useMemo(() => [
    {
      headerName: '',
      field: '_checkbox',
      width: 50,
      flex: 0,
      sortable: false,
      resizable: false,
      headerComponent: () => (
        <Checkbox
          checked={isAllVisibleSelected ? true : (isSomeVisibleSelected ? "indeterminate" : false)}
          onCheckedChange={toggleSelectAllVisible}
          data-testid="checkbox-select-all"
        />
      ),
      cellRenderer: (params: any) => {
        const item = params.data;
        if (!item) return null;
        const key = itemKey(item);
        return (
          <Checkbox
            checked={selectedKeys.has(key)}
            onCheckedChange={() => toggleRowSelection(key)}
            disabled={!item.componentId}
            data-testid={`checkbox-row-${item._globalIdx}`}
          />
        );
      },
    },
    {
      headerName: 'S.No',
      field: '_globalIdx',
      width: 70,
      flex: 0,
      sortable: false,
    },
    {
      headerName: 'Component',
      field: 'componentName',
      minWidth: 150,
      flex: 1,
      cellStyle: { fontWeight: 500 },
    },
    {
      headerName: 'Job Title',
      field: 'jobTitle',
      minWidth: 180,
      flex: 2,
      cellRenderer: (params: any) => {
        const item = params.data;
        if (!item) return null;
        return (
          <div>
            <div className="text-sm text-gray-700 dark:text-gray-300">{item.jobTitle}</div>
            <div className="text-xs text-gray-400">{item.jobCode}</div>
          </div>
        );
      },
      tooltipValueGetter: (params: any) => params.data?.jobTitle || '',
    },
    {
      headerName: 'Basis',
      field: 'maintenanceBasis',
      width: 100,
      flex: 0,
    },
    {
      headerName: 'Frequency',
      field: 'frequency',
      width: 100,
      flex: 0,
    },
    {
      headerName: 'Due Date / RH',
      field: 'dueInfo',
      width: 120,
      flex: 0,
      cellStyle: { fontWeight: 500 },
      valueFormatter: (params: any) => formatPlannerDueInfo(params.data?.jobType, params.value),
      useValueFormatterForExport: false,
    },
    {
      headerName: 'Status',
      field: 'status',
      width: 110,
      flex: 0,
      cellRenderer: (params: any) => getStatusBadge(params.value),
    },
    {
      headerName: 'Assigned To',
      field: 'assignedTo',
      width: 120,
      flex: 0,
    },
    {
      headerName: 'W.O No',
      field: 'woNo',
      width: 120,
      flex: 0,
      cellRenderer: (params: any) => {
        if (params.value) return <span className="text-blue-600">{params.value}</span>;
        return <span className="text-gray-400">—</span>;
      },
    },
    {
      headerName: 'Batch',
      field: 'batchRole',
      width: 150,
      flex: 0,
      sortable: false,
      cellRenderer: (params: any) => {
        const item = params.data;
        if (!item?.batchRole) return <span className="text-gray-400">—</span>;
        return (
          <button
            type="button"
            className="flex items-center gap-1.5 hover:underline text-left"
            title={item.batchRole === "master" ? `Master of a batch of ${item.batchSize} work orders. Click to manage.` : `Inherited work order of ${item.batchMasterNo ?? "a Master"}. Click to see the batch.`}
            onClick={() => setManageBatchFor(item.wouuid)}
            data-testid={`button-manage-batch-${item._globalIdx}`}
          >
            <BatchRoleBadge role={item.batchRole} />
            <span className="text-xs text-gray-500">{item.batchRole === "master" ? `${item.batchSize} WOs` : "Manage"}</span>
          </button>
        );
      },
    },
    {
      headerName: 'Planned Date',
      field: 'plannedDate',
      minWidth: 200,
      flex: 1,
      valueFormatter: (params: any) => formatPlannerDueInfo("CALENDAR", params.value),
      useValueFormatterForExport: false,
      cellRenderer: (params: any) => {
        const item = params.data;
        if (!item) return null;
        const isPlanned = !!item.plannedDate;
        return (
          <div className="flex items-center gap-1.5" title={item.batchRole === "inherited" ? `Follows the planned date of the Master work order ${item.batchMasterNo ?? ""}` : undefined}>
            <PlannerDateInput
              value={item.plannedDate || ""}
              onChange={(value) => handlePlannedDateChange(item, value)}
              disabled={!item.componentId || item.batchRole === "inherited"}
              className="text-sm border border-gray-300 dark:border-gray-600 rounded px-2 py-1 flex-1 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 disabled:opacity-50 disabled:cursor-not-allowed"
              containerClassName="flex-1 min-w-0"
              aria-label={`Planned date for ${item.jobTitle}`}
              data-testid={`input-planned-date-${item._globalIdx}`}
            />
            {isPlanned && (
              <Badge variant="outline" className="text-[10px] px-1 py-0 border-green-400 text-green-700 dark:text-green-400 whitespace-nowrap" data-testid={`badge-planned-${item._globalIdx}`}>
                Planned
              </Badge>
            )}
          </div>
        );
      },
    },
  ], [isAllVisibleSelected, isSomeVisibleSelected, selectedKeys, toggleSelectAllVisible, toggleRowSelection]);

  const clearFilters = () => {
    setSelectedDays("30");
    setCustomDays("");
    setSelectedRank("all");
    setSearchTerm("");
    setPlannerStateFilter("all");
    setBatchFilter("all");
    setSortField(null);
    setSortDirection("asc");
    setSelectedKeys(new Set());
    setBulkDate("");
  };

  const goToPage = (page: number) => {
    if (page >= 1 && page <= totalPages) {
      setCurrentPage(page);
    }
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex-shrink-0 space-y-4 pb-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={onBack}
            data-testid="button-back-to-wo"
          >
            <ArrowLeft className="h-4 w-4 mr-1" />
            Back to Work Orders
          </Button>
          <div>
            <h2 className="text-lg font-semibold text-gray-900" data-testid="text-planner-title">
              Work Order Planner
            </h2>
            <p className="text-xs text-gray-500">
              {vesselName} — Planning horizon: {effectiveDays} days | RH projection: {(24 * effectiveDays).toLocaleString()} hrs (max)
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={handleExportExcel}
            title={`Export all ${totalItems} filtered items to Excel`}
            className="h-8 gap-2 bg-white dark:bg-gray-800 text-[#0f172a] dark:text-white border-gray-300 dark:border-gray-600"
            data-testid="button-planner-export-excel"
          >
            <Download className="h-4 w-4" />
            Excel ({totalItems})
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleExportPdf}
            title={`Export all ${totalItems} filtered items to PDF`}
            data-testid="button-planner-export-pdf"
          >
            <FileText className="h-4 w-4 mr-1" />
            PDF ({totalItems})
          </Button>
        </div>
      </div>

      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          <span className="text-sm font-medium text-gray-600">Days:</span>
          <Select value={selectedDays} onValueChange={(v) => { setSelectedDays(v); if (v !== "custom") setCustomDays(""); }}>
            <SelectTrigger className="w-28 h-8 bg-white border-gray-300 text-sm text-gray-700 shadow-sm hover:bg-gray-50" data-testid="select-planner-days">
              <SelectValue placeholder="30 Days" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="30">30 Days</SelectItem>
              <SelectItem value="60">60 Days</SelectItem>
              <SelectItem value="90">90 Days</SelectItem>
              <SelectItem value="custom">Custom</SelectItem>
            </SelectContent>
          </Select>
          {selectedDays === "custom" && (
            <Input
              type="number"
              min="1"
              max="365"
              placeholder="Days"
              value={customDays}
              onChange={(e) => setCustomDays(e.target.value)}
              className="w-20 h-8 bg-white border-gray-300 text-sm text-gray-700 placeholder:text-gray-500 shadow-sm"
              data-testid="input-planner-custom-days"
            />
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-sm font-medium text-gray-600">Rank:</span>
          <Select value={selectedRank} onValueChange={setSelectedRank}>
            <SelectTrigger className="w-40 h-8 bg-white border-gray-300 text-sm text-gray-700 shadow-sm hover:bg-gray-50" data-testid="select-planner-rank">
              <SelectValue placeholder="All Ranks" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Ranks</SelectItem>
              {uniqueRanks.map((rank) => (
                <SelectItem key={rank} value={rank}>{rank}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-sm font-medium text-gray-600">Planner State:</span>
          <Select value={plannerStateFilter} onValueChange={setPlannerStateFilter}>
            <SelectTrigger className="w-36 h-8 bg-white border-gray-300 text-sm text-gray-700 shadow-sm hover:bg-gray-50" data-testid="select-planner-state">
              <SelectValue placeholder="All" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="unplanned">Unplanned Only</SelectItem>
              <SelectItem value="planned">Planned Only</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-sm font-medium text-gray-600">Batch:</span>
          <Select value={batchFilter} onValueChange={setBatchFilter}>
            <SelectTrigger className="w-36 h-8 bg-white border-gray-300 text-sm text-gray-700 shadow-sm hover:bg-gray-50" data-testid="select-planner-batch">
              <SelectValue placeholder="All" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="in-batch">In a batch</SelectItem>
              <SelectItem value="master">Master only</SelectItem>
              <SelectItem value="not-in-batch">Not in a batch</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
          <Input
            placeholder="Search jobs..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="h-8 pl-9 bg-white border-gray-300 text-sm text-gray-700 placeholder:text-gray-500 shadow-sm"
            data-testid="input-planner-search"
          />
        </div>

        <Button variant="outline" size="sm" className="h-8 bg-white border-gray-300 text-sm font-normal text-gray-700 shadow-sm hover:bg-gray-50 hover:text-gray-900" onClick={clearFilters} data-testid="button-planner-clear">
          Clear
        </Button>

        {isFetching && <Loader2 className="h-4 w-4 animate-spin text-gray-400" />}

        <div className="ml-auto text-sm text-gray-500" data-testid="text-planner-total">
          {totalItems} job{totalItems !== 1 ? "s" : ""} found
        </div>
      </div>
      </div>

      {selectedKeys.size > 0 && (
        <div className="flex items-center gap-3 bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-800 rounded-lg px-4 py-3 mb-4 sticky top-0 z-20" data-testid="bulk-action-bar">
          <span className="text-sm font-medium text-blue-800 dark:text-blue-200">
            {selectedKeys.size} row{selectedKeys.size !== 1 ? "s" : ""} selected
          </span>
          <div className="flex items-center gap-2 ml-2">
            <PlannerDateInput
              value={bulkDate}
              onChange={setBulkDate}
              commitOnChange
              className="text-sm border border-blue-300 dark:border-blue-600 rounded px-2 py-1.5 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300"
              containerClassName="w-[155px]"
              aria-label="Bulk planned date"
              data-testid="input-bulk-date"
            />
            <Button
              size="sm"
              onClick={handleBulkApply}
              disabled={!bulkDate || bulkSaveMutation.isPending}
              className="bg-blue-600 hover:bg-blue-700 text-white"
              data-testid="button-bulk-apply"
            >
              {bulkSaveMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-1" />
              ) : (
                <CalendarCheck className="h-4 w-4 mr-1" />
              )}
              Apply Planned Date
            </Button>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={openCreateBatch}
            disabled={selectedKeys.size < 2}
            title={selectedKeys.size < 2 ? "Select at least two rows to make a batch" : "Complete the selected work orders together"}
            className="border-indigo-300 text-indigo-700 hover:bg-indigo-50"
            data-testid="button-create-batch"
          >
            <Layers className="h-4 w-4 mr-1" />
            Create Batch
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => { setSelectedKeys(new Set()); setBulkDate(""); }}
            className="text-blue-700 dark:text-blue-300 hover:text-blue-900"
            data-testid="button-clear-selection"
          >
            <X className="h-4 w-4 mr-1" />
            Clear Selection
          </Button>
        </div>
      )}

      {vesselId === 'all' ? (
        <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-12 text-center text-gray-500">
          Please select a specific vessel to use the Planner view
        </div>
      ) : isLoading ? (
        <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-12 text-center">
          <Loader2 className="h-6 w-6 animate-spin mx-auto text-gray-400" />
          <p className="text-sm text-gray-500 mt-2">Loading planner data...</p>
        </div>
      ) : (
        <>
          <div className="flex-1 min-h-[300px] overflow-hidden">
            <WOAgGridTable
              columnDefs={plannerColumnDefs}
              rowData={plannerRowData}
              height="100%"
              onSortChanged={handlePlannerSortChanged}
              getRowClass={(params: any) => {
                const key = params.data ? itemKey(params.data) : '';
                const isSelected = selectedKeys.has(key);
                const isPlanned = !!params.data?.plannedDate;
                if (isSelected) return 'planner-row-selected';
                if (isPlanned) return 'planner-row-planned';
                return undefined;
              }}
              noRowsMessage="No jobs found for the selected planning horizon"
              testId="planner-grid"
            />
          </div>

          {totalItems > 0 && (
            <div className="flex items-center justify-between px-4 py-3 border-t border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
              <div className="flex items-center gap-2 text-sm text-gray-600">
                <span>Show</span>
                <Select value={String(itemsPerPage)} onValueChange={(v) => { setItemsPerPage(Number(v)); setCurrentPage(1); }}>
                  <SelectTrigger className="w-16 h-8" data-testid="select-planner-pagesize">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="10">10</SelectItem>
                    <SelectItem value="25">25</SelectItem>
                    <SelectItem value="50">50</SelectItem>
                    <SelectItem value="100">100</SelectItem>
                  </SelectContent>
                </Select>
                <span>items per page</span>
              </div>

              <div className="text-sm text-gray-600" data-testid="text-planner-showing">
                Showing {(currentPage - 1) * itemsPerPage + 1} - {Math.min(currentPage * itemsPerPage, totalItems)} of {totalItems} jobs
              </div>

              <div className="flex items-center gap-1">
                <Button variant="outline" size="sm" className="h-8 w-8 p-0" onClick={() => goToPage(1)} disabled={currentPage === 1}>
                  <ChevronsLeft className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="sm" className="h-8 w-8 p-0" onClick={() => goToPage(currentPage - 1)} disabled={currentPage === 1}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="text-sm text-gray-600 mx-2">
                  Page {currentPage} of {totalPages || 1}
                </span>
                <Button variant="outline" size="sm" className="h-8 w-8 p-0" onClick={() => goToPage(currentPage + 1)} disabled={currentPage >= totalPages}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="sm" className="h-8 w-8 p-0" onClick={() => goToPage(totalPages)} disabled={currentPage >= totalPages}>
                  <ChevronsRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      <Dialog open={createBatchOpen} onOpenChange={setCreateBatchOpen}>
        <DialogContent className="sm:max-w-2xl" data-testid="dialog-create-batch">
          <DialogHeader>
            <DialogTitle>Create batch</DialogTitle>
            <DialogDescription>
              Choose the Master work order. The completion record is filled once on the Master; the other work orders become its Inherited work orders and take the Master's planned date.
            </DialogDescription>
          </DialogHeader>
          <div className="border rounded-md max-h-[46vh] overflow-auto">
            {selectedPlannerItems.map((item) => {
              const hasWo = !!item.wouuid;
              return (
                <label key={itemKey(item)} className={`flex items-start gap-3 px-3 py-2 border-b last:border-b-0 text-sm ${hasWo ? "cursor-pointer hover:bg-gray-50" : "opacity-60"}`} data-testid={`row-create-batch-${item.woNo ?? item.jobCode}`}>
                  <input
                    type="radio"
                    name="batch-master"
                    className="mt-1"
                    disabled={!hasWo}
                    checked={hasWo && batchMasterChoice === item.wouuid}
                    onChange={() => setBatchMasterChoice(item.wouuid ?? null)}
                    data-testid={`radio-batch-master-${item.woNo ?? item.jobCode}`}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-gray-900">
                      {item.woNo ?? "No work order yet"}
                      {hasWo && batchMasterChoice === item.wouuid && <BatchRoleBadge role="master" className="ml-2" />}
                      {hasWo && batchMasterChoice !== item.wouuid && <BatchRoleBadge role="inherited" className="ml-2" />}
                    </div>
                    <div className="text-gray-600 truncate">{item.componentName} — {item.jobTitle}</div>
                    {!hasWo && <div className="text-xs text-amber-700">This row has no work order yet, so it cannot be put in a batch. It will be left out.</div>}
                    {hasWo && item.batchRole && <div className="text-xs text-amber-700">Already {item.batchRole === "master" ? "the Master of a batch" : `in the batch of ${item.batchMasterNo ?? "another Master"}`}.</div>}
                  </div>
                  <span className="text-xs text-gray-500 whitespace-nowrap">{item.assignedTo}</span>
                </label>
              );
            })}
          </div>
          {createBatchError && (
            <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2" data-testid="text-create-batch-error">{createBatchError}</div>
          )}
          <DialogFooter className="items-center">
            <span className="text-sm text-gray-500 mr-auto" data-testid="text-create-batch-count">
              1 Master + {Math.max(batchable.length - 1, 0)} Inherited work order{batchable.length - 1 === 1 ? "" : "s"}
            </span>
            <Button variant="outline" onClick={() => setCreateBatchOpen(false)} data-testid="button-create-batch-cancel">Cancel</Button>
            <Button
              onClick={() => createBatchMutation.mutate()}
              disabled={!batchMasterChoice || batchable.length < 2 || createBatchMutation.isPending}
              data-testid="button-create-batch-confirm"
            >
              {createBatchMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Layers className="h-4 w-4 mr-1" />}
              Create batch
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ManageBatchDialog
        open={!!manageBatchFor}
        onOpenChange={(open) => { if (!open) setManageBatchFor(null); }}
        workOrderId={manageBatchFor}
        source="planner"
      />

      <Dialog open={showOverwriteDialog} onOpenChange={setShowOverwriteDialog}>
        <DialogContent className="sm:max-w-md" data-testid="dialog-overwrite-confirm">
          <DialogHeader>
            <DialogTitle>Some rows already have a Planned Date</DialogTitle>
            <DialogDescription>
              {overwriteContext && (
                <>
                  <strong>{overwriteContext.planned.length}</strong> of {overwriteContext.planned.length + overwriteContext.unplanned.length} selected
                  row{overwriteContext.planned.length + overwriteContext.unplanned.length !== 1 ? "s" : ""} already
                  {overwriteContext.planned.length === 1 ? " has" : " have"} an existing planned date.
                  How would you like to proceed?
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex flex-col gap-2 sm:flex-col">
            {overwriteContext && overwriteContext.unplanned.length > 0 && (
              <Button
                onClick={() => handleOverwriteChoice("unplanned")}
                variant="outline"
                className="w-full justify-start"
                data-testid="button-apply-unplanned-only"
              >
                Apply to unplanned only ({overwriteContext.unplanned.length} row{overwriteContext.unplanned.length !== 1 ? "s" : ""})
              </Button>
            )}
            <Button
              onClick={() => handleOverwriteChoice("all")}
              className="w-full justify-start bg-amber-600 hover:bg-amber-700 text-white"
              data-testid="button-overwrite-all"
            >
              Overwrite all selected ({overwriteContext ? overwriteContext.planned.length + overwriteContext.unplanned.length : 0} row{overwriteContext && overwriteContext.planned.length + overwriteContext.unplanned.length !== 1 ? "s" : ""})
            </Button>
            <Button
              onClick={() => { setShowOverwriteDialog(false); setOverwriteContext(null); }}
              variant="ghost"
              className="w-full justify-start"
              data-testid="button-cancel-overwrite"
            >
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
