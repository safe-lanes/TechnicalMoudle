import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { transformSync } from "esbuild";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as departments from "@/hooks/useDepartments";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
const { EMPTY_DEPARTMENT_SELECTION } = departments;

const state = { query: {} as any, select: {} as any };
const useMasterList = vi.fn(() => state.query);
const selectPrimitives = {
  Select: (props: any) => {
    state.select = props;
    return React.createElement("div", { "data-disabled": !!props.disabled }, props.children);
  },
  SelectTrigger: (props: any) => React.createElement("button", null, props.children),
  SelectValue: (props: any) => React.createElement("span", null, props.placeholder),
  SelectContent: (props: any) => React.createElement("div", null, props.children),
  SelectItem: (props: any) => React.createElement("option", { value: props.value, disabled: props.disabled }, props.children),
};
// The server test runner preserves JSX; compile only this small UI boundary,
// without changing application TypeScript or global test configuration.
const nativeRequire = createRequire(import.meta.url);
const componentCode = transformSync(readFileSync("client/src/components/pms/AddJobDepartmentSelect.tsx", "utf8"), {
  loader: "tsx", format: "cjs", jsx: "automatic",
}).code;
const componentModule = { exports: {} as any };
new Function("require", "module", "exports", componentCode)((name: string) => {
  if (name === "@/hooks/useDepartments") return { ...departments, useMasterList };
  if (name === "@/components/ui/select") return selectPrimitives;
  return nativeRequire(name);
}, componentModule, componentModule.exports);
const AddJobDepartmentSelect = componentModule.exports.AddJobDepartmentSelect;

const item = (listKey: string, listValue: string, displayOrder: number, isActive = true) =>
  ({ id: displayOrder, listType: "jobsDepartment", listKey, listValue, displayOrder, isActive });
const rows = [
  item("ENG", "Engine Department", 2),
  item("OLD", "Inactive department", 0, false),
  item("DECK", "Deck Department", 1),
];
const draw = (value = "", onChange = vi.fn()) =>
  renderToStaticMarkup(React.createElement(AddJobDepartmentSelect, { value, onChange }));

describe("Add Job Department", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.query = { data: rows, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() };
  });

  it("uses the same master list and refreshes on every mount, even with fresh cached data", () => {
    draw();
    expect(useMasterList).toHaveBeenCalledWith("jobsDepartment", { refetchOnMount: "always" });
  });

  it("sorts active display values without mutating the cached master list or saving listKey", () => {
    const html = draw();
    expect(html.indexOf("Deck Department")).toBeLessThan(html.indexOf("Engine Department"));
    expect(html).not.toContain("Inactive department");
    expect(html).not.toContain('value="ENG"');
    expect(state.query.data).toBe(rows);
    expect(rows[0].listKey).toBe("ENG");
    const onChange = vi.fn();
    draw("", onChange);
    state.select.onValueChange("__department_key__:Engine Department");
    expect(onChange).toHaveBeenCalledWith("Engine Department");
    state.select.onValueChange("__department_key__:Inactive department");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("allows clearing the optional Department, including master values resembling the empty token", () => {
    state.query.data = [...rows, item("TOKEN", EMPTY_DEPARTMENT_SELECTION, 3)];
    const onChange = vi.fn();
    draw("Engine Department", onChange);
    state.select.onValueChange(EMPTY_DEPARTMENT_SELECTION);
    expect(onChange).toHaveBeenLastCalledWith("");
    state.select.onValueChange(`__department_key__:${EMPTY_DEPARTMENT_SELECTION}`);
    expect(onChange).toHaveBeenLastCalledWith(EMPTY_DEPARTMENT_SELECTION);
  });

  it.each([
    [{ data: [], isLoading: true }, "Loading active Job Department"],
    [{ data: [], isLoading: false }, "No active Job Department"],
    [{ data: [item("OFF", "Inactive department", 1, false)] }, "No active Job Department"],
    [{ data: rows, isError: true }, "Could not load Job Department"],
  ])("disables unavailable choices and explains the state: %j", (override, message) => {
    Object.assign(state.query, override);
    const html = draw();
    expect(state.select.disabled).toBeTruthy();
    expect(html).toContain(message);
    expect(html).not.toContain("Engine Department");
    expect(html).not.toContain("Inactive department");
  });

  it("offers retry after a failed load and shows refreshed master values", () => {
    state.query.isError = true;
    const tree = AddJobDepartmentSelect({ value: "", onChange: vi.fn() });
    const message = tree.props.children[1];
    const retryButton = message.props.children.find((child: any) => child?.type === "button");
    retryButton.props.onClick();
    expect(state.query.refetch).toHaveBeenCalledTimes(1);
    state.query = { ...state.query, isError: false, data: [item("NEW", "New department", 1)] };
    const html = draw();
    expect(html).toContain("New department");
    expect(html).not.toContain("Retry");
  });

  it("does not permit selecting a saved value after it becomes inactive", () => {
    const onChange = vi.fn();
    const html = draw("Old department", onChange);
    expect(html).toContain("Old department (not active)");
    state.select.onValueChange("__department_current__:Old department");
    expect(onChange).not.toHaveBeenCalled();
    expect(state.select.value).toBe("__department_current__:Old department");
  });
});

