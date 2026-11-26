import { storage } from "../../../storage";

const MASTER_LIST_TYPES_BY_IMPORT = {
  jobs: ["taskType", "jobsDepartment"],
  spares: ["unitOfMeasurement"],
} as const;

export type VesselMasterListImportType = keyof typeof MASTER_LIST_TYPES_BY_IMPORT;

export interface ActiveMasterListValue {
  listKey: string;
  listValue: string;
  displayOrder: number;
}

export interface VesselMasterListSnapshot {
  valuesByType: Record<string, ActiveMasterListValue[]>;
  fingerprint: string;
}

const MASTER_LIST_FIELD_LABELS: Record<string, string> = {
  taskType: "Task Type",
  jobsDepartment: "Department",
  unitOfMeasurement: "Unit Of Measurement",
};

export class MasterListValuesUnavailableError extends Error {
  constructor(listTypes: string[]) {
    const labels = listTypes.map((type) => MASTER_LIST_FIELD_LABELS[type] || type).join(", ");
    super(`Could not load active Master List values for ${labels}. Retry the dry run.`);
    this.name = "MasterListValuesUnavailableError";
  }
}

export class StaleMasterListValidationError extends Error {
  constructor() {
    super("Master List values changed after validation. Run the dry run again before importing.");
    this.name = "StaleMasterListValidationError";
  }
}

export function isVesselMasterListImportType(type: string): type is VesselMasterListImportType {
  return type === "jobs" || type === "spares";
}

function makeFingerprint(valuesByType: Record<string, ActiveMasterListValue[]>): string {
  const stableValues = Object.fromEntries(
    Object.entries(valuesByType)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([type, values]) => [
        type,
        [...values]
          .map(({ listKey, listValue }) => ({ listKey, listValue }))
          .sort((a, b) => a.listKey.localeCompare(b.listKey) || a.listValue.localeCompare(b.listValue)),
      ]),
  );
  return JSON.stringify(stableValues);
}

export async function loadVesselMasterListSnapshot(
  importType: VesselMasterListImportType,
): Promise<VesselMasterListSnapshot> {
  const listTypes = MASTER_LIST_TYPES_BY_IMPORT[importType];
  try {
    const entries = await Promise.all(listTypes.map((listType) => storage.getMasterLists(listType)));
    const valuesByType = Object.fromEntries(
      listTypes.map((listType, index) => [
        listType,
        (entries[index] || [])
          .filter((item: any) => item?.isActive !== false && item?.isDeleted !== true)
          .map((item: any) => ({
            listKey: String(item?.listKey ?? "").trim(),
            listValue: String(item?.listValue ?? "").trim(),
            displayOrder: Number(item?.displayOrder ?? 0),
          }))
          .filter((item) => item.listKey !== "" && item.listValue !== "")
          .sort((a, b) => a.displayOrder - b.displayOrder || a.listValue.localeCompare(b.listValue)),
      ]),
    ) as Record<string, ActiveMasterListValue[]>;

    return { valuesByType, fingerprint: makeFingerprint(valuesByType) };
  } catch (error) {
    throw new MasterListValuesUnavailableError([...listTypes]);
  }
}

export async function assertVesselMasterListSnapshotCurrent(
  importType: VesselMasterListImportType,
  expectedFingerprint: string | undefined,
): Promise<void> {
  if (!expectedFingerprint) {
    throw new StaleMasterListValidationError();
  }
  const current = await loadVesselMasterListSnapshot(importType);
  if (current.fingerprint !== expectedFingerprint) {
    throw new StaleMasterListValidationError();
  }
}

export function validateMasterListField(
  rawValue: unknown,
  fieldLabel: string,
  listType: string,
  rowNumber: number,
  snapshot: VesselMasterListSnapshot,
): { error?: string; normalized?: string } {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === "") {
    return {};
  }

  const input = String(rawValue).trim();
  const activeValues = snapshot.valuesByType[listType] || [];
  if (activeValues.length === 0) {
    return {
      error: `Row ${rowNumber}: ${fieldLabel} '${input}' cannot be validated because there are no active ${MASTER_LIST_FIELD_LABELS[listType] || listType} Master List values.`,
    };
  }

  const matches = activeValues.filter(
    (item) => item.listValue.toLocaleLowerCase() === input.toLocaleLowerCase(),
  );
  const canonicalValues = Array.from(new Set(matches.map((item) => item.listValue)));
  if (canonicalValues.length === 1) {
    return { normalized: canonicalValues[0] };
  }
  if (canonicalValues.length > 1) {
    return {
      error: `Row ${rowNumber}: ${fieldLabel} '${input}' matches multiple active Master List values and is ambiguous.`,
    };
  }

  return {
    error: `Row ${rowNumber}: Invalid ${fieldLabel} '${input}'. Allowed active Master List values: ${activeValues.map((item) => item.listValue).join(", ")}.`,
  };
}

export function selectValidatedImportRows(
  importType: string,
  normalizedData: any[],
  rowIndices?: number[],
): any[] {
  if (!Array.isArray(rowIndices)) return normalizedData;

  if (isVesselMasterListImportType(importType)) {
    const selectedRows = new Set(rowIndices.map(Number));
    return normalizedData.filter((row) => {
      const rowNumber = Number(row?.__meta?.rowNumber);
      return Number.isFinite(rowNumber) && selectedRows.has(rowNumber);
    });
  }

  // Keep the pre-existing row-selection behavior for all non-target import types.
  return normalizedData.filter((_: any, index: number) => rowIndices.includes(index + 1));
}
