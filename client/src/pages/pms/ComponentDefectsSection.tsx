import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import type { CellStyle, ColDef, ICellRendererParams } from "ag-grid-community";
import { Eye, Pencil, CheckCircle2 } from "lucide-react";
import type { Defect } from "@shared/schema";
import { parseDefectDate } from "@shared/defectStatus";
import WOAgGridTable from "@/components/WOAgGridTable";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { usePermissions } from "@/contexts/PermissionsContext";
import { useUIRole } from "@/contexts/UIRoleContext";
import { findSourceById } from "@/data/defectSources";
import { cn } from "@/lib/utils";

/**
 * Shared AG Grid settings reused by both "D. Jobs" and "G. Defects" on the PMS Components page
 * so row height, header height, theme, font size, and header colour stay identical.
 */
export const COMPONENT_DETAIL_GRID_SETTINGS = {
  domLayout: "autoHeight" as const,
  height: "auto" as const,
  rowHeight: 48,
  headerHeight: 44,
};

export type ComponentDefectStatusLabel =
  | "Open"
  | "Open - Overdue"
  | "Extended"
  | "Awaiting verification"
  | "Closed";

function stripHtmlTags(value: string | null | undefined): string {
  if (!value) return "";
  return String(value).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function formatDateDdMmYyyy(value: string | null | undefined): string {
  const d = parseDefectDate(value);
  if (!d) return "—";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

function getLatestApprovedExtensionDate(defect: Defect): string | null {
  const extensions = Array.isArray((defect as any).targetDateExtensions)
    ? ((defect as any).targetDateExtensions as Array<{ status?: string; newTargetDate?: string }>)
    : [];
  for (let i = extensions.length - 1; i >= 0; i--) {
    const ext = extensions[i];
    if (ext?.status === "Approved" && ext.newTargetDate) {
      return ext.newTargetDate;
    }
  }
  return (defect as any).deferNewTargetDate || null;
}

export function getComponentDefectStatus(
  defect: Defect,
  now: Date = new Date()
): { label: ComponentDefectStatusLabel; isClosed: boolean; isOverdue: boolean; extensionDate: string | null } {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);

  const hasCompletedDate = !!parseDefectDate(defect.dateCompleted);
  const isVerified = defect.verified === true;
  const rawStatus = (defect.status || "").toLowerCase();
  const extensionDate = getLatestApprovedExtensionDate(defect);

  if (isVerified || rawStatus === "cancelled" || (rawStatus === "closed" && !hasCompletedDate)) {
    return { label: "Closed", isClosed: true, isOverdue: false, extensionDate };
  }
  if (hasCompletedDate) {
    return { label: "Awaiting verification", isClosed: false, isOverdue: false, extensionDate };
  }
  const target = parseDefectDate(defect.targetCloseDate);
  if (target && today > target) {
    return { label: "Open - Overdue", isClosed: false, isOverdue: true, extensionDate };
  }
  if (defect.isDeferred === true || !!extensionDate) {
    return { label: "Extended", isClosed: false, isOverdue: false, extensionDate };
  }
  return { label: "Open", isClosed: false, isOverdue: false, extensionDate };
}

export function computeComponentDefectCounts(defects: Defect[]): {
  active: number;
  total: number;
  overdue: number;
} {
  let active = 0;
  let overdue = 0;
  for (const defect of defects) {
    const st = getComponentDefectStatus(defect);
    if (!st.isClosed) active++;
    if (st.isOverdue) overdue++;
  }
  return { active, total: defects.length, overdue };
}

export function useComponentDefects(
  vesselId: string | null | undefined,
  componentId: string | null | undefined,
  enabled: boolean
) {
  return useQuery<Defect[]>({
    queryKey: ["component-defects", vesselId ?? "", componentId ?? ""],
    queryFn: async () => {
      if (!vesselId || !componentId) return [];
      const params = new URLSearchParams({
        vesselId,
        componentId,
        includeClosedDefects: "true",
      });
      const res = await fetch(`/technical/api/defects?${params.toString()}`, {
        credentials: "include",
      });
      if (!res.ok) {
        throw new Error(`Failed to fetch component defects (${res.status})`);
      }
      const data = await res.json();
      return Array.isArray(data) ? data : [];
    },
    enabled: enabled && !!vesselId && !!componentId,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
}

export const ComponentDefectsHeaderBadges: React.FC<{
  defects: Defect[];
  isLoading?: boolean;
}> = ({ defects, isLoading }) => {
  if (isLoading) return null;
  const { active, total, overdue } = computeComponentDefectCounts(defects);
  return (
    <span className="inline-flex items-center gap-1.5 ml-2" data-testid="component-defects-badges">
      <span
        className="px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-700"
        data-testid="badge-defects-active"
      >
        {active} active
      </span>
      <span
        className="px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-700"
        data-testid="badge-defects-total"
      >
        {total} total
      </span>
      {overdue > 0 && (
        <span
          className="px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-700"
          data-testid="badge-defects-overdue"
        >
          {overdue} overdue
        </span>
      )}
    </span>
  );
};

interface ComponentDefectsSectionProps {
  vesselId: string;
  componentId: string;
  componentCode: string;
  defects: Defect[];
  isLoading: boolean;
  error?: unknown;
}

function getSourceDisplay(defect: Defect): string {
  if (defect.source) {
    return findSourceById(defect.source)?.name || defect.source;
  }
  return defect.defectCategory || defect.category || "—";
}

function getRaisedByDisplay(defect: Defect): string {
  return defect.raisedByName || defect.reportedBy || "—";
}

function getRaisedByTooltip(defect: Defect): string {
  const name = defect.raisedByName || defect.reportedBy || "";
  const rank = defect.raisedByRank || "";
  if (name && rank) return `${name} (${rank})`;
  return name || rank || "—";
}

const SINGLE_LINE_CELL_STYLE: CellStyle = {
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const STATUS_BADGE_CLASSES: Record<ComponentDefectStatusLabel, string> = {
  Open: "bg-amber-100 text-amber-800",
  "Open - Overdue": "bg-red-100 text-red-700",
  Extended: "bg-purple-100 text-purple-700",
  "Awaiting verification": "bg-blue-100 text-blue-700",
  Closed: "bg-green-100 text-green-700",
};

const ComponentDefectsSection: React.FC<ComponentDefectsSectionProps> = ({
  vesselId,
  componentId,
  componentCode,
  defects,
  isLoading,
  error,
}) => {
  const [, setLocation] = useLocation();
  const { canEdit: canEditPerm } = usePermissions();
  const { isSailAdmin, isClientAdmin, isTechSuperintendent, isHeadOfDept, isVessel } = useUIRole();

  const canEditDefects =
    (isSailAdmin || isClientAdmin || isTechSuperintendent || isHeadOfDept || isVessel) &&
    canEditPerm("defects-active");

  const sortedDefects = useMemo(() => {
    const copy = [...defects];
    copy.sort((a, b) => {
      const statusA = getComponentDefectStatus(a);
      const statusB = getComponentDefectStatus(b);
      if (statusA.isClosed !== statusB.isClosed) {
        return statusA.isClosed ? 1 : -1;
      }
      const targetA = parseDefectDate(a.targetCloseDate)?.getTime() ?? Number.POSITIVE_INFINITY;
      const targetB = parseDefectDate(b.targetCloseDate)?.getTime() ?? Number.POSITIVE_INFINITY;
      if (targetA !== targetB) {
        return targetA - targetB;
      }
      return String(a.id).localeCompare(String(b.id));
    });
    return copy;
  }, [defects]);

  const buildNavUrl = (mode: "view" | "edit", defectId: string) => {
    const params = new URLSearchParams({
      from: "component",
      vesselId,
      componentId,
    });
    if (componentCode) {
      params.set("componentCode", componentCode);
    }
    return `/defects/${mode}/${encodeURIComponent(defectId)}?${params.toString()}`;
  };

  const columnDefs = useMemo<ColDef[]>(() => {
    const cols: ColDef[] = [
      {
        headerName: "Defect No.",
        field: "id",
        minWidth: 130,
        flex: 0.9,
        cellStyle: SINGLE_LINE_CELL_STYLE,
        tooltipField: "id",
        cellRenderer: ({ data }: ICellRendererParams<Defect>) => {
          if (!data) return null;
          return (
            <button
              type="button"
              onClick={() => setLocation(buildNavUrl("view", data.id))}
              className="text-blue-600 hover:underline font-medium truncate max-w-full text-left"
              data-testid={`link-defect-no-${data.id}`}
            >
              {data.id}
            </button>
          );
        },
      },
      {
        headerName: "Description",
        field: "description",
        minWidth: 220,
        flex: 2,
        cellStyle: SINGLE_LINE_CELL_STYLE,
        tooltipValueGetter: ({ data }) => {
          if (!data) return "";
          const text = stripHtmlTags(data.descriptionText || data.description);
          return data.is_coc ? `${text} [CoC]` : text;
        },
        cellRenderer: ({ data }: ICellRendererParams<Defect>) => {
          if (!data) return null;
          const text = stripHtmlTags(data.descriptionText || data.description) || "—";
          return (
            <div className="flex items-center gap-1.5 min-w-0 w-full overflow-hidden">
              <span className="truncate">{text}</span>
              {data.is_coc && (
                <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-red-100 text-red-700 border border-red-200 leading-none">
                  CoC
                </span>
              )}
            </div>
          );
        },
      },
      {
        headerName: "Source",
        field: "source",
        minWidth: 115,
        flex: 0.85,
        cellStyle: SINGLE_LINE_CELL_STYLE,
        valueGetter: ({ data }) => (data ? getSourceDisplay(data) : ""),
        tooltipValueGetter: ({ data }) => (data ? getSourceDisplay(data) : ""),
      },
      {
        headerName: "Priority",
        field: "priority",
        minWidth: 90,
        flex: 0.65,
        cellStyle: SINGLE_LINE_CELL_STYLE,
        tooltipValueGetter: ({ value }) => value || "—",
        cellRenderer: ({ value }: ICellRendererParams<Defect>) => {
          const priority = String(value || "");
          const cls =
            priority === "High"
              ? "text-red-600 font-medium"
              : priority === "Medium"
              ? "text-amber-600 font-medium"
              : "text-gray-500";
          return <span className={cn("truncate", cls)}>{priority || "—"}</span>;
        },
      },
      {
        headerName: "Status",
        field: "status",
        minWidth: 150,
        flex: 1,
        cellStyle: SINGLE_LINE_CELL_STYLE,
        valueGetter: ({ data }) => (data ? getComponentDefectStatus(data).label : ""),
        tooltipValueGetter: ({ data }) => {
          if (!data) return "";
          const st = getComponentDefectStatus(data);
          if (st.label === "Extended" && st.extensionDate) {
            return `${st.label} (Extended to ${formatDateDdMmYyyy(st.extensionDate)})`;
          }
          return st.label;
        },
        cellRenderer: ({ data }: ICellRendererParams<Defect>) => {
          if (!data) return null;
          const st = getComponentDefectStatus(data);
          return (
            <span
              className={cn(
                "px-2.5 py-0.5 rounded-full text-xs font-medium whitespace-nowrap",
                STATUS_BADGE_CLASSES[st.label]
              )}
            >
              {st.label}
            </span>
          );
        },
      },
      {
        headerName: "Date Observed",
        field: "issueDate",
        minWidth: 115,
        flex: 0.8,
        cellStyle: SINGLE_LINE_CELL_STYLE,
        valueFormatter: ({ value }) => formatDateDdMmYyyy(value),
        tooltipValueGetter: ({ value }) => formatDateDdMmYyyy(value),
      },
      {
        headerName: "Target Date",
        field: "targetCloseDate",
        minWidth: 110,
        flex: 0.8,
        cellStyle: SINGLE_LINE_CELL_STYLE,
        valueFormatter: ({ value }) => formatDateDdMmYyyy(value),
        tooltipValueGetter: ({ value }) => formatDateDdMmYyyy(value),
        cellRenderer: ({ data, value }: ICellRendererParams<Defect>) => {
          if (!data) return null;
          const st = getComponentDefectStatus(data);
          return (
            <span className={cn("truncate", st.isOverdue && "text-red-600 font-medium")}>
              {formatDateDdMmYyyy(value)}
            </span>
          );
        },
      },
      {
        headerName: "Date Closed",
        field: "dateCompleted",
        minWidth: 110,
        flex: 0.8,
        cellStyle: SINGLE_LINE_CELL_STYLE,
        valueGetter: ({ data }) => {
          if (!data) return "—";
          const st = getComponentDefectStatus(data);
          if (!st.isClosed && !data.dateCompleted) return "—";
          return formatDateDdMmYyyy(data.dateCompleted || data.verifiedDate);
        },
        tooltipValueGetter: ({ data }) => {
          if (!data) return "—";
          const st = getComponentDefectStatus(data);
          if (!st.isClosed && !data.dateCompleted) return "—";
          return formatDateDdMmYyyy(data.dateCompleted || data.verifiedDate);
        },
      },
      {
        headerName: "Raised By",
        field: "raisedByName",
        minWidth: 130,
        flex: 0.95,
        cellStyle: SINGLE_LINE_CELL_STYLE,
        valueGetter: ({ data }) => (data ? getRaisedByDisplay(data) : "—"),
        tooltipValueGetter: ({ data }) => (data ? getRaisedByTooltip(data) : "—"),
      },
      {
        headerName: "Actions",
        colId: "actions",
        width: 96,
        minWidth: 96,
        maxWidth: 96,
        sortable: false,
        filter: false,
        resizable: false,
        cellRenderer: ({ data }: ICellRendererParams<Defect>) => {
          if (!data) return null;
          const st = getComponentDefectStatus(data);
          const editDisabled = st.isClosed || !canEditDefects;
          const editTooltip = st.isClosed
            ? "Closed defects cannot be edited"
            : !canEditDefects
            ? "No edit permission"
            : "Edit defect";

          return (
            <div className="flex items-center justify-center gap-1 h-full">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7 text-gray-600 hover:text-blue-600"
                    onClick={() => setLocation(buildNavUrl("view", data.id))}
                    data-testid={`btn-view-defect-${data.id}`}
                    aria-label={`View defect ${data.id}`}
                  >
                    <Eye className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>View defect</p>
                </TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      disabled={editDisabled}
                      className={cn(
                        "h-7 w-7 text-gray-600 hover:text-blue-600",
                        editDisabled && "opacity-40 cursor-not-allowed"
                      )}
                      onClick={() => {
                        if (!editDisabled) {
                          setLocation(buildNavUrl("edit", data.id));
                        }
                      }}
                      data-testid={`btn-edit-defect-${data.id}`}
                      aria-label={`Edit defect ${data.id}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  <p>{editTooltip}</p>
                </TooltipContent>
              </Tooltip>
            </div>
          );
        },
      },
    ];
    return cols.map((col) => ({ ...col, filter: false }));
  }, [canEditDefects, vesselId, componentId, componentCode, setLocation]);

  if (error) {
    return (
      <div className="text-sm text-red-600 py-3" role="alert">
        Failed to load defects for this component.
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="border border-gray-200 rounded-md overflow-hidden" data-testid="component-defects-loading">
        <div className="h-[44px] bg-[#f8fafc] border-b border-gray-200 px-4 flex items-center gap-4">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 flex-1" />
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-4 w-24" />
        </div>
        {[0, 1, 2].map((idx) => (
          <div
            key={idx}
            className="h-[48px] px-4 flex items-center gap-4 border-t border-gray-100 bg-white"
          >
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 flex-1" />
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-5 w-24 rounded-full" />
            <Skeleton className="h-4 w-20" />
          </div>
        ))}
      </div>
    );
  }

  if (sortedDefects.length === 0) {
    return (
      <div
        className="flex items-center gap-2 py-4 px-2 text-sm text-gray-600"
        data-testid="component-defects-empty"
      >
        <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" />
        <span>No defects raised for this component</span>
      </div>
    );
  }

  return (
    <WOAgGridTable
      columnDefs={columnDefs}
      rowData={sortedDefects}
      {...COMPONENT_DETAIL_GRID_SETTINGS}
      tooltipShowDelay={300}
      noRowsMessage="No defects raised for this component"
      testId="component-defects-grid"
      getRowId={({ data }) => data.duuid || data.id}
    />
  );
};

export default ComponentDefectsSection;
