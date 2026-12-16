import { useState, useMemo, useCallback, useRef, useEffect, forwardRef, useImperativeHandle } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { Plus, Paperclip, Calendar, Download } from 'lucide-react';
import { ColDef, GridReadyEvent, GridApi, ICellRendererParams, CellValueChangedEvent, CellEditingStoppedEvent, ICellEditorParams } from 'ag-grid-community';
import AgGridTable from '@/components/AgGrid/AgGridTable';
import AgGridTableActions from '@/components/AgGrid/AgGridTableActions';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FiltersToggle } from '@/components/filters/VesselFilter';
import { VesselFleetGroupFilter, VesselFleetGroupFilterValue, VesselFleetGroupFilterResult, createDefaultFilterValue } from '@/components/filters/VesselFleetGroupFilter';
import { useUIRole } from "@/contexts/UIRoleContext";
import { usePermissions } from '@/contexts/PermissionsContext';
import { apiRequest, queryClient, invalidateByUrlPrefix } from '@/lib/queryClient';
import { useToast } from '@/hooks/use-toast';
import { FileAttachmentDialog, FileAttachment, createImmediateAttachmentQueue, createPrivateAttachmentContext } from '@/components/FileAttachmentDialog';
import { getAccessToken } from '@/lib/authToken';
import { pdfReportGenerator } from '@/lib/pdfReportGenerator';
import type { TableColumn } from '@/lib/pdfReportGenerator';
import {
  createCertificateCompanyGroupLabelMap,
  formatCertificateCompanyGroup,
  type CertificateLabelConfig,
} from '@shared/certificates/companyGroupLabels';
import { shouldShowCertificateVesselColumn } from '@shared/certificates/vesselColumnVisibility';

type DueInFilter = 'all' | '3months' | '2months' | '1month' | 'overdue';

