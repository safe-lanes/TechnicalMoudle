import { useState, useEffect, useMemo, useRef } from "react";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft, Wrench, FileText, Download, Loader2, AlertCircle } from "lucide-react";
import { pdfReportGenerator, formatReportDateRange } from "@/lib/pdfReportGenerator";
import { ReportPreviewData } from "@/components/reports/ReportPreviewModal";
import InlineReportPreview from "@/components/reports/InlineReportPreview";
import { useToast } from "@/hooks/use-toast";
import { useVessels } from "@/hooks/useVessels";
import { useVessel } from "@/contexts/VesselContext";
import { useQuery } from "@tanstack/react-query";
import CategoryFilters, { CategoryFilterValues } from "@/components/reports/CategoryFilters";

interface Props {
  onBack: () => void;
  globalFilters?: {
    vessels: string[];
    component: string;
    department?: string;
    dateRange: { from: Date | null; to: Date | null };
  };
  embedded?: boolean;
  selectedReportId?: string | null;
  actionTrigger?: { type: 'pdf' | 'excel'; ts: number } | null;
}

type ComponentJobsBasis = 'all' | 'calendar' | 'rh' | 'dual' | 'critical';
type ComponentJobsEquipmentScope =
  | 'critical-equipment'
  | 'lsa-ffa'
  | 'environmental'
  | 'class-equipment';

interface ComponentJobsReportConfig {
  id: string;
  basis: ComponentJobsBasis;
  equipmentScope?: ComponentJobsEquipmentScope;
  title: string;
  description: string;
  emptyText: string;
}

const REPORT_CONFIGS: Record<string, ComponentJobsReportConfig> = {
  'component-jobs-all': {
    id: 'component-jobs-all',
    basis: 'all',
    title: 'All Component Jobs',
    description: 'All configured maintenance jobs linked to vessel components.',
    emptyText: 'No component jobs found',
  },
  'component-jobs-calendar': {
    id: 'component-jobs-calendar',
    basis: 'calendar',
    title: 'Calendar Based Jobs',
    description: 'Component-linked jobs scheduled on a Calendar maintenance basis.',
    emptyText: 'No calendar-based component jobs found',
  },
  'component-jobs-rh': {
    id: 'component-jobs-rh',
    basis: 'rh',
    title: 'Running Hour Based Jobs',
    description: 'Component-linked jobs scheduled on a Running Hours (RH) maintenance basis.',
    emptyText: 'No running-hour-based component jobs found',
  },
  'component-jobs-dual': {
    id: 'component-jobs-dual',
    basis: 'dual',
    title: 'Dual Frequency Jobs',
    description: 'Component-linked jobs scheduled on a Dual Frequency maintenance basis.',
    emptyText: 'No dual-frequency component jobs found',
  },
  'component-jobs-critical': {
    id: 'component-jobs-critical',
    basis: 'critical',
    title: 'Critical Jobs',
    description: 'Component-linked maintenance jobs marked as critical.',
    emptyText: 'No critical component jobs found',
  },
  'critical-equipment-jobs': {
    id: 'critical-equipment-jobs',
    basis: 'all',
    equipmentScope: 'critical-equipment',
    title: 'Critical Equipment Jobs',
    description: 'Configured maintenance jobs linked to critical vessel components.',
    emptyText: 'No critical equipment jobs found',
  },
  'lsa-ffa-equipment-jobs': {
    id: 'lsa-ffa-equipment-jobs',
    basis: 'all',
    equipmentScope: 'lsa-ffa',
    title: 'LSA/FFA Equipment Jobs',
    description: 'Configured maintenance jobs linked to LSA and FFA equipment components.',
    emptyText: 'No LSA/FFA equipment jobs found',
  },
  'environmental-equipment-jobs': {
    id: 'environmental-equipment-jobs',
    basis: 'all',
    equipmentScope: 'environmental',
    title: 'Environmental Equipment Jobs',
    description: 'Configured maintenance jobs linked to Environmental equipment components.',
    emptyText: 'No environmental equipment jobs found',
  },
  'class-equipment-jobs': {
    id: 'class-equipment-jobs',
    basis: 'all',
    equipmentScope: 'class-equipment',
    title: 'Class Equipment Jobs',
    description: 'Configured maintenance jobs linked to Class Item vessel components.',
    emptyText: 'No class equipment jobs found',
  },
};

