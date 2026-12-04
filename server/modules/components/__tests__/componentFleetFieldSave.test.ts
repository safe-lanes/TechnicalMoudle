import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync("client/src/components/ComponentRegisterAddEdit.tsx", "utf8");
const ast = ts.createSourceFile("ComponentRegisterAddEdit.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let saveExpression = "";
function visit(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === "handleSave" && node.initializer) {
    saveExpression = node.initializer.getText(ast);
  }
  ts.forEachChild(node, visit);
}
visit(ast);
if (!saveExpression) throw new Error("Register editor save handler not found");
const compiled = ts.transpileModule(`const save = ${saveExpression};`, {
  compilerOptions: { target: ts.ScriptTarget.ES2020 },
}).outputText;
// Execute the production handler, replacing only its surrounding UI/network
// dependencies. The fake API permits writes only to an isolated fixture record.
const makeSave = new Function("env", `with (env) { ${compiled}; return save; }`);

function fixture(overrides: Record<string, unknown> = {}, initialFleetFields: Record<string, unknown> = {}) {
  const original = {
    id: "fixture-component", cuuid: "fixture-component", vesselId: "fixture-vessel",
    componentCode: "601", componentName: "Fixture Pump", parentComponent: "6",
    fleetEquipmentCode: "OLD-CODE", fleetEquipmentName: "Old Name",
    eqptSystemCategory: "Engine", eqptSystemDept: "Engine", maker: "", makerCode: "",
    runningHours: "", rhCounterType: "NOT_RH_DRIVEN", isActive: "Yes",
    isParent: "No", critical: "No", conditionBased: "No", rotationalItem: "No",
    classItem: "No", currentStamp: "", notes: "Keep these notes", ...initialFleetFields,
  };
  let saved: any = { ...original };
  let readBack: any;
  const env: any = {
    isEditMode: true, isAddingNew: false, componentId: original.id,
    initializedDraftRef: { current: true }, originalIsActiveRef: { current: "Yes" },
    canEditPerm: () => true, canCreatePerm: () => true,
    validateMandatoryFields: () => true, componentData: { ...original, ...overrides },
    makersList: [], makersError: null, vesselId: original.vesselId,
    handleFieldChange: vi.fn(), setIsSaving: vi.fn(), toast: vi.fn(),
    onBack: vi.fn(), navigateToJobAfterSave: { current: false }, setLocation: vi.fn(),
    componentErrorDescription: (error: Error) => error.message,
    console: { log: vi.fn() },
    apiRequest: vi.fn(async (method: string, url: string, payload: any) => {
      if (method !== "PATCH" || url !== `/technical/api/components/${original.id}`) {
        throw new Error("Unexpected fixture request");
      }
      saved = { ...saved, ...payload };
      return { json: async () => ({ ...saved }) };
    }),
    queryClient: { refetchQueries: vi.fn(async ({ predicate }: any) => {
      expect(predicate({ queryKey: [`/technical/api/components/${original.vesselId}`] })).toBe(true);
      expect(predicate({ queryKey: [`/technical/api/components/details/${original.id}`] })).toBe(true);
      expect(predicate({ queryKey: ["/technical/api/jobs"] })).toBe(false);
      readBack = { ...saved };
    }) },
  };
  return { env, original, save: makeSave(env) as () => Promise<void>, read: () => ({ saved, readBack }) };
}

describe("actual Component Register fleet field save", () => {
  it.each([
    { fleetEquipmentCode: "NEW-CODE" },
    { fleetEquipmentName: "New Name" },
    { fleetEquipmentCode: "NEW-CODE", fleetEquipmentName: "New Name" },
    { fleetEquipmentCode: "", fleetEquipmentName: "" },
  ])("persists edits and refreshes detail/list reads: %j", async edits => {
    const { env, original, save, read } = fixture(edits);
    await save();
    const expected = {
      fleetEquipmentCode: ("fleetEquipmentCode" in edits ? edits.fleetEquipmentCode : original.fleetEquipmentCode) || null,
      fleetEquipmentName: ("fleetEquipmentName" in edits ? edits.fleetEquipmentName : original.fleetEquipmentName) || null,
    };
    expect(env.apiRequest).toHaveBeenCalledWith("PATCH", `/technical/api/components/${original.id}`, expect.objectContaining(expected));
    expect(read().saved).toMatchObject(expected);
    expect(read().readBack).toMatchObject(expected);
    expect(read().saved).toMatchObject({
      cuuid: original.cuuid, vesselId: original.vesselId,
      componentCode: original.componentCode, notes: original.notes,
    });
    expect(env.onBack).toHaveBeenCalledOnce();
    expect(env.setIsSaving).toHaveBeenLastCalledWith(false);
    expect(env.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Component Updated" }));
  });

  it("saves initially blank fleet fields", async () => {
    const { env, save, read } = fixture(
      { fleetEquipmentCode: "FIRST", fleetEquipmentName: "First name" },
      { fleetEquipmentCode: null, fleetEquipmentName: null },
    );
    await save();
    expect(env.apiRequest.mock.calls[0][2]).toMatchObject({ fleetEquipmentCode: "FIRST", fleetEquipmentName: "First name" });
    expect(read().readBack).toMatchObject({ fleetEquipmentCode: "FIRST", fleetEquipmentName: "First name" });
  });

  it("reports rejected writes without success or navigation", async () => {
    const { env, save, original, read } = fixture({ fleetEquipmentCode: "NEW" });
    env.apiRequest.mockRejectedValue(new Error("Fixture save rejected"));
    await save();
    expect(read().saved.fleetEquipmentCode).toBe(original.fleetEquipmentCode);
    expect(env.toast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: "Component Save Failed", variant: "destructive" }));
    expect(env.onBack).not.toHaveBeenCalled();
    expect(env.queryClient.refetchQueries).not.toHaveBeenCalled();
    expect(env.setIsSaving).toHaveBeenLastCalledWith(false);
  });

  it("retains edit permission enforcement", async () => {
    const { env, save } = fixture();
    env.canEditPerm = () => false;
    await save();
    expect(env.apiRequest).not.toHaveBeenCalled();
    expect(env.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Component Save Failed" }));
  });
});