const parseDisplayDate = (displayDate: string): string => {
  if (!displayDate) return '';
  const months: Record<string, string> = {
    'Jan': '01', 'Feb': '02', 'Mar': '03', 'Apr': '04',
    'May': '05', 'Jun': '06', 'Jul': '07', 'Aug': '08',
    'Sep': '09', 'Oct': '10', 'Nov': '11', 'Dec': '12'
  };
  const match = displayDate.match(/(\d{1,2})\s([A-Za-z]{3})\s(\d{4})/);
  if (match) {
    const [, day, monthStr, year] = match;
    const month = months[monthStr] || '01';
    return `${year}-${month}-${day.padStart(2, '0')}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(displayDate)) return displayDate;
  return '';
};

const isIssueExpiryOrderValid = (
  issueDisplay: string,
  expiryDisplay: string,
): boolean => {
  const issueIso = parseDisplayDate(issueDisplay || '');
  const expiryIso = parseDisplayDate(expiryDisplay || '');
  if (!issueIso || !expiryIso) return true;
  return issueIso <= expiryIso;
};

const formatToDisplayDate = (isoDate: string): string => {
  if (!isoDate) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  try {
    const [year, month, day] = isoDate.split('-');
    return `${day} ${months[parseInt(month, 10) - 1]} ${year}`;
  } catch {
    return isoDate;
  }
};

interface DateCellEditorHandle {
  getValue: () => string;
  isCancelBeforeStart: () => boolean;
  isCancelAfterEnd: () => boolean;
  isPopup: () => boolean;
}

const DateCellEditor = forwardRef<DateCellEditorHandle, ICellEditorParams>((props, ref) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const initialValue = parseDisplayDate(props.value || '');
  const [value, setValue] = useState(initialValue);
  const valueRef = useRef(value);
  const hasChangedRef = useRef(false);
  const blurTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const isCommittingRef = useRef(false);
  
  useEffect(() => {
    valueRef.current = value;
    hasChangedRef.current = value !== initialValue;
  }, [value, initialValue]);
  
  useEffect(() => {
    setTimeout(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.select();
      }
    }, 0);
    
    return () => {
      if (blurTimeoutRef.current) {
        clearTimeout(blurTimeoutRef.current);
      }
      isCommittingRef.current = false;
    };
  }, []);
  
  useImperativeHandle(ref, () => ({
    getValue: () => {
      const result = formatToDisplayDate(valueRef.current);
      console.log('[DateCellEditor] getValue called, returning:', result);
      return result;
    },
    isCancelBeforeStart: () => false,
    isCancelAfterEnd: () => false,
    isPopup: () => false
  }));
  
  const commitAndSave = useCallback((cancelled: boolean = false) => {
    if (isCommittingRef.current) {
      console.log('[DateCellEditor] Already committing, skipping');
      return;
    }
    
    if (cancelled) {
      console.log('[DateCellEditor] Cancelled, stopping edit');
      props.stopEditing(true);
      return;
    }
    
    if (!hasChangedRef.current) {
      console.log('[DateCellEditor] No changes, stopping edit');
      props.stopEditing(false);
      return;
    }
    
    isCommittingRef.current = true;
    
    const newDisplayValue = formatToDisplayDate(valueRef.current);
    const field = props.colDef?.field;
    const data = props.data;
    const compoundId = data?.vesselId && data?.masterId
      ? `${data.vesselId}::${data.masterId}`
      : data?.id;
    
    console.log('[DateCellEditor] Committing value:', newDisplayValue, 'for field:', field, 'id:', compoundId);
    
    if (field && compoundId && props.node && props.context?.onDateChange) {
      // setDataValue returns false when the column's valueSetter rejected the
      // value (e.g. Issue Date > Expiry Date). In that case we must NOT fire
      // the PATCH — the cell has already been reverted by ag-grid.
      const accepted = props.node.setDataValue(field, newDisplayValue);
      if (accepted !== false) {
        props.context.onDateChange(compoundId, field, newDisplayValue, data);
      }
    }
    
    props.stopEditing();
    isCommittingRef.current = false;
  }, [props]);
  
  const handleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = e.target.value;
    console.log('[DateCellEditor] handleChange:', newValue);
    setValue(newValue);
    valueRef.current = newValue;
    hasChangedRef.current = newValue !== initialValue;
    
    // Clear any pending blur timeout since user is still interacting
    if (blurTimeoutRef.current) {
      clearTimeout(blurTimeoutRef.current);
      blurTimeoutRef.current = null;
    }
    // Don't auto-commit on change - let user finish typing or selecting from calendar
    // Commit will happen on blur (clicking away) or Enter key
  }, [initialValue]);
  
  const handleBlur = useCallback(() => {
    console.log('[DateCellEditor] handleBlur, value:', valueRef.current);
    
    // Must commit immediately on blur - AG Grid unmounts the editor right after blur
    // so any timeout won't fire before the component is destroyed
    if (!isCommittingRef.current) {
      commitAndSave(false);
    }
  }, [commitAndSave]);
  
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (blurTimeoutRef.current) {
        clearTimeout(blurTimeoutRef.current);
      }
      commitAndSave(false);
    } else if (e.key === 'Escape') {
      if (blurTimeoutRef.current) {
        clearTimeout(blurTimeoutRef.current);
      }
      commitAndSave(true);
    }
  }, [commitAndSave]);
  
  return (
    <input
      ref={inputRef}
      type="date"
      value={value}
      onChange={handleChange}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      className="w-full h-full px-2 border-2 border-[#52baf3] rounded bg-white text-[13px]"
      style={{ fontFamily: '"Roboto", system-ui, -apple-system, "Segoe UI", sans-serif', minWidth: '130px' }}
      data-testid={`date-editor-${props.data?.id}-${props.colDef?.field}`}
    />
  );
});

DateCellEditor.displayName = 'DateCellEditor';

interface CertificateData {
  id: string;
  certificateName: string;
  type: string;
  vessel: string;
  vesselId?: string;
  masterId?: string;
  companySequence?: number;
  certificateNumber: string;
  issueDate: string;
  expiryDate: string;
  lastAnnual: string;
  nextAnnual: string;
  lastInterm: string;
  nextInterm: string;
  endorsementDate: string;
  lastEditUpload: string;
  attachments?: FileAttachment[];
}

interface CertificatesApiResponse {
  certificates: CertificateData[];
  total: number;
  page: number;
  limit: number;
  totalPages?: number;
}

const EDITABLE_DATE_FIELDS = ['issueDate', 'expiryDate', 'lastAnnual', 'nextAnnual', 'lastInterm', 'nextInterm', 'endorsementDate'];

interface ApplicableCellRendererProps extends ICellRendererParams {
  onToggleApplicable?: (id: string, newValue: boolean) => void;
}

const ApplicableCellRenderer = (params: ApplicableCellRendererProps) => {
  if (!params.colDef || !params.data) return null;
  
  const handleChange = (checked: boolean | 'indeterminate') => {
    if (params.context?.onToggleApplicable) {
      const boolValue = checked === true;
      params.context.onToggleApplicable(params.data.id, boolValue);
    }
  };
  
  return (
    <div className="flex items-center justify-center h-full">
      <Checkbox 
        checked={params.value} 
        onCheckedChange={handleChange}
        className="data-[state=checked]:bg-[#52baf3] data-[state=checked]:border-[#52baf3] cursor-pointer"
        data-testid={`checkbox-applicable-${params.data.id}`}
      />
    </div>
  );
};

interface CertificateGridContext {
  onOpenAttachments?: (certificate: CertificateData) => void;
  onToggleApplicable?: (id: string, newValue: boolean) => void;
}

interface ActionsCellRendererProps extends ICellRendererParams {
  context: CertificateGridContext;
}

const ActionsCellRenderer = (params: ActionsCellRendererProps) => {
  if (!params.colDef || !params.data) return null;
  
  const handleAttachmentClick = () => {
    if (params.context?.onOpenAttachments) {
      params.context.onOpenAttachments(params.data);
    }
  };

  const attachmentCount = params.data.attachments?.length || 0;
  
  return (
    <div className="flex gap-1 justify-center items-center h-full">
      <button 
        className="flex items-center gap-1 px-2 py-1 rounded hover:bg-gray-100 transition-colors"
        onClick={handleAttachmentClick}
        data-testid={`button-attachment-${params.data.id}`}
      >
        <Paperclip className="h-4 w-4 text-gray-500" />
        {attachmentCount > 0 && (
          <span className="text-[11px] font-medium text-[#52baf3]">
            {attachmentCount}
          </span>
        )}
      </button>
    </div>
  );
};

export default function CertificatesPage() {
  const { isClientAdmin, isSailAdmin, isTechSuperintendent } = useUIRole();
  const { canEdit } = usePermissions();
  const canEditCert = canEdit('cert-certificates');
  const [showFilters, setShowFilters] = useState(true);
  const [filterValue, setFilterValue] = useState<VesselFleetGroupFilterValue>(createDefaultFilterValue());
  const [selectedVesselNames, setSelectedVesselNames] = useState<string[]>([]);
  const [dueInFilter, setDueInFilter] = useState<DueInFilter>('all');
  const [gridApi, setGridApi] = useState<GridApi | null>(null);
  const [attachmentSheetOpen, setAttachmentSheetOpen] = useState(false);
  const [selectedCertificate, setSelectedCertificate] = useState<CertificateData | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [sortBy, setSortBy] = useState<string | undefined>(undefined);
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const pageSize = 100;
  const { toast } = useToast();
  const certInvalidateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attachmentQueue = useRef(createImmediateAttachmentQueue());

  useEffect(() => {
    return () => {
      if (certInvalidateTimer.current) {
        clearTimeout(certInvalidateTimer.current);
      }
    };
  }, []);

  // Build API URL with vessel filter, pagination, and sorting
  const apiUrl = useMemo(() => {
    const params = new URLSearchParams();
    params.set('page', currentPage.toString());
    params.set('limit', pageSize.toString());
    
    // Pass vessel name filter to API
    if (selectedVesselNames.length === 1) {
      params.set('vesselName', selectedVesselNames[0]);
    } else if (selectedVesselNames.length > 1) {
      // Pass multiple vessel names as comma-separated string
      params.set('vesselNames', selectedVesselNames.join(','));
    }
    
    // Add server-side sorting parameters
    if (sortBy) {
      params.set('sortBy', sortBy);
      params.set('sortOrder', sortOrder);
    }
    
    return `/technical/api/certificates?${params.toString()}`;
  }, [currentPage, selectedVesselNames, sortBy, sortOrder]);

  const { data: certificatesResponse, isLoading: isLoadingCertificates } = useQuery<CertificatesApiResponse>({
    queryKey: ['/technical/api/certificates', currentPage, selectedVesselNames, sortBy, sortOrder],
    queryFn: async () => {
      const response = await fetch(apiUrl);
      if (!response.ok) throw new Error('Failed to fetch certificates');
      return response.json();
    },
  });

  const { data: certificateLabels } = useQuery<Record<string, CertificateLabelConfig[]>>({
    queryKey: ['/technical/api/admin/ship-certificates-labels'],
  });

  const companyGroupLabelMap = useMemo(
    () => createCertificateCompanyGroupLabelMap(certificateLabels?.company_group),
    [certificateLabels],
  );

  const formatCompanyGroup = useCallback(
    (value: unknown) => formatCertificateCompanyGroup(value, companyGroupLabelMap),
    [companyGroupLabelMap],
  );

  const showVesselColumn = shouldShowCertificateVesselColumn(selectedVesselNames);
  
  const certificates = certificatesResponse?.certificates || [];
  const totalCertificates = certificatesResponse?.total || 0;
  const totalPages = certificatesResponse?.totalPages || 1;

  const handleFilterChange = useCallback((result: VesselFleetGroupFilterResult) => {
    setFilterValue({
      mode: result.mode,
      selectedVessels: result.selectedVessels,
      selectedFleets: result.selectedFleets,
      selectedGroups: result.selectedGroups,
    });
    setSelectedVesselNames(result.selectedVesselNames);
    // Reset to page 1 when filter changes
    setCurrentPage(1);
  }, []);

  const updateCertificateMutation = useMutation({
    mutationFn: async ({ id, updates }: { id: string; updates: Partial<CertificateData> }) => {
      return apiRequest('PATCH', `/technical/api/certificates/${id}`, updates);
    },
    onSuccess: (_data, variables) => {
      // Optimistic cache update: patch the changed row in-place to avoid full grid re-render
      queryClient.setQueriesData<CertificatesApiResponse>(
        { queryKey: ['/technical/api/certificates'] },
        (old) => {
          if (!old) return old;
          return {
            ...old,
            certificates: old.certificates.map((cert) => {
              const certKey = cert.vesselId && cert.masterId
                ? `${cert.vesselId}::${cert.masterId}`
                : cert.id;
              if (certKey === variables.id) {
                return { ...cert, ...variables.updates };
              }
              return cert;
            }),
          };
        }
      );
      toast({
        title: 'Updated',
        description: 'Certificate updated successfully.',
      });
      if (certInvalidateTimer.current) {
        clearTimeout(certInvalidateTimer.current);
      }
      certInvalidateTimer.current = setTimeout(() => {
        invalidateByUrlPrefix('/technical/api/certificates');
        certInvalidateTimer.current = null;
      }, 5000);
    },
    onError: (error: any) => {
      toast({
        title: 'Error',
        description: error.message || 'Failed to update certificate',
        variant: 'destructive',
      });
      invalidateByUrlPrefix('/technical/api/certificates');
    },
  });

  // Certificate ID format for API: vesselId-masterId (compound key)
  const getCertificateApiId = useCallback((cert: CertificateData) => {
    if (cert.vesselId && cert.masterId) {
      // Use :: as separator to avoid conflicts with dashes in vesselId (UUID format)
      return `${cert.vesselId}::${cert.masterId}`;
    }
    return cert.id;
  }, []);

  const handleOpenAttachments = useCallback((certificate: CertificateData) => {
    setSelectedCertificate(certificate);
    setAttachmentSheetOpen(true);
  }, []);

  const handleAttachmentsChange = useCallback((attachments: FileAttachment[]) => {
    if (!canEditCert) return;
    if (selectedCertificate) {
      const apiId = getCertificateApiId(selectedCertificate);
      updateCertificateMutation.mutate({
        id: apiId,
        updates: { attachments },
      });
      setSelectedCertificate(prev => prev ? { ...prev, attachments } : null);
    }
  }, [canEditCert, selectedCertificate, updateCertificateMutation, getCertificateApiId]);

  const handleCellEditingStopped = useCallback((event: CellEditingStoppedEvent) => {
    const { data, colDef, value, oldValue } = event;
    
    console.log('[CertificatesPage] onCellEditingStopped fired:', { 
      field: colDef.field, 
      oldValue, 
      value, 
      dataId: data?.id 
    });
    
    const field = colDef.field;
    if (!field || !data?.id) {
      console.log('[CertificatesPage] Missing field or data.id');
      return;
    }
    
    // For date fields, the DateCellEditor's handleDateChange already handles the save
    // Skip duplicate PATCH call here
    if (EDITABLE_DATE_FIELDS.includes(field)) {
      console.log('[CertificatesPage] Skipping onCellEditingStopped for date field (handled by DateCellEditor)');
      return;
    }
    
    if (value === oldValue) {
      console.log('[CertificatesPage] Value not changed, skipping update');
      return;
    }
    
    // Handle non-date field updates
    const today = new Date();
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 
                    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const day = String(today.getDate()).padStart(2, '0');
    const month = months[today.getMonth()];
    const year = today.getFullYear();
    const lastEditUpload = `${day} ${month} ${year}`;
    
    // Use compound key format for API: vesselId::masterId
    const apiId = getCertificateApiId(data as CertificateData);
    
    console.log('[CertificatesPage] Sending PATCH request for certificate:', apiId, 'field:', field, 'value:', value);
    
    updateCertificateMutation.mutate({
      id: apiId,
      updates: {
        [field]: value,
        lastEditUpload,
      },
    });
  }, [updateCertificateMutation, getCertificateApiId]);

  const handleDateChange = useCallback((certId: string, field: string, newValue: string, certData?: CertificateData) => {
    console.log('[CertificatesPage] handleDateChange called:', { certId, field, newValue });
    
    const today = new Date();
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 
                    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const day = String(today.getDate()).padStart(2, '0');
    const month = months[today.getMonth()];
    const year = today.getFullYear();
    const lastEditUpload = `${day} ${month} ${year}`;
    
    // Use compound key format for API if available
    let apiId = certId;
    if (certData) {
      apiId = getCertificateApiId(certData);
    }
    
    updateCertificateMutation.mutate({
      id: apiId,
      updates: {
        [field]: newValue,
        lastEditUpload,
      },
    });
  }, [updateCertificateMutation, getCertificateApiId]);

  const filteredCertificates = useMemo(() => {
    let result = certificates;
    
    // Client-side vessel filtering only when multiple vessels selected
    // (Single vessel filter is handled by API)
    if (selectedVesselNames.length > 1) {
      const normalizedFilterNames = selectedVesselNames.map(n => n.toLowerCase().trim());
      result = result.filter(cert => {
        const certVessel = (cert.vessel || '').toLowerCase().trim();
        // Use exact match to avoid "Vessel 11" matching "Vessel 1"
        return normalizedFilterNames.some(filterName => filterName === certVessel);
      });
    }
    
    if (dueInFilter !== 'all') {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      
      result = result.filter(cert => {
        if (!cert.expiryDate) return false;
        
        const expiryDateStr = parseDisplayDate(cert.expiryDate);
        if (!expiryDateStr) return false;
        
        const expiryDate = new Date(expiryDateStr);
        expiryDate.setHours(0, 0, 0, 0);
        
        const isOverdue = expiryDate < today;
        
        if (dueInFilter === 'overdue') {
          return isOverdue;
        }
        
        if (isOverdue) return true;
        
        const monthsAhead = dueInFilter === '3months' ? 3 : dueInFilter === '2months' ? 2 : 1;
        const thresholdDate = new Date(today);
        thresholdDate.setMonth(thresholdDate.getMonth() + monthsAhead);
        
        return expiryDate <= thresholdDate;
      });
    }
    
    // Default sorting: 1. Expiry Date (ascending), 2. Company Sequence (ascending)
    // Create a copy to avoid mutating the original array
    const sorted = [...result].sort((a, b) => {
      // First sort by expiry date
      const expiryA = a.expiryDate ? parseDisplayDate(a.expiryDate) : '';
      const expiryB = b.expiryDate ? parseDisplayDate(b.expiryDate) : '';
      
      // Certificates without expiry dates go to the end
      if (!expiryA && !expiryB) {
        // Both have no expiry date, sort by company sequence
        return (a.companySequence ?? 9999) - (b.companySequence ?? 9999);
      }
      if (!expiryA) return 1; // a goes after b
      if (!expiryB) return -1; // b goes after a
      
      const dateA = new Date(expiryA);
      const dateB = new Date(expiryB);
      
      if (dateA.getTime() !== dateB.getTime()) {
        return dateA.getTime() - dateB.getTime(); // Earlier dates first
      }
      
      // Same expiry date, sort by company sequence
      return (a.companySequence ?? 9999) - (b.companySequence ?? 9999);
    });
    
    return sorted;
  }, [certificates, selectedVesselNames, dueInFilter]);

  const privateFiles = selectedCertificate ? createPrivateAttachmentContext({
    url: `/technical/api/certificates/${encodeURIComponent(getCertificateApiId(selectedCertificate))}`,
    attachments: selectedCertificate.attachments || [],
    canEdit: canEditCert,
    headers: (): Record<string, string> => {
      const token = getAccessToken();
      return token ? { Authorization: `Bearer ${token}` } : {};
    },
    save: async attachments => {
      const response = await updateCertificateMutation.mutateAsync({
        id: getCertificateApiId(selectedCertificate), updates: { attachments },
      });
      const row = await response.json();
      if (!Array.isArray(row.attachments)) throw new Error('File save response unavailable');
      return row.attachments;
    },
    committed: attachments => {
      const id = getCertificateApiId(selectedCertificate);
      setSelectedCertificate(current => current && getCertificateApiId(current) === id ? { ...current, attachments } : current);
      queryClient.setQueriesData<CertificatesApiResponse>({ queryKey: ['/technical/api/certificates'] }, old =>
        old ? { ...old, certificates: old.certificates.map(row =>
          getCertificateApiId(row) === id ? { ...row, attachments } : row) } : old);
    },
  }) : undefined;

  const columnDefs: ColDef[] = useMemo(() => [
    {
      headerName: 'Company ID',
      field: 'id',
      width: 100,
      cellStyle: { fontSize: '13px', color: '#4f5863' },
      filter: 'agTextColumnFilter',
      sortable: true,
      resizable: true,
      pinned: 'left',
    },
    {
      headerName: 'Name of Certificate',
      field: 'certificateName',
      width: 250,
      minWidth: 150,
      cellStyle: { fontSize: '13px', color: '#4f5863' },
      cellClass: 'cert-survey-long-text',
      tooltipValueGetter: (params) => params.value == null ? '' : String(params.value),
      filter: 'agTextColumnFilter',
      sortable: true,
      resizable: true,
      wrapText: true,
    },
    {
      headerName: 'Company Group',
      field: 'type',
      width: 210,
      minWidth: 100,
      valueFormatter: (params) => formatCompanyGroup(params.value),
      cellStyle: { fontSize: '13px', color: '#4f5863' },
      cellClass: 'cert-survey-long-text',
      tooltipValueGetter: (params) => formatCompanyGroup(params.value),
      filter: 'agSetColumnFilter',
      sortable: true,
      resizable: true,
    },
    ...(showVesselColumn ? [{
        headerName: 'Vessel',
        field: 'vessel',
        width: 210,
        minWidth: 120,
        cellStyle: { fontSize: '13px', color: '#4f5863' },
        cellClass: 'cert-survey-long-text',
        tooltipValueGetter: (params: any) => params.value == null ? '' : String(params.value),
        filter: 'agSetColumnFilter',
        sortable: true,
        resizable: true,
      } satisfies ColDef] : []),
    {
      headerName: 'Certificate No.',
      field: 'certificateNumber',
      width: 150,
      cellStyle: { fontSize: '13px', color: '#4f5863' },
      filter: 'agTextColumnFilter',
      sortable: true,
      resizable: true,
      editable: canEditCert,
      cellClass: canEditCert ? 'editable-date-cell' : undefined,
    },
    {
      headerName: 'Issue Date',
      field: 'issueDate',
      width: 120,
      cellStyle: { fontSize: '13px', color: '#4f5863' },
      filter: 'agDateColumnFilter',
      sortable: true,
      resizable: true,
      editable: canEditCert,
      cellEditor: DateCellEditor,
      cellClass: 'editable-date-cell',
      valueSetter: (params: any) => {
        if (params.newValue === params.oldValue) return false;
        if (!isIssueExpiryOrderValid(params.newValue, params.data.expiryDate)) {
          toast({
            title: 'Invalid date',
            description: 'Issue Date cannot be later than Expiry Date.',
            variant: 'destructive',
          });
          return false;
        }
        params.data.issueDate = params.newValue;
        return true;
      },
    },
    {
      headerName: 'Expiry Date',
      field: 'expiryDate',
      width: 120,
      cellStyle: (params: any) => {
        const baseStyle = { fontSize: '13px' };
        if (!params.value) return { ...baseStyle, color: '#4f5863' };
        
        const months: { [key: string]: number } = { 
          'Jan': 0, 'Feb': 1, 'Mar': 2, 'Apr': 3, 'May': 4, 'Jun': 5,
          'Jul': 6, 'Aug': 7, 'Sep': 8, 'Oct': 9, 'Nov': 10, 'Dec': 11 
        };
        const parts = params.value.split(' ');
        if (parts.length !== 3) return { ...baseStyle, color: '#4f5863' };
        
        const day = parseInt(parts[0], 10);
        const month = months[parts[1]];
        const year = parseInt(parts[2], 10);
        if (isNaN(day) || month === undefined || isNaN(year)) return { ...baseStyle, color: '#4f5863' };
        
        const expiryDate = new Date(year, month, day);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        
        const twoMonthsFromNow = new Date(today);
        twoMonthsFromNow.setMonth(twoMonthsFromNow.getMonth() + 2);
        
        if (expiryDate < today) {
          return { ...baseStyle, color: '#dc2626', fontWeight: '600' };
        } else if (expiryDate <= twoMonthsFromNow) {
          return { ...baseStyle, color: '#f59e0b', fontWeight: '600' };
        }
        return { ...baseStyle, color: '#4f5863' };
      },
      filter: 'agDateColumnFilter',
      sortable: true,
      resizable: true,
      editable: canEditCert,
      cellEditor: DateCellEditor,
      cellClass: 'editable-date-cell',
      valueSetter: (params: any) => {
        if (params.newValue === params.oldValue) return false;
        if (!isIssueExpiryOrderValid(params.data.issueDate, params.newValue)) {
          toast({
            title: 'Invalid date',
            description: 'Expiry Date cannot be earlier than Issue Date.',
            variant: 'destructive',
          });
          return false;
        }
        params.data.expiryDate = params.newValue;
        return true;
      },
    },
    {
      headerName: 'Last Annual',
      field: 'lastAnnual',
      width: 120,
      cellStyle: { fontSize: '13px', color: '#4f5863' },
      filter: 'agDateColumnFilter',
      sortable: true,
      resizable: true,
      editable: canEditCert,
      cellEditor: DateCellEditor,
      cellClass: 'editable-date-cell',
      valueSetter: (params: any) => {
        if (params.newValue !== params.oldValue) {
          params.data.lastAnnual = params.newValue;
          return true;
        }
        return false;
      },
    },
    {
      headerName: 'Next Annual',
      field: 'nextAnnual',
      width: 120,
      cellStyle: { fontSize: '13px', color: '#4f5863' },
      filter: 'agDateColumnFilter',
      sortable: true,
      resizable: true,
      editable: canEditCert,
      cellEditor: DateCellEditor,
      cellClass: 'editable-date-cell',
      valueSetter: (params: any) => {
        if (params.newValue !== params.oldValue) {
          params.data.nextAnnual = params.newValue;
          return true;
        }
        return false;
      },
    },
    {
      headerName: 'Last Interm',
      field: 'lastInterm',
      width: 120,
      cellStyle: { fontSize: '13px', color: '#4f5863' },
      filter: 'agDateColumnFilter',
      sortable: true,
      resizable: true,
      editable: canEditCert,
      cellEditor: DateCellEditor,
      cellClass: 'editable-date-cell',
      valueSetter: (params: any) => {
        if (params.newValue !== params.oldValue) {
          params.data.lastInterm = params.newValue;
          return true;
        }
        return false;
      },
    },
    {
      headerName: 'Next Interim',
      field: 'nextInterm',
      width: 120,
      cellStyle: { fontSize: '13px', color: '#4f5863' },
      filter: 'agDateColumnFilter',
      sortable: true,
      resizable: true,
      editable: canEditCert,
      cellEditor: DateCellEditor,
      cellClass: 'editable-date-cell',
      valueSetter: (params: any) => {
        if (params.newValue !== params.oldValue) {
          params.data.nextInterm = params.newValue;
          return true;
        }
        return false;
      },
    },
    {
      headerName: 'Endorsement Date',
      field: 'endorsementDate',
      width: 130,
      cellStyle: { fontSize: '13px', color: '#4f5863' },
      filter: 'agDateColumnFilter',
      sortable: true,
      resizable: true,
      editable: canEditCert,
      cellEditor: DateCellEditor,
      cellClass: 'editable-date-cell',
      valueSetter: (params: any) => {
        if (params.newValue !== params.oldValue) {
          params.data.endorsementDate = params.newValue;
          return true;
        }
        return false;
      },
    },
    {
      headerName: 'Last Edit/ Upload',
      field: 'lastEditUpload',
      width: 110,
      cellStyle: { fontSize: '13px', color: '#888', fontStyle: 'italic' } as any,
      filter: 'agDateColumnFilter',
      sortable: true,
      resizable: true,
    },
    {
      headerName: 'Actions',
      field: 'actions',
      width: 80,
      cellRenderer: ActionsCellRenderer,
      sortable: false,
      filter: false,
      cellClass: 'flex items-center justify-center overflow-visible',
      cellStyle: { overflow: 'visible', paddingRight: '12px' } as any,
      pinned: 'right',
      lockPosition: true,
    },
  ], [canEditCert, formatCompanyGroup, showVesselColumn]);

  const onGridReady = useCallback((params: GridReadyEvent) => {
    setGridApi(params.api);
  }, []);

  const onSortChanged = useCallback((event: any) => {
    const columnState = event.api.getColumnState();
    const sortedColumn = columnState.find((col: any) => col.sort);
    
    if (sortedColumn) {
      const fieldToApiMap: Record<string, string> = {
        'id': 'companyId',
        'certificateName': 'certificateName',
        'type': 'companyGroup',
        'vessel': 'vessel',
        'certificateNumber': 'certificateNumber',
        'issueDate': 'issueDate',
        'expiryDate': 'expiryDate',
        'lastAnnual': 'lastAnnual',
        'nextAnnual': 'nextAnnual',
        'lastInterm': 'lastInterm',
        'nextInterm': 'nextInterm',
        'endorsementDate': 'endorsementDate',
      };
      
      const apiField = fieldToApiMap[sortedColumn.colId] || sortedColumn.colId;
      setSortBy(apiField);
      setSortOrder(sortedColumn.sort === 'desc' ? 'desc' : 'asc');
      setCurrentPage(1);
    } else {
      setSortBy(undefined);
      setSortOrder('asc');
    }
  }, []);

  const gridContext = useMemo(() => ({
    onOpenAttachments: handleOpenAttachments,
    onDateChange: handleDateChange,
  }), [handleOpenAttachments, handleDateChange]);

  const fetchAllCertificates = useCallback(async () => {
    const params = new URLSearchParams();
    params.set('page', '1');
    params.set('limit', '100000');
    if (selectedVesselNames.length === 1) {
      params.set('vesselName', selectedVesselNames[0]);
    } else if (selectedVesselNames.length > 1) {
      params.set('vesselNames', selectedVesselNames.join(','));
    }
    if (sortBy) {
      params.set('sortBy', sortBy);
      params.set('sortOrder', sortOrder);
    }
    const response = await fetch(`/technical/api/certificates?${params.toString()}`);
    if (!response.ok) throw new Error('Failed to fetch certificates for export');
    const result = await response.json();
    let allCerts = result.certificates || [];

    if (selectedVesselNames.length > 1) {
      const normalizedFilterNames = selectedVesselNames.map(n => n.toLowerCase().trim());
      allCerts = allCerts.filter((cert: any) => {
        const certVessel = (cert.vessel || '').toLowerCase().trim();
        return normalizedFilterNames.some((filterName: string) => filterName === certVessel);
      });
    }

    if (dueInFilter !== 'all') {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      allCerts = allCerts.filter((cert: any) => {
        if (!cert.expiryDate) return false;
        const expiryDateStr = parseDisplayDate(cert.expiryDate);
        if (!expiryDateStr) return false;
        const expiryDate = new Date(expiryDateStr);
        expiryDate.setHours(0, 0, 0, 0);
        const isOverdue = expiryDate < today;
        if (dueInFilter === 'overdue') return isOverdue;
        if (isOverdue) return true;
        const monthsAhead = dueInFilter === '3months' ? 3 : dueInFilter === '2months' ? 2 : 1;
        const thresholdDate = new Date(today);
        thresholdDate.setMonth(thresholdDate.getMonth() + monthsAhead);
        return expiryDate <= thresholdDate;
      });
    }

    return allCerts;
  }, [selectedVesselNames, sortBy, sortOrder, dueInFilter]);

  const handleExportPdf = useCallback(async () => {
    const columns: TableColumn[] = [
      { header: 'Company ID', field: 'id', width: 18 },
      { header: 'Name of Certificate', field: 'certificateName', width: 35 },
      { header: 'Company Group', field: 'type', width: 20 },
      { header: 'Vessel', field: 'vessel', width: 22 },
      { header: 'Certificate No.', field: 'certificateNumber', width: 22 },
      { header: 'Issue Date', field: 'issueDate', width: 20 },
      { header: 'Expiry Date', field: 'expiryDate', width: 20 },
      { header: 'Last Annual', field: 'lastAnnual', width: 20 },
      { header: 'Next Annual', field: 'nextAnnual', width: 20 },
      { header: 'Last Interm', field: 'lastInterm', width: 20 },
      { header: 'Next Interim', field: 'nextInterm', width: 20 },
      { header: 'Endorsement Date', field: 'endorsementDate', width: 22 },
      { header: 'Last Edit/ Upload', field: 'lastEditUpload', width: 18 },
    ];

    try {
      const allCerts = await fetchAllCertificates();
      const data = allCerts.map((cert: any) => ({
        id: cert.id || '-',
        certificateName: cert.certificateName || '-',
        type: formatCompanyGroup(cert.type) || '-',
        vessel: cert.vessel || '-',
        certificateNumber: cert.certificateNumber || '-',
        issueDate: cert.issueDate || '-',
        expiryDate: cert.expiryDate || '-',
        lastAnnual: cert.lastAnnual || '-',
        nextAnnual: cert.nextAnnual || '-',
        lastInterm: cert.lastInterm || '-',
        nextInterm: cert.nextInterm || '-',
        endorsementDate: cert.endorsementDate || '-',
        lastEditUpload: cert.lastEditUpload || '-',
      }));

      pdfReportGenerator.generateReport(
        {
          title: 'Certificates',
          subtitle: `Total: ${data.length} certificate${data.length !== 1 ? 's' : ''}`,
          orientation: 'landscape',
        },
        columns,
        data
      );
    } catch (error) {
      toast({ title: 'Export Failed', description: 'Could not fetch all certificates for export.', variant: 'destructive' });
    }
  }, [fetchAllCertificates, formatCompanyGroup, toast]);

  const handleExportCsv = useCallback(async () => {
    try {
      const allCerts = await fetchAllCertificates();
      const headers = ['Company ID', 'Name of Certificate', 'Company Group', 'Vessel', 'Certificate No.', 'Issue Date', 'Expiry Date', 'Last Annual', 'Next Annual', 'Last Interm', 'Next Interim', 'Endorsement Date', 'Last Edit/ Upload'];
      const rows = allCerts.map((cert: any) => [
        cert.id || '', cert.certificateName || '', formatCompanyGroup(cert.type), cert.vessel || '',
        cert.certificateNumber || '',
        cert.issueDate || '', cert.expiryDate || '', cert.lastAnnual || '',
        cert.nextAnnual || '', cert.lastInterm || '', cert.nextInterm || '',
        cert.endorsementDate || '', cert.lastEditUpload || '',
      ]);
      const csvContent = [headers, ...rows].map(row => row.map((cell: string) => `"${(cell || '').replace(/"/g, '""')}"`).join(',')).join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'certificates-export.csv';
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (error) {
      toast({ title: 'Export Failed', description: 'Could not fetch all certificates for CSV export.', variant: 'destructive' });
    }
  }, [fetchAllCertificates, formatCompanyGroup, toast]);

  const handleExportExcel = useCallback(async () => {
    try {
      const allCerts = await fetchAllCertificates();
      const headers = ['Company ID', 'Name of Certificate', 'Company Group', 'Vessel', 'Certificate No.', 'Issue Date', 'Expiry Date', 'Last Annual', 'Next Annual', 'Last Interm', 'Next Interim', 'Endorsement Date', 'Last Edit/ Upload'];
      const rows = allCerts.map((cert: any) => [
        cert.id || '', cert.certificateName || '', formatCompanyGroup(cert.type), cert.vessel || '',
        cert.certificateNumber || '',
        cert.issueDate || '', cert.expiryDate || '', cert.lastAnnual || '',
        cert.nextAnnual || '', cert.lastInterm || '', cert.nextInterm || '',
        cert.endorsementDate || '', cert.lastEditUpload || '',
      ]);
      const csvContent = [headers, ...rows].map(row => row.map((cell: string) => `"${(cell || '').replace(/"/g, '""')}"`).join(',')).join('\n');
      const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'certificates-export.xls';
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (error) {
      toast({ title: 'Export Failed', description: 'Could not fetch all certificates for Excel export.', variant: 'destructive' });
    }
  }, [fetchAllCertificates, formatCompanyGroup, toast]);

  return (
    <div className="h-full flex flex-col bg-gray-50 overflow-hidden">
      <div className="flex items-center justify-between flex-shrink-0 mb-2">
        <h1 className="text-2xl font-bold text-gray-900">Certificates</h1>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="text-xs text-[#8798ad] border-[#e1e8ed]"
            onClick={handleExportPdf}
            data-testid="button-export-certificates-pdf"
          >
            <Download className="h-3.5 w-3.5 mr-1" />
            Export
          </Button>
          <FiltersToggle 
            isOpen={showFilters} 
            onToggle={() => setShowFilters(!showFilters)} 
          />
        </div>
      </div>

      {showFilters && (
        <div className="flex items-center gap-4 px-6 flex-shrink-0">
          {(isClientAdmin || isSailAdmin || isTechSuperintendent) && (
            <VesselFleetGroupFilter
              value={filterValue}
              onChange={handleFilterChange}
            />
          )}
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-gray-500" />
            <Select value={dueInFilter} onValueChange={(value: DueInFilter) => setDueInFilter(value)}>
              <SelectTrigger 
                className="w-[160px] h-8 bg-white border-gray-300 text-sm text-gray-700 shadow-sm hover:bg-gray-50"
                data-testid="select-due-in-filter"
              >
                <SelectValue placeholder="Due in..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" data-testid="option-due-all">All</SelectItem>
                <SelectItem value="3months" data-testid="option-due-3months">Due in 3 months</SelectItem>
                <SelectItem value="2months" data-testid="option-due-2months">Due in 2 months</SelectItem>
                <SelectItem value="1month" data-testid="option-due-1month">Due in 1 month</SelectItem>
                <SelectItem value="overdue" data-testid="option-due-overdue">Overdue</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      <div className="px-6 py-2 flex-1 flex flex-col min-h-0">
        <Card className="border-0 shadow-none bg-[#f7fafc] rounded-lg flex-1 flex flex-col min-h-0">
          <CardContent className="p-2 bg-[#f7fafc] flex-1 flex flex-col min-h-0">
            {isLoadingCertificates ? (
              <div className="flex items-center justify-center h-64">
                <div className="text-gray-500">Loading certificates...</div>
              </div>
            ) : (
              <div className="flex-1 min-h-0" style={{ minHeight: '300px' }}>
                <AgGridTable
                  className="cert-survey-grid"
                  rowData={filteredCertificates}
                  columnDefs={columnDefs}
                  onGridReady={onGridReady}
                  onCellEditingStopped={handleCellEditingStopped}
                  onSortChanged={onSortChanged}
                  context={gridContext}
                  getRowId={(params) => `${params.data.vesselId}::${params.data.masterId}`}
                  autoHeight={false}
                  preserveColumnWidths
                  height="100%"
                  minHeight="300px"
                  width="100%"
                  enableExport={true}
                  enableSideBar={true}
                  enableStatusBar={false}
                  enableRowGrouping={true}
                  enablePivoting={true}
                  enableAdvancedFilter={false}
                  rowSelection={false}
                  theme="alpine"
                  singleClickEdit={true}
                  stopEditingWhenCellsLoseFocus={true}
                  gridOptions={{ domLayout: 'normal', rowHeight: 46 }}
                />
              </div>
            )}
            
            <div className="bg-white border-t border-gray-200 px-4 py-3 flex justify-between items-center flex-shrink-0" style={{ marginTop: '-1px' }}>
              <div className="text-xs font-normal font-['Mulish',Helvetica] text-black">
                {totalCertificates > 0 ? (
                  <>
                    Showing {((currentPage - 1) * pageSize) + 1}-{Math.min(currentPage * pageSize, totalCertificates)} of {totalCertificates}
                  </>
                ) : (
                  <>Rows: {filteredCertificates.length}</>
                )}
              </div>
              
              {/* Pagination Controls */}
              {totalPages > 1 && (
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    data-testid="button-prev-page"
                  >
                    Previous
                  </Button>
                  <span className="text-xs text-gray-600">
                    Page {currentPage} of {totalPages}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    data-testid="button-next-page"
                  >
                    Next
                  </Button>
                </div>
              )}
              
              <div>
                <AgGridTableActions 
                  gridApi={gridApi}
                  exportFilename="certificates-export"
                  showExportButtons={true}
                  showFilterButtons={true}
                  showGroupButtons={true}
                  showSelectionButtons={false}
                  onExportCsv={handleExportCsv}
                  onExportExcel={handleExportExcel}
                />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <FileAttachmentDialog
        open={attachmentSheetOpen}
        onOpenChange={setAttachmentSheetOpen}
        itemName={selectedCertificate?.certificateName || ''}
        attachments={selectedCertificate?.attachments || []}
        onAttachmentsChange={handleAttachmentsChange}
        privateFiles={privateFiles}
        privateQueue={attachmentQueue.current}
      />
    </div>
  );
}
