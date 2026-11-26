export interface EquipmentReportConfig {
  slug: string;
  categoryTitle: string;
  categoryDescription: string;
  masterReportId: string;
  scheduleReportId: string;
  masterEndpoint: string;
  scheduleEndpoint: string;
  masterReportName: string;
  scheduleReportName: string;
  masterDescription: string;
  scheduleDescription: string;
  equipmentTypes?: string[];
  masterSummaryFields: { label: string; key: string }[];
  masterSubtitle: (summary: any, count: number) => string;
  noMasterDataMessage: string;
  noMasterListRowText: string;
  searchPlaceholder: string;
  filterMasterListByComponent?: boolean;
}

export const LSA_FFA_REPORT_CONFIG: EquipmentReportConfig = {
  slug: "lsa-ffa",
  categoryTitle: "LSA/FFA Equipment",
  categoryDescription: "2 reports for life-saving and fire-fighting equipment",
  masterReportId: "lsa-ffa-master-list",
  scheduleReportId: "lsa-ffa-maintenance-schedule",
  masterEndpoint: "/technical/api/reports/lsa-ffa-master-list",
  scheduleEndpoint: "/technical/api/reports/lsa-ffa-maintenance-schedule",
  masterReportName: "LSA/FFA Equipment Master List",
  scheduleReportName: "LSA/FFA Maintenance Schedule & Status",
  masterDescription: "Complete inventory of Life-Saving Appliances and Fire-Fighting Appliances with specifications",
  scheduleDescription: "Maintenance tracking for LSA and FFA equipment with due dates, overdue status, last done date, and work order history",
  equipmentTypes: ["LSA", "FFA"],
  masterSummaryFields: [
    { label: "Total LSA", key: "lsaCount" },
    { label: "Total FFA", key: "ffaCount" },
    { label: "Total Combined", key: "total" },
    { label: "Active", key: "activeCount" },
  ],
  masterSubtitle: (summary, count) => `Complete inventory - ${count} components (LSA: ${summary.lsaCount ?? 0}, FFA: ${summary.ffaCount ?? 0})`,
  noMasterDataMessage: "No LSA/FFA data available to export.",
  noMasterListRowText: "No LSA/FFA components found",
  searchPlaceholder: "Search LSA/FFA reports...",
};
