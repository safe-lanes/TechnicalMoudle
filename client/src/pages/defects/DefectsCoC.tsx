import { useState, useEffect, useCallback, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/contexts/AuthContext";
import { usePermissions } from "@/contexts/PermissionsContext";
import { getComputedStatus, isActiveComputedStatus, isResolvedComputedStatus } from "@/lib/defectStatusUtils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { 
  CheckCircle,
  Eye, 
  Edit, 
  Link as LinkIcon, 
  Plus, 
  Filter,
  Search,
  Download
} from "lucide-react";
import { pdfReportGenerator } from "@/lib/pdfReportGenerator";
import type { TableColumn } from "@/lib/pdfReportGenerator";
import { Dialog, DialogContent, DialogTrigger, DialogTitle } from "@/components/ui/dialog";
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
import { VisuallyHidden } from "@radix-ui/react-visually-hidden";
import { 
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import DefectFormWizard from "./DefectFormWizard";
import DefectModal from "./DefectModal";
import LinkDefectsModal from "./LinkDefectsModal";
import { cn } from "@/lib/utils";
import { PeriodPicker, type PeriodValue } from "@/components/filters/PeriodPicker";
import { VesselFleetGroupFilter, type VesselFleetGroupFilterValue } from "@/components/filters/VesselFleetGroupFilter";
import { useToast } from "@/hooks/use-toast";
import type { Defect } from "@shared/schema";
import AgGridTable from "@/components/AgGrid/AgGridTable";
import AgGridTableActions from "@/components/AgGrid/AgGridTableActions";
import { ICellRendererParams, GridReadyEvent, GridApi, ColDef } from "ag-grid-community";

interface DefectsFilters {
  periodValue?: PeriodValue | null;
  search?: string;
  vesselId?: string;
  fleet?: string;
  dueOverdue?: string;
  status?: string;
}

const stripHtmlTags = (html: string | null | undefined): string => {
  if (!html) return '';
  const div = document.createElement('div');
  div.innerHTML = html;
  return div.textContent || div.innerText || '';
};

const getDisplayActionText = (defect: Defect): string | null => {
  if (defect.actions && Array.isArray(defect.actions) && defect.actions.length > 0) {
    const firstAction = defect.actions[0] as { actionDescription?: string };
    if (firstAction?.actionDescription) {
      return firstAction.actionDescription;
    }
  }
  return defect.actionTakenRequested || null;
};

const HtmlTextCellRenderer = (params: ICellRendererParams) => {
  if (!params.colDef) return null;
  
  const plainText = stripHtmlTags(params.value);
  
  return (
    <div 
      className="line-clamp-2 text-[13px] text-[#4f5863] cursor-default leading-tight py-1"
      style={{ 
        display: '-webkit-box',
        WebkitLineClamp: 2,
        WebkitBoxOrient: 'vertical',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'normal',
        wordBreak: 'break-word'
      }}
    >
      {plainText}
    </div>
  );
};

const TwoLineDateCellRenderer = (params: ICellRendererParams) => {
  if (!params.value) return null;
  
  try {
    const date = new Date(params.value);
    if (isNaN(date.getTime())) return <span className="text-[13px] text-[#4f5863]">{params.value}</span>;
    
    const day = date.getDate().toString().padStart(2, '0');
    const month = date.toLocaleString('en-US', { month: 'short' });
    const year = date.getFullYear();
    
    return (
      <div className="flex flex-col justify-center text-[13px] text-[#4f5863] leading-tight">
        <span>{day} {month}</span>
        <span>{year}</span>
      </div>
    );
  } catch {
    return <span className="text-[13px] text-[#4f5863]">{params.value}</span>;
  }
};

const StatusCellRenderer = (params: ICellRendererParams) => {
  if (!params.colDef || !params.data) return null;
  
  const { label, color } = getComputedStatus(params.data);
  
  return (
    <div className="flex items-center justify-center">
      <span className={`text-xs font-medium ${color}`}>{label}</span>
    </div>
  );
};

const CategoryCellRenderer = (params: ICellRendererParams) => {
  if (!params.colDef || !params.data) return null;
  
  const category = params.value || 'Defect';
  
  return (
    <div className="flex items-center gap-1">
      <span className="text-[13px] text-[#4f5863]">{category}</span>
      <Badge className="bg-blue-100 text-blue-700 text-[10px] py-0 px-1">
        CoC
      </Badge>
    </div>
  );
};

interface ActionsCellContext {
  handleViewClick: (data: Defect) => void;
  handleEditClick: (data: Defect) => void;
  handleLinkClick: (data: Defect) => void;
  handleVerifyClick: (data: Defect) => void;
  canEdit: () => boolean;
  canLink: () => boolean;
  canVerify: () => boolean;
  isVerifying: boolean;
}

const ActionsCellRenderer = (params: ICellRendererParams & { context: ActionsCellContext }) => {
  if (!params.colDef || !params.data) return null;
  
  const defect = params.data as Defect;
  // Use computed status to match Dashboard logic
  const computedStatus = getComputedStatus(defect);
  const isActiveDefect = isActiveComputedStatus(computedStatus.label);
  const isVerified = defect.verified === true;
  const { handleViewClick, handleEditClick, handleLinkClick, handleVerifyClick, canEdit, canLink, canVerify, isVerifying } = params.context;
  
  return (
    <div className="flex gap-1 justify-center items-center">
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button 
              size="icon" 
              variant="ghost" 
              className="h-6 w-6"
              onClick={() => handleViewClick(defect)}
              data-testid={`button-view-coc-${defect.id}`}
            >
              <Eye className="h-4 w-4 text-gray-500" />
            </Button>
          </TooltipTrigger>
          <TooltipContent><p>View</p></TooltipContent>
        </Tooltip>
        
        {isActiveDefect && (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button 
                  size="icon" 
                  variant="ghost" 
                  className={cn("h-6 w-6", !canEdit() && "opacity-50 cursor-not-allowed")}
                  onClick={() => handleEditClick(defect)}
                  disabled={!canEdit()}
                  data-testid={`button-edit-coc-${defect.id}`}
                >
                  <Edit className="h-4 w-4 text-gray-500" />
                </Button>
              </TooltipTrigger>
              <TooltipContent><p>{canEdit() ? "Edit" : "Edit (No Permission)"}</p></TooltipContent>
            </Tooltip>
            
            <Tooltip>
              <TooltipTrigger asChild>
                <Button 
                  size="icon" 
                  variant="ghost" 
                  className={cn("h-6 w-6", !canLink() && "opacity-50 cursor-not-allowed")}
                  onClick={() => handleLinkClick(defect)}
                  disabled={!canLink()}
                  data-testid={`button-link-coc-${defect.id}`}
                >
                  <LinkIcon className="h-4 w-4 text-gray-500" />
                </Button>
              </TooltipTrigger>
              <TooltipContent><p>{canLink() ? "Link Defects" : "Link (No Permission)"}</p></TooltipContent>
            </Tooltip>
            
            <Tooltip>
              <TooltipTrigger asChild>
                <Button 
                  size="icon" 
                  variant="ghost" 
                  className={cn("h-6 w-6", (!canVerify() || isVerifying || defect.status !== 'Closed') && "opacity-50 cursor-not-allowed")}
                  onClick={() => handleVerifyClick(defect)}
                  disabled={!canVerify() || isVerifying || defect.status !== 'Closed'}
                  data-testid={`button-verified-coc-${defect.id}`}
                >
                  <CheckCircle className={cn("h-4 w-4", isVerified ? "text-green-600" : "text-gray-400")} />
                </Button>
              </TooltipTrigger>
              <TooltipContent className="z-50">
                <p>{isVerifying ? "Processing..." : defect.status !== 'Closed' ? "Close defect first (Part C)" : !canVerify() ? "Verify (No Permission)" : isVerified ? "Verified - Click to remove" : "Click to verify"}</p>
              </TooltipContent>
            </Tooltip>
            
          </>
        )}
      </TooltipProvider>
    </div>
  );
};

export default function DefectsCoC() {
  const { toast } = useToast();
  const { currentUser } = useAuth();
  const { canCreate: canCreatePerm, canEdit: canEditPerm } = usePermissions();
  const canCreateCoc = canCreatePerm('defects-coc');
  const canEditCoc = canEditPerm('defects-coc');
  const [filters, setFilters] = useState<DefectsFilters>({ status: 'active' });
  const [showFilters, setShowFilters] = useState(true);
  const [showNewDefectForm, setShowNewDefectForm] = useState(false);
  const [selectedDefect, setSelectedDefect] = useState<Defect | null>(null);
  const [defectFormMode, setDefectFormMode] = useState<'view' | 'edit' | 'new'>('new');
  const [gridApi, setGridApi] = useState<GridApi | null>(null);
  const [linkModal, setLinkModal] = useState<{ open: boolean; defectId: string | null; linkedDefects: string[] }>({ open: false, defectId: null, linkedDefects: [] });
  const [unverifyDialog, setUnverifyDialog] = useState<{ open: boolean; defect: Defect | null }>({
    open: false,
    defect: null
  });
  const [vesselFilterValue, setVesselFilterValue] = useState<VesselFleetGroupFilterValue>({
    mode: 'vessel',
    selectedVessels: [],
    selectedFleets: [],
    selectedGroups: []
  });

  // Handle vessel filter change
  const handleVesselFilterChange = (value: VesselFleetGroupFilterValue) => {
    setVesselFilterValue(value);
    // Update filters with selected vessels
    if (value.selectedVessels.length > 0) {
      setFilters(prev => ({ ...prev, vesselId: value.selectedVessels[0] }));
    } else {
      setFilters(prev => {
        const newFilters = { ...prev };
        delete newFilters.vesselId;
        delete newFilters.fleet;
        return newFilters;
      });
    }
  };

  // Get CoC defects only
  const { data: allDefects = [], isLoading } = useQuery({
    queryKey: ['/technical/api/defects', { ...filters, is_coc: true }],
    queryFn: async () => {
      const params = new URLSearchParams();
      params.append('is_coc', 'true');
      
      if (filters.vesselId) params.append('vesselId', filters.vesselId);
      if (filters.search) params.append('search', filters.search);
      if (filters.fleet) params.append('fleet', filters.fleet);
      if (filters.dueOverdue && filters.status === 'active') params.append('dueOverdue', filters.dueOverdue);
      
      const response = await fetch(`/technical/api/defects?${params}`);
      if (!response.ok) throw new Error('Failed to fetch CoC defects');
      return response.json();
    },
  });

  // Filter defects based on status filter and Due/Overdue filter
  // Uses COMPUTED status (matching Dashboard logic) instead of raw database status
  const defects = useMemo(() => {
    let result = allDefects;
    
    // Status filter using computed status (matches Dashboard logic)
    result = result.filter((defect: Defect) => {
      const computedStatus = getComputedStatus(defect);
      if (!filters.status || filters.status === 'active') {
        return isActiveComputedStatus(computedStatus.label);
      } else if (filters.status === 'resolved') {
        return isResolvedComputedStatus(computedStatus.label);
      }
      return true;
    });
    
    if (filters.periodValue) {
      const pv = filters.periodValue;
      result = result.filter((defect: Defect) => {
        if (!defect.issueDate) return false;
        const val = String(defect.issueDate);
        let issueDate: Date;
        const isoMatch = val.match(/^(\d{4})-(\d{2})-(\d{2})/);
        const ddmmyyyyMatch = val.match(/^(\d{2})-(\d{2})-(\d{4})$/);
        if (isoMatch) {
          const [, yStr, mStr, dStr] = isoMatch;
          issueDate = new Date(parseInt(yStr), parseInt(mStr) - 1, parseInt(dStr));
        } else if (ddmmyyyyMatch) {
          const [, dStr, mStr, yStr] = ddmmyyyyMatch;
          issueDate = new Date(parseInt(yStr), parseInt(mStr) - 1, parseInt(dStr));
        } else {
          issueDate = new Date(val);
        }
        if (isNaN(issueDate.getTime())) return false;
        issueDate.setHours(0, 0, 0, 0);

        if (pv.mode === "yearQuarterMonth") {
          if (pv.month !== undefined && pv.year) {
            return issueDate.getFullYear() === pv.year && issueDate.getMonth() === pv.month;
          }
          if (pv.quarter !== undefined && pv.year) {
            const qStartMonth = (pv.quarter - 1) * 3;
            return issueDate.getFullYear() === pv.year && issueDate.getMonth() >= qStartMonth && issueDate.getMonth() <= qStartMonth + 2;
          }
          if (pv.year) {
            return issueDate.getFullYear() === pv.year;
          }
        } else if (pv.mode === "dateRange") {
          if (pv.dateFrom) {
            const from = new Date(pv.dateFrom);
            from.setHours(0, 0, 0, 0);
            if (issueDate < from) return false;
          }
          if (pv.dateTo) {
            const to = new Date(pv.dateTo);
            to.setHours(23, 59, 59, 999);
            if (issueDate > to) return false;
          }
          return true;
        }
        return true;
      });
    }

    // Due/Overdue filter based on Target Date (only for active status)
    if (filters.status === 'active' && filters.dueOverdue && filters.dueOverdue !== 'all') {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      
      result = result.filter((defect: Defect) => {
        const targetDateStr = defect.targetCloseDate;
        if (!targetDateStr) return false;
        
        const targetDate = new Date(targetDateStr);
        targetDate.setHours(0, 0, 0, 0);
        
        const diffTime = targetDate.getTime() - today.getTime();
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        
        switch (filters.dueOverdue) {
          case 'overdue':
            return diffDays < 0;
          case 'due1month':
            return diffDays >= 0 && diffDays <= 30;
          case 'due2months':
            return diffDays >= 0 && diffDays <= 60;
          default:
            return true;
        }
      });
    }
    
    return result;
  }, [allDefects, filters.status, filters.dueOverdue, filters.periodValue]);

  const includesResolved = filters.status === 'resolved' || filters.status === 'all';

  const handleFilterChange = (key: keyof DefectsFilters, value: any) => {
    setFilters(prev => {
      const newFilters = { ...prev, [key]: value };
      if (key === 'status' && value !== 'active') {
        delete newFilters.dueOverdue;
      }
      return newFilters;
    });
  };

  const handleClearFilters = () => {
    setFilters({ status: 'active' });
    // The VesselFleetGroupFilter is a controlled component driven by
    // vesselFilterValue. Without this reset, the dropdown chip keeps
    // showing the previously selected vessel even though filters.vesselId
    // (which actually drives the API query) has been cleared, so the chip
    // and the grid get out of sync.
    setVesselFilterValue({
      mode: 'vessel',
      selectedVessels: [],
      selectedFleets: [],
      selectedGroups: [],
    });
  };

  const handleExportPdf = () => {
    const formatDate = (dateStr: string | null | undefined): string => {
      if (!dateStr) return "-";
      const parts = dateStr.split("-");
      if (parts.length === 3 && parts[0].length === 4) {
        return `${parts[2]}-${parts[1]}-${parts[0]}`;
      }
      return dateStr;
    };

    const columns: TableColumn[] = [
      { header: 'ID', field: 'id', width: 25 },
      { header: 'Vessel', field: 'vessel', width: 20 },
      { header: 'Issue Date', field: 'issueDate', width: 18 },
      { header: 'Category', field: 'category', width: 15 },
      { header: 'Component', field: 'component', width: 20 },
      { header: 'Description', field: 'description', width: 40 },
      { header: 'Target Date', field: 'targetDate', width: 18 },
      { header: 'Date Compl.', field: 'dateCompleted', width: 18 },
      { header: 'Status', field: 'status', width: 18 },
      { header: 'Priority', field: 'priority', width: 15 },
    ];

    const data = defects.map((defect: Defect) => {
      const computedStatus = getComputedStatus(defect);
      return {
        id: defect.id || '-',
        vessel: defect.vesselName || defect.vesselId || '-',
        issueDate: formatDate(defect.issueDate),
        category: defect.category || '-',
        component: defect.componentHardwareLevel3 || '-',
        description: defect.description || '-',
        targetDate: formatDate(defect.targetCloseDate),
        dateCompleted: formatDate(defect.dateCompleted),
        status: computedStatus.label,
        priority: defect.priority || '-',
      };
    });

    pdfReportGenerator.generateReport(
      {
        title: 'Condition of Class (CoC) Defects',
        subtitle: `Total: ${defects.length} defect${defects.length !== 1 ? 's' : ''}`,
        orientation: 'landscape',
      },
      columns,
      data
    );
  };

  const handleViewDefect = useCallback((defect: Defect) => {
    console.log('[COC] handleViewDefect called with:', defect.id);
    setSelectedDefect(defect);
    setDefectFormMode('view');
    setShowNewDefectForm(true);
    console.log('[COC] Dialog should now be open');
  }, []);

  const canEdit = useCallback(() => canEditCoc, [canEditCoc]);

  const canLink = useCallback(() => canEditCoc, [canEditCoc]);

  const handleEditDefect = useCallback((defect: Defect) => {
    if (!canEdit()) return;
    console.log('[COC] handleEditDefect called with:', defect.id);
    setSelectedDefect(defect);
    setDefectFormMode('edit');
    setShowNewDefectForm(true);
    console.log('[COC] Dialog should now be open');
  }, [canEdit]);

  const handleNewDefect = () => {
    if (!canCreateCoc) return;
    setSelectedDefect(null);
    setDefectFormMode('new');
    setShowNewDefectForm(true);
  };

  const handleLinkClick = useCallback((defect: Defect) => {
    if (!canLink()) return;
    setLinkModal({ open: true, defectId: defect.id, linkedDefects: defect.linkedDefects || [] });
  }, [canLink]);

  const canVerify = useCallback(() => {
    const role = currentUser?.role || '';
    return ['Office', 'PMS Admin', 'Sail Admin'].includes(role) && canEditCoc;
  }, [currentUser?.role, canEditCoc]);

  const verifyMutation = useMutation({
    mutationFn: async ({ defectId, verificationData }: { defectId: string; verificationData: Partial<Defect> }) => {
      const response = await apiRequest('PATCH', `/technical/api/defects/${defectId}`, verificationData);
      return response.json();
    },
    onSuccess: () => {
      invalidateCoCQueries();
    },
    onError: (error: Error) => {
      toast({
        title: "Error",
        description: error.message || "Failed to update verification status",
        variant: "destructive"
      });
    }
  });

  const handleVerifyClick = useCallback((defect: Defect) => {
    if (!canVerify()) return;
    
    if (defect.verified) {
      setUnverifyDialog({ open: true, defect });
    } else {
      const today = new Date().toISOString().split('T')[0];
      const verificationData = {
        verified: true,
        dateVerified: today,
        verifiedByName: currentUser?.fullName || '',
        verifiedByOfficePosition: currentUser?.crewDesignation || currentUser?.role || ''
      };
      
      verifyMutation.mutate({ defectId: defect.id, verificationData }, {
        onSuccess: () => {
          toast({
            title: "Verified",
            description: `CoC Defect ${defect.id} has been verified successfully.`
          });
        }
      });
    }
  }, [canVerify, currentUser, verifyMutation, toast]);

  const handleConfirmUnverify = useCallback(() => {
    if (!unverifyDialog.defect || !canVerify()) return;
    
    const verificationData = {
      verified: false,
      dateVerified: null,
      verifiedByName: null,
      verifiedByOfficePosition: null
    };
    
    verifyMutation.mutate({ defectId: unverifyDialog.defect.id, verificationData }, {
      onSuccess: () => {
        toast({
          title: "Verification Removed",
          description: `Verification record for CoC defect ${unverifyDialog.defect?.id} has been deleted.`
        });
        setUnverifyDialog({ open: false, defect: null });
      }
    });
  }, [unverifyDialog.defect, verifyMutation, toast]);

  const onGridReady = useCallback((event: GridReadyEvent) => {
    setGridApi(event.api);
  }, []);

  // Force refresh of custom cell renderers when defects data or permissions change
  // This ensures action button disabled states update dynamically
  useEffect(() => {
    if (!gridApi || gridApi.isDestroyed()) return;
    // Refresh cells to pick up latest row data (e.g., status changes) and permission flags
    gridApi.refreshCells({ force: true });
  }, [gridApi, defects, canEditCoc]);

  const columnDefs: ColDef[] = [
    {
      headerName: 'ID',
      field: 'id',
      initialFlex: 0.8,
      cellStyle: { fontSize: '13px', color: '#2563eb' },
      filter: 'agTextColumnFilter',
      sortable: true,
      resizable: true
    },
    {
      headerName: 'Vessel',
      field: 'vesselName',
      initialFlex: 0.7,
      cellStyle: { fontSize: '13px', color: '#4f5863' },
      filter: 'agSetColumnFilter',
      sortable: true,
      resizable: true
    },
    {
      headerName: 'Issue Date',
      field: 'issueDate',
      initialFlex: 0.6,
      cellRenderer: TwoLineDateCellRenderer,
      filter: 'agDateColumnFilter',
      sortable: true,
      resizable: true
    },
    {
      headerName: 'Category',
      field: 'category',
      initialFlex: 0.8,
      cellRenderer: CategoryCellRenderer,
      filter: 'agSetColumnFilter',
      sortable: true,
      resizable: true
    },
    {
      headerName: 'Description',
      field: 'description',
      initialFlex: 1.5,
      cellRenderer: HtmlTextCellRenderer,
      autoHeight: true,
      wrapText: true,
      filter: 'agTextColumnFilter',
      sortable: true,
      resizable: true,
      tooltipValueGetter: (params) => stripHtmlTags(params.value)
    },
    {
      headerName: 'Action Taken / Requested',
      field: 'actionTakenRequested',
      initialFlex: 1.5,
      cellRenderer: HtmlTextCellRenderer,
      autoHeight: true,
      wrapText: true,
      filter: 'agTextColumnFilter',
      sortable: true,
      resizable: true,
      valueGetter: (params) => getDisplayActionText(params.data),
      tooltipValueGetter: (params) => stripHtmlTags(params.value)
    },
    {
      headerName: 'Target Date',
      field: 'targetCloseDate',
      initialFlex: 0.6,
      cellRenderer: TwoLineDateCellRenderer,
      filter: 'agDateColumnFilter',
      sortable: true,
      resizable: true
    },
    ...(includesResolved ? [{
      headerName: 'Date Compl.',
      field: 'dateCompleted',
      initialFlex: 0.6,
      cellRenderer: TwoLineDateCellRenderer,
      filter: 'agDateColumnFilter',
      sortable: true,
      resizable: true
    }] : []),
    {
      headerName: 'Status',
      field: 'status',
      initialFlex: 0.5,
      cellRenderer: StatusCellRenderer,
      cellClass: 'flex items-center justify-center',
      filter: 'agSetColumnFilter',
      sortable: true,
      resizable: true
    },
    {
      headerName: 'Actions',
      field: 'actions',
      initialFlex: 0.9,
      cellRenderer: ActionsCellRenderer,
      sortable: false,
      filter: false,
      resizable: true,
      cellClass: 'flex items-center justify-center'
    }
  ];

  const invalidateCoCQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['/technical/api/defects'] });
    queryClient.invalidateQueries({ queryKey: ['/technical/api/defects', 'dashboard'] });
    queryClient.invalidateQueries({ 
      predicate: (query) => {
        const queryKey = query.queryKey;
        return Array.isArray(queryKey) && 
               queryKey[0] === '/technical/api/defects' && 
               queryKey[1] && 
               typeof queryKey[1] === 'object' && 
               'is_coc' in queryKey[1];
      }
    });
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-gray-50 dark:bg-gray-900">
      {/* Header */}
      <div className="flex-shrink-0">
        <div className="flex items-center justify-between mb-4 gap-4">
          <h1 className="text-2xl font-bold text-black dark:text-white">Condition of Class (CoC) Defects</h1>
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportPdf}
              className="h-8 gap-2 bg-white dark:bg-gray-800 text-[#0f172a] dark:text-white border-gray-300 dark:border-gray-600"
              data-testid="button-export-coc-defects"
            >
              <Download className="h-4 w-4" />
              Export
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowFilters(!showFilters)}
              className="h-8 gap-2 bg-white dark:bg-gray-800 text-[#0f172a] dark:text-white border-gray-300 dark:border-gray-600"
              data-testid="button-toggle-coc-filters"
            >
              <Filter className="h-4 w-4" />
              Filters
            </Button>
            {canCreateCoc && (
              <Button 
                className="bg-green-600 hover:bg-green-700 text-white h-8" 
                size="sm" 
                data-testid="button-new-coc-defect"
                onClick={handleNewDefect}
              >
                <Plus className="h-4 w-4 mr-1" />
                New CoC Defect
              </Button>
            )}
          </div>
        </div>

        {/* Collapsible Filters */}
        {showFilters && (
          <div className="flex items-center gap-3 mb-4 bg-transparent">
            <PeriodPicker
              value={filters.periodValue || null}
              onChange={(val: PeriodValue | null) => handleFilterChange('periodValue', val)}
            />

            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
              <Input
                placeholder="Search CoC Defect"
                value={filters.search || ""}
                onChange={(e) => handleFilterChange('search', e.target.value)}
                className="w-[180px] h-8 pl-9 bg-white border-gray-300 text-sm text-gray-700 placeholder:text-gray-500 shadow-sm"
              />
            </div>

            <VesselFleetGroupFilter 
              value={vesselFilterValue}
              onChange={handleVesselFilterChange}
              showClearButton={false}
              vesselOnly
            />

            <Select value={filters.status || 'active'} onValueChange={(value) => handleFilterChange('status', value)}>
              <SelectTrigger className="w-[110px] h-8 bg-white border-gray-300 text-sm text-gray-700 shadow-sm hover:bg-gray-50">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="resolved">Resolved</SelectItem>
                <SelectItem value="all">All</SelectItem>
              </SelectContent>
            </Select>

            {filters.status === 'active' && (
              <Select value={filters.dueOverdue} onValueChange={(value) => handleFilterChange('dueOverdue', value)}>
                <SelectTrigger className="w-[140px] h-8 bg-white border-gray-300 text-sm text-gray-700 shadow-sm hover:bg-gray-50">
                  <SelectValue placeholder="Due / Overdue" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="due2months">Due in 2 months</SelectItem>
                  <SelectItem value="due1month">Due in 1 month</SelectItem>
                  <SelectItem value="overdue">Overdue</SelectItem>
                  <SelectItem value="all">All</SelectItem>
                </SelectContent>
              </Select>
            )}

            <Button 
              onClick={handleClearFilters}
              variant="outline" 
              className="h-8 px-4 bg-white border-gray-300 text-sm font-normal text-gray-700 shadow-sm hover:bg-gray-50 hover:text-gray-900"
            >
              Clear
            </Button>
          </div>
        )}
      </div>

      {/* AG Grid Table */}
      <div className="px-4 flex-1 flex flex-col min-h-0">
          <div className="flex-1 min-h-0">
            <AgGridTable
              rowData={defects}
              columnDefs={columnDefs}
              onGridReady={onGridReady}
              enableSideBar={true}
              enableStatusBar={false}
              enableRowGrouping={true}
              preserveColumnWidths
              height="100%"
              className="defects-resizable-grid"
              getRowId={(params) => params.data?.id || ''}
              gridOptions={{
                domLayout: 'normal',
                loading: isLoading
              }}
              context={{
                handleViewClick: handleViewDefect,
                handleEditClick: handleEditDefect,
                handleLinkClick,
                handleVerifyClick,
                canEdit,
                canLink,
                canVerify,
                isVerifying: verifyMutation.isPending
              }}
            />
          </div>

        <div className="flex-shrink-0 py-2">
          <AgGridTableActions
            gridApi={gridApi}
            exportFilename="coc_defects"
            showExportButtons={true}
            showFilterButtons={true}
            showGroupButtons={true}
          />
        </div>
      </div>
      
      {/* Link Defects Modal */}
      {linkModal.defectId && (
        <LinkDefectsModal
          open={linkModal.open}
          onClose={() => setLinkModal({ open: false, defectId: null, linkedDefects: [] })}
          defectId={linkModal.defectId}
          currentLinkedDefects={linkModal.linkedDefects}
        />
      )}

      {/* Defect Form Modal - uses same DefectModal as Defect Reports */}
      <DefectModal
        open={showNewDefectForm}
        onClose={() => {
          setShowNewDefectForm(false);
          setSelectedDefect(null);
          invalidateCoCQueries();
        }}
        defectId={selectedDefect?.id}
        mode={defectFormMode}
        isCoc={true}
      />

      {/* Unverify Confirmation Dialog */}
      <AlertDialog open={unverifyDialog.open} onOpenChange={(open) => !open && !verifyMutation.isPending && setUnverifyDialog({ open: false, defect: null })}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Verification</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to remove the verification record for CoC defect {unverifyDialog.defect?.id}? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={verifyMutation.isPending}>No</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmUnverify} disabled={verifyMutation.isPending}>
              {verifyMutation.isPending ? "Processing..." : "Yes"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