describe("actual Add Job form wiring", () => {
  const source = readFileSync("client/src/pages/pms/WorkOrderFormPage.tsx", "utf8");
  const ast = ts.createSourceFile("form.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let handler = "";
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === "handleSaveNewJob") {
      handler = node.initializer!.getText(ast);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  const compiled = ts.transpileModule(`const save = ${handler}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;

  it.each(["Engine Department", ""])("passes selected Department %j through the real create handler", async department => {
    const env = {
      embedded: false,
      templateData: { woTitle: "Fixture Job", componentCode: "601", componentName: "Fixture Pump",
        woTemplateCode: "FIXTURE-JOB", frequencyValue: "1", maintenanceBasis: "Calendar", department },
      normalizeFrequencyValue: (value: string) => value,
      normalizeOfficeReviewerRoleRuids: () => [],
      mapLastCompletedOnToLastDoneDate: () => null,
      urlParams: new URLSearchParams("componentCuuid=fixture-component"),
      contextVesselId: "fixture-vessel",
      apiRequest: vi.fn(async () => ({ json: async () => ({ id: "fixture-job", department: department || null }) })),
      queryClient: { invalidateQueries: vi.fn() },
      toast: vi.fn(),
      navigate: vi.fn(),
    };
    await new Function("env", `with(env) { ${compiled}; return save(); }`)(env);
    expect(env.apiRequest).toHaveBeenCalledWith("POST", "/technical/api/jobs", expect.objectContaining({
      department: department || null, vesselId: "fixture-vessel", componentId: "fixture-component",
    }));
    expect(env.navigate).toHaveBeenCalledWith("/pms/components");
  });

  it("mounts the dropdown only for Add Job and retains the original input for other work-order modes", () => {
    expect(source).toMatch(/\{isNewJobCreation \? \(\s*<AddJobDepartmentSelect/);
    expect(source).toMatch(/onChange=\{value => handleTemplateChange\('department', value\)\}/);
    expect(source).toMatch(/disabled=\{isPartAReadOnly\}\s*\/>\s*\) : \(\s*<Input\s*value=\{templateData.department\}/);
  });

  it("preserves the saved Department when the Edit Job form loads its context", () => {
    const editSource = readFileSync("client/src/pages/pms/JobsFormPage.tsx", "utf8");
    const editAst = ts.createSourceFile("edit.tsx", editSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let initializer = "";
    const find = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && node.name.getText(editAst) === "newTemplateData") {
        initializer = node.initializer!.getText(editAst);
      }
      ts.forEachChild(node, find);
    };
    find(editAst);
    const code = ts.transpileModule(`const data = ${initializer};`, {
      compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const record = { department: "Engine Department" };
    const reopened = new Function("env", `with(env){${code};return data;}`)({
      templateDataFromContext: record, context: { templateData: record }, effectiveComponentCode: "601",
      frequencyValue: "1", normalizedFrequencyUnit: "Months", intervalRunningHour: "",
      normalizeOfficeReviewerRoleRuids: () => [],
    });
    expect(reopened.department).toBe(record.department);
  });
});

describe("Department query freshness", () => {
  it("refetches fresh cache on reopening and responds to master-list invalidation", async () => {
    const hookSource = readFileSync("client/src/hooks/useDepartments.ts", "utf8");
    const tree = ts.createSourceFile("hook.ts", hookSource, ts.ScriptTarget.Latest, true);
    const declaration = tree.statements.find(node =>
      ts.isFunctionDeclaration(node) && node.name?.text === "useMasterList",
    )!;
    const js = ts.transpileModule(declaration.getText(tree).replace("export ", ""), {
      compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const getOptions = new Function("useQuery", `${js};return useMasterList("jobsDepartment", {refetchOnMount:"always"});`);
    const options = getOptions((config: any) => config);
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 120000, retry: false } } });
    client.setQueryData(options.queryKey, rows);
    let latestRows = [item("NEW", "New department", 1)];
    const fetchStub = vi.fn(async () => ({ ok: true, json: async () => latestRows }));
    vi.stubGlobal("fetch", fetchStub);
    const observer = new QueryObserver(client, options);
    const stop = observer.subscribe(() => {});
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(latestRows));
      expect(fetchStub).toHaveBeenCalledWith("/technical/api/fleet/master-lists?listType=jobsDepartment");
      latestRows = [item("ANOTHER", "Activated department", 1)];
      await client.invalidateQueries({ queryKey: ["/technical/api/fleet/master-lists"], exact: false });
      expect(observer.getCurrentResult().data).toEqual(latestRows);
      expect(fetchStub).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      client.clear();
      vi.unstubAllGlobals();
    }
  });
});
