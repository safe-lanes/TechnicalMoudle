import LsaFfaReports, { type EquipmentReportPageProps } from "./LsaFfaReports";
import type { EquipmentReportConfig } from "./equipmentReportConfigs";

const ENVIRONMENTAL_REPORT_CONFIG: EquipmentReportConfig = {
  slug: "environmental-equipment",
  categoryTitle: "Environmental Equipment",
  categoryDescription: "Reports for equipment assigned to the Environmental department",
  masterReportId: "environmental-equipment-master-list",
  scheduleReportId: "environmental-equipment-maintenance-schedule",
  masterEndpoint: "/technical/api/reports/environmental-equipment-master-list",
  scheduleEndpoint: "/technical/api/reports/environmental-equipment-maintenance-schedule",
  masterReportName: "Environmental Equipment Master List",
  scheduleReportName: "Environmental Equipment Maintenance Schedule & Status",
  masterDescription: "Inventory of components assigned to the Environmental department",
  scheduleDescription: "Maintenance due dates, status, completion history and work orders for Environmental equipment",
  masterSummaryFields: [
    { label: "Environmental Components", key: "environmentalCount" },
    { label: "Total Components", key: "total" },
    { label: "Active", key: "activeCount" },
  ],
  masterSubtitle: (summary, count) => `Environmental equipment inventory - ${count} components (${summary.activeCount ?? 0} active)`,
  noMasterDataMessage: "No Environmental equipment data available to export.",
  noMasterListRowText: "No Environmental components found",
  searchPlaceholder: "Search Environmental Equipment reports...",
  filterMasterListByComponent: true,
};

const EnvironmentalEquipmentReports: React.FC<EquipmentReportPageProps> = (props) => (
  <LsaFfaReports {...props} reportConfig={ENVIRONMENTAL_REPORT_CONFIG} />
);

export default EnvironmentalEquipmentReports;