const fmtDateParam = (d: Date | null | undefined) => {
  if (!d) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
};

const ComponentJobsReports: React.FC<Props> = ({
  onBack,
  globalFilters,
  embedded,
  selectedReportId,
  actionTrigger,
}) => {
  const activeConfig =
    (selectedReportId && REPORT_CONFIGS[selectedReportId]) || REPORT_CONFIGS['component-jobs-all'];

  const [categoryFilters, setCategoryFilters] = useState<CategoryFilterValues>({
    searchQuery: "",
    vessel: globalFilters?.vessels?.length === 1 ? globalFilters.vessels[0] : "all",
    dateRange: globalFilters?.dateRange || { from: null, to: null },
  });
  const [globalVessels, setGlobalVessels] = useState<string[]>(globalFilters?.vessels || []);
  const [globalComponent, setGlobalComponent] = useState<string>(globalFilters?.component || "");
  const [globalDepartment, setGlobalDepartment] = useState<string>(globalFilters?.department || "");
  const [generatingReports, setGeneratingReports] = useState<Set<string>>(new Set());
  const lastActionTsRef = useRef<number | null>(null);

  const { toast } = useToast();
  const { data: vessels = [] } = useVessels();
  const { vesselId: contextVesselId } = useVessel();

  useEffect(() => {
    if (globalFilters?.vessels) {
      setGlobalVessels(globalFilters.vessels);
      const v = globalFilters.vessels.length === 1 ? globalFilters.vessels[0] : "all";
      setCategoryFilters((prev) => ({ ...prev, vessel: v }));
    }
  }, [globalFilters?.vessels]);

  useEffect(() => {
    if (globalFilters?.dateRange) {
      setCategoryFilters((prev) => ({ ...prev, dateRange: globalFilters.dateRange }));
    }
  }, [globalFilters?.dateRange]);

  useEffect(() => {
    if (globalFilters) setGlobalComponent(globalFilters.component || "");
  }, [globalFilters?.component]);

  useEffect(() => {
    if (globalFilters) setGlobalDepartment(globalFilters.department || "");
  }, [globalFilters?.department]);

  const dateFrom = globalFilters?.dateRange?.from || null;
  const dateTo = globalFilters?.dateRange?.to || null;

  const effectiveVesselId =
    globalFilters?.vessels !== undefined
      ? globalFilters.vessels.length === 1
        ? globalFilters.vessels[0]
        : 'all'
      : categoryFilters.vessel === 'all'
        ? 'all'
        : categoryFilters.vessel || contextVesselId;

  const isMultiVessel = effectiveVesselId === 'all';

  const buildParams = (
    config: Pick<ComponentJobsReportConfig, 'basis' | 'equipmentScope'>,
    extra?: Record<string, string>,
  ) => {
    const p = new URLSearchParams();
    p.set('vesselId', effectiveVesselId || 'all');
    p.set('basis', config.basis);
    if (config.equipmentScope) p.set('equipmentScope', config.equipmentScope);
    if (isMultiVessel && globalVessels.length > 0) p.set('vesselIds', globalVessels.join(','));
    if (globalComponent) p.set('search', globalComponent);
    if (globalDepartment) p.set('department', globalDepartment);
    const f = fmtDateParam(dateFrom);
    if (f) p.set('dateFrom', f);
    const t = fmtDateParam(dateTo);
    if (t) p.set('dateTo', t);
    if (extra) {
      for (const k of Object.keys(extra)) p.set(k, extra[k]);
    }
    return p;
  };

  const { data: jobsData, isLoading, isFetching, isError, error } = useQuery<any>({
    queryKey: [
      '/technical/api/reports/component-jobs',
      activeConfig.basis,
      activeConfig.equipmentScope || '',
      effectiveVesselId,
      globalComponent,
      globalDepartment,
      globalVessels.join(','),
      fmtDateParam(dateFrom),
      fmtDateParam(dateTo),
    ],
    queryFn: async () => {
      const res = await fetch(
        `/technical/api/reports/component-jobs?${buildParams(activeConfig)}`,
        { credentials: 'include' },
      );
      if (!res.ok) throw new Error(`Failed to fetch component jobs report (status ${res.status})`);
      return res.json();
    },
  });

  const buildPreviewData = (config: ComponentJobsReportConfig, payload: any): ReportPreviewData | null => {
    if (!payload) return null;
    const vesselName =
      effectiveVesselId === 'all'
        ? 'All Vessels'
        : vessels.find((v) => v.id === effectiveVesselId)?.name || effectiveVesselId || 'Unknown Vessel';
    const rows = payload.rows || [];
    const summary = payload.summary || {};

    const isRhReport = config.basis === 'rh';

    const columns = [
      // Default visible columns (9 core columns)
      { header: 'SL No', field: 'sno', width: 7, gridWidth: 68, minWidth: 60 },
      { header: 'Component Code', field: 'componentCode', width: 14, gridWidth: 145, minWidth: 120 },
      { header: 'Component Name', field: 'componentName', width: 26, minWidth: 210, flex: 1.3 },
      { header: 'Job Code', field: 'jobCode', width: 15, gridWidth: 125, minWidth: 110 },
      { header: 'Job Title', field: 'jobTitle', width: 30, minWidth: 250, flex: 1.7 },
      { header: 'Task Type', field: 'taskType', width: 13, gridWidth: 115, minWidth: 100 },
      { header: 'Frequency', field: 'frequency', width: 16, gridWidth: 120, minWidth: 100 },
      { header: 'Assigned To', field: 'assignedTo', width: 15, gridWidth: 135, minWidth: 115 },
      isRhReport
        ? { header: 'Last Done Hour', field: 'lastDoneRH', width: 14, gridWidth: 140, minWidth: 120 }
        : { header: 'Last Done Date', field: 'lastDoneDate', width: 14, gridWidth: 140, minWidth: 120 },
      // Optional columns (hidden by default; toggleable via AG Grid column control)
      ...(isMultiVessel ? [{ header: 'Vessel', field: 'vesselName', width: 18, gridWidth: 160, hide: true }] : []),
      { header: 'Department', field: 'department', width: 13, gridWidth: 130, hide: true },
      { header: 'Maintenance Basis', field: 'maintenanceBasis', width: 15, gridWidth: 150, hide: true },
      { header: 'Calendar Frequency', field: 'calendarFrequency', width: 15, gridWidth: 150, hide: true },
      { header: 'RH Interval', field: 'rhInterval', width: 13, gridWidth: 125, hide: true },
      { header: 'Approver', field: 'approver', width: 15, gridWidth: 140, hide: true },
      { header: 'Job Priority', field: 'jobPriority', width: 11, gridWidth: 120, hide: true },
      { header: 'Criticality', field: 'criticality', width: 10, gridWidth: 110, hide: true },
      { header: 'Class Related', field: 'classRelated', width: 11, gridWidth: 125, hide: true },
      isRhReport
        ? { header: 'Last Done Date', field: 'lastDoneDate', width: 14, gridWidth: 140, hide: true }
        : { header: 'Last Done Hour', field: 'lastDoneRH', width: 13, gridWidth: 130, hide: true },
      { header: 'Next Due Date', field: 'nextDueDate', width: 13, gridWidth: 135, hide: true },
      { header: 'Next Due RH', field: 'nextDueRH', width: 13, gridWidth: 130, hide: true },
      { header: 'Job Status', field: 'status', width: 11, gridWidth: 115, hide: true },
    ];

    const emptyRow = {
      sno: '-',
      vesselName: '-',
      componentCode: '-',
      componentName: '-',
      jobCode: '-',
      jobTitle: config.emptyText,
      department: '-',
      taskType: '-',
      maintenanceBasis: '-',
      frequency: '-',
      calendarFrequency: '-',
      rhInterval: '-',
      assignedTo: '-',
      approver: '-',
      jobPriority: '-',
      criticality: '-',
      classRelated: '-',
      lastDoneDate: '-',
      lastDoneRH: '-',
      nextDueDate: '-',
      nextDueRH: '-',
      status: '-',
    };

    const finalData = rows.length > 0 ? rows : [emptyRow];

    const summaryCards =
      config.basis === 'all' || config.basis === 'critical'
        ? [
            { label: 'Total Jobs', value: summary.total ?? rows.length },
            { label: 'Active', value: summary.active ?? 0 },
            { label: 'Inactive', value: summary.inactive ?? 0 },
            { label: 'Calendar', value: summary.calendar ?? 0 },
            { label: 'Running Hours', value: summary.runningHours ?? 0 },
            { label: 'Dual Frequency', value: summary.dualFrequency ?? 0 },
          ]
        : [
            { label: 'Total Jobs', value: summary.total ?? rows.length },
            { label: 'Active', value: summary.active ?? 0 },
            { label: 'Inactive', value: summary.inactive ?? 0 },
          ];

    return {
      reportId: config.id,
      title: config.title,
      subtitle: `${rows.length} component job${rows.length === 1 ? '' : 's'}`,
      vessel: vesselName,
      dateRange: formatReportDateRange(categoryFilters.dateRange?.from, categoryFilters.dateRange?.to),
      columns,
      data: finalData,
      summary: summaryCards,
    };
  };

  const previewData = useMemo(
    () => (embedded ? buildPreviewData(activeConfig, jobsData) : null),
    [embedded, activeConfig, jobsData, effectiveVesselId, vessels, categoryFilters.dateRange, isMultiVessel],
  );

  const handleExcelExport = async (config: ComponentJobsReportConfig) => {
    const response = await fetch(
      `/technical/api/reports/component-jobs?${buildParams(config, { format: 'excel' })}`,
      { credentials: 'include' },
    );
    if (!response.ok) throw new Error('Export failed');
    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const disposition = response.headers.get('Content-Disposition');
    const filenameMatch = disposition?.match(/filename="(.+)"/);
    a.download = filenameMatch ? filenameMatch[1] : `${config.id}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  };

  const handlePdfExport = async (config: ComponentJobsReportConfig) => {
    let payload = config.id === activeConfig.id ? jobsData : null;
    if (!payload) {
      const res = await fetch(
        `/technical/api/reports/component-jobs?${buildParams(config)}`,
        { credentials: 'include' },
      );
      if (!res.ok) throw new Error(`Failed to fetch ${config.title}`);
      payload = await res.json();
    }
    const data = buildPreviewData(config, payload);
    if (!data) {
      toast({ title: "No Data", description: "No component jobs data available.", variant: "destructive" });
      return;
    }
    pdfReportGenerator.generateReport(
      {
        title: data.title,
        subtitle: data.subtitle,
        vessel: data.vessel,
        orientation: 'landscape',
        dateRange: data.dateRange,
      },
      data.columns.filter((c) => !c.hide),
      data.data,
    );
  };

  const handleGenerateReport = async (
    config: ComponentJobsReportConfig,
    reportFormat: 'PDF' | 'Excel',
  ) => {
    const reportKey = `${config.id}-${reportFormat}`;
    if (generatingReports.has(reportKey)) return;
    try {
      setGeneratingReports((prev) => new Set(prev).add(reportKey));
      toast({ title: "Generating Report", description: `Creating ${reportFormat} report...` });
      if (reportFormat === 'PDF') await handlePdfExport(config);
      else await handleExcelExport(config);
      toast({ title: "Report Generated", description: `${reportFormat} report downloaded successfully!` });
    } catch (err: any) {
      toast({
        title: "Generation Failed",
        description: err.message || `Failed to generate ${reportFormat} report.`,
        variant: "destructive",
      });
    } finally {
      setGeneratingReports((prev) => {
        const n = new Set(prev);
        n.delete(reportKey);
        return n;
      });
    }
  };

  useEffect(() => {
    if (!actionTrigger || !embedded || !selectedReportId) return;
    if (lastActionTsRef.current === actionTrigger.ts) return;
    lastActionTsRef.current = actionTrigger.ts;
    if (actionTrigger.type === 'pdf') handleGenerateReport(activeConfig, 'PDF');
    else if (actionTrigger.type === 'excel') handleGenerateReport(activeConfig, 'Excel');
  }, [actionTrigger, embedded, selectedReportId, activeConfig.id]);

  if (embedded) {
    return (
      <div className="w-full" data-testid={`embedded-${activeConfig.id}`}>
        {isError ? (
          <div
            className="flex flex-col items-center justify-center py-16 text-sm text-red-600"
            data-testid={`error-${activeConfig.id}`}
          >
            <AlertCircle className="h-6 w-6 mb-2" />
            <div>Failed to load {activeConfig.title}.</div>
            <div className="text-xs text-gray-500 mt-1">
              {(error as any)?.message || 'Please try again.'}
            </div>
          </div>
        ) : isLoading || (isFetching && !previewData) ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-6 w-6 animate-spin text-gray-500" />
            <span className="ml-2 text-sm text-gray-500">Loading {activeConfig.title}…</span>
          </div>
        ) : previewData ? (
          <InlineReportPreview
            key={activeConfig.id}
            reportData={{ ...previewData, reportId: previewData.reportId ?? activeConfig.id }}
            embedded={embedded}
          />
        ) : (
          <div className="text-center py-16 text-sm text-gray-500">No data to display.</div>
        )}
      </div>
    );
  }

  return (
    <div className="container mx-auto p-6 space-y-6" data-testid="page-component-jobs-reports">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack} data-testid="button-back-component-jobs">
            <ArrowLeft className="h-4 w-4 mr-1" /> Back
          </Button>
          <div>
            <h1 className="text-2xl font-semibold">Component Jobs</h1>
            <p className="text-sm text-gray-500">
              Configured maintenance jobs linked to vessel components, grouped by maintenance basis and criticality.
            </p>
          </div>
        </div>
      </div>

      <CategoryFilters filters={categoryFilters} onFiltersChange={setCategoryFilters} />

      <div className="space-y-4">
        {Object.values(REPORT_CONFIGS)
          .filter((config) => !config.equipmentScope)
          .map((config) => (
          <Card key={config.id} data-testid={`card-report-${config.id}`}>
            <CardHeader>
              <div className="flex items-start justify-between">
                <div className="flex items-start gap-3">
                  <Wrench className="h-5 w-5 text-blue-600 mt-1" />
                  <div>
                    <CardTitle className="text-base">{config.title}</CardTitle>
                    <CardDescription className="mt-1">{config.description}</CardDescription>
                    <div className="flex gap-2 mt-2">
                      <Badge variant="outline">On-demand</Badge>
                      <Badge variant="outline">Job Import Template Excel</Badge>
                    </div>
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleGenerateReport(config, 'PDF')}
                    disabled={isFetching || generatingReports.has(`${config.id}-PDF`)}
                    data-testid={`button-pdf-${config.id}`}
                  >
                    <FileText className="h-4 w-4 mr-1" /> PDF
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleGenerateReport(config, 'Excel')}
                    disabled={isFetching || generatingReports.has(`${config.id}-Excel`)}
                    data-testid={`button-excel-${config.id}`}
                  >
                    <Download className="h-4 w-4 mr-1" /> Excel
                  </Button>
                </div>
              </div>
            </CardHeader>
          </Card>
        ))}
      </div>
    </div>
  );
};

export default ComponentJobsReports;
