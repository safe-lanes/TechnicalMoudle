import { beforeEach, describe, expect, it, vi } from "vitest";

const storageMocks = vi.hoisted(() => ({
  getMasterLists: vi.fn(),
  getSpares: vi.fn(),
  getComponents: vi.fn(),
  getLocations: vi.fn(),
  getMakerList: vi.fn(),
}));

vi.mock("../../../storage", () => ({
  storage: {
    getMasterLists: storageMocks.getMasterLists,
    getSpares: storageMocks.getSpares,
    getComponents: storageMocks.getComponents,
    getLocations: storageMocks.getLocations,
    getMakerList: storageMocks.getMakerList,
  },
}));

import { validateData } from "../services/validationService";
import {
  assertVesselMasterListSnapshotCurrent,
  loadVesselMasterListSnapshot,
  selectValidatedImportRows,
  validateMasterListField,
} from "../services/vesselMasterListValidation";

const VESSEL_CODE = "VESSEL-A";
const component = {
  id: "component-a",
  cuuid: "component-a",
  componentCode: "COMP-A",
  vesselId: VESSEL_CODE,
  name: "Test pump",
};

function masterItems(listType: string, values: string[], isActive = true) {
  return values.map((listValue, index) => ({
    id: index + 1,
    listType,
    listKey: `KEY-${listValue.toUpperCase()}`,
    listValue,
    displayOrder: index + 1,
    isActive,
    isDeleted: false,
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  storageMocks.getMasterLists.mockImplementation(async (listType: string) => {
    if (listType === "unitOfMeasurement") return masterItems(listType, ["Piece", "Set"]);
    return [];
  });
  storageMocks.getSpares.mockResolvedValue([]);
  storageMocks.getComponents.mockResolvedValue([component]);
  storageMocks.getLocations.mockResolvedValue([]);
  storageMocks.getMakerList.mockResolvedValue([]);
});

describe("vessel Job and Spares Master List validation", () => {
  it("accepts a case/whitespace variant of an active UOM and imports its canonical value", async () => {
    const result = await validateData("spares", [{
      "Part Code": "SP-01",
      "Vessel Code": VESSEL_CODE,
      "Component Code": "COMP-A",
      "Part Name": "Seal kit",
      "UOM": "  pIeCe  ",
      "Is Active": "Yes",
    }], "add", VESSEL_CODE);

    expect(result.summary.errors).toBe(0);
    expect(result.rows[0].status).toBe("warning");
    expect(result.rows[0].normalized.UOM).toBe("Piece");
    expect(storageMocks.getMasterLists).toHaveBeenCalledWith("unitOfMeasurement");
  });

  it("rejects a UOM absent from the active Master List with a row and field error", async () => {
    const result = await validateData("spares", [{
      "Part Code": "SP-02",
      "Vessel Code": VESSEL_CODE,
      "Component Code": "COMP-A",
      "Part Name": "Bearing",
      "Unit Of Measurement": "Kilogram",
      "Is Active": "Yes",
    }], "add", VESSEL_CODE);

    expect(result.summary.errors).toBe(1);
    expect(result.rows[0].errors.join(" ")).toContain("Row 2: Invalid Unit Of Measurement 'Kilogram'");
    expect(result.rows[0].normalized.UOM).toBeUndefined();
  });

  it("rejects non-empty UOM values when the Master List has no active entries but allows blank UOM", async () => {
    storageMocks.getMasterLists.mockResolvedValue(masterItems("unitOfMeasurement", ["Piece"], false));
    const result = await validateData("spares", [
      {
        "Part Code": "SP-03",
        "Vessel Code": VESSEL_CODE,
        "Component Code": "COMP-A",
        "Part Name": "Valve",
        "UOM": "Piece",
        "Is Active": "Yes",
      },
      {
        "Part Code": "SP-04",
        "Vessel Code": VESSEL_CODE,
        "Component Code": "COMP-A",
        "Part Name": "Gasket",
        "UOM": "",
        "Is Active": "Yes",
      },
    ], "add", VESSEL_CODE);

    expect(result.rows[0].status).toBe("error");
    expect(result.rows[0].errors.join(" ")).toContain("there are no active Unit Of Measurement Master List values");
    expect(result.rows[1].errors.join(" ")).not.toContain("UOM");
  });

  it("rejects conflicting values when both supported UOM columns are populated", async () => {
    const result = await validateData("spares", [{
      "Part Code": "SP-05",
      "Vessel Code": VESSEL_CODE,
      "Component Code": "COMP-A",
      "Part Name": "O-ring",
      "UOM": "Piece",
      "Unit Of Measurement": "Set",
      "Is Active": "Yes",
    }], "add", VESSEL_CODE);

    expect(result.rows[0].status).toBe("error");
    expect(result.rows[0].errors.join(" ")).toContain("UOM and Unit Of Measurement values must match");
  });

  it("detects a Master List change between dry run and commit", async () => {
    const dryRunSnapshot = await loadVesselMasterListSnapshot("spares");
    storageMocks.getMasterLists.mockResolvedValue(masterItems("unitOfMeasurement", ["Piece", "Each"]));

    await expect(
      assertVesselMasterListSnapshotCurrent("spares", dryRunSnapshot.fingerprint),
    ).rejects.toThrow("Master List values changed after validation");
  });

  it("fails the dry-run master lookup closed when the Master List cannot be loaded", async () => {
    storageMocks.getMasterLists.mockRejectedValue(new Error("database unavailable"));

    await expect(loadVesselMasterListSnapshot("spares"))
      .rejects.toThrow("Could not load active Master List values for Unit Of Measurement");
  });

  it("selects only the requested valid vessel-import rows by their original row numbers", () => {
    const normalizedRows = [
      { PartCode: "SP-02", __meta: { rowNumber: 3 } },
      { PartCode: "SP-04", __meta: { rowNumber: 5 } },
    ];

    expect(selectValidatedImportRows("spares", normalizedRows, [2, 5])).toEqual([
      { PartCode: "SP-04", __meta: { rowNumber: 5 } },
    ]);
  });

  it("resolves Job values from active display values and rejects inactive values", async () => {
    storageMocks.getMasterLists.mockImplementation(async (listType: string) => {
      if (listType === "taskType") return masterItems(listType, ["Inspection"]);
      if (listType === "jobsDepartment") return masterItems(listType, ["Engine"], false);
      return [];
    });
    const snapshot = await loadVesselMasterListSnapshot("jobs");

    expect(validateMasterListField(" inspection ", "Task Type", "taskType", 2, snapshot))
      .toEqual({ normalized: "Inspection" });
    expect(validateMasterListField("Engine", "Department", "jobsDepartment", 2, snapshot).error)
      .toContain("there are no active Department Master List values");
  });
});
