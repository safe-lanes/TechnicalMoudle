import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

// Render the actual page's tab definitions and callback without mounting its
// unrelated grid, authentication, or data-fetching dependencies.
const source = readFileSync("client/src/pages/pms/WorkOrders.tsx", "utf8");
const ast = ts.createSourceFile("WorkOrders.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let tabsExpression = "";
let tabRenderer = "";
function visit(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === "tabs" && node.initializer) {
    tabsExpression = node.initializer.getText(ast);
  }
  if (ts.isCallExpression(node) && node.expression.getText(ast) === "tabs.map") {
    tabRenderer = node.getText(ast);
  }
  ts.forEachChild(node, visit);
}
visit(ast);
if (!tabsExpression || !tabRenderer) throw new Error("Work Order tab rendering was not found");
const compiled = ts.transpileModule(
  `const tabs = ${tabsExpression}; return ${tabRenderer};`,
  { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020 } },
).outputText;
const renderTabs = new Function("React", "Marker", "statusCounts", "activeTab", "setActiveTab", compiled);
const ids = ["Planned", "Due", "Overdue", "Postponed", "Unplanned", "Pending Approval", "Completed"];

describe("Work Orders status tab badges", () => {
  it.each([
    ["Completed", 17], ["Completed", 0], ["Planned", 17], ["Planned", 0],
  ])("hides Completed's count with active tab %s and count %s", (activeTab, count) => {
    const select = vi.fn();
    const counts = Object.fromEntries(ids.map(id => [id, count]));
    const buttons = renderTabs(React, () => null, counts, activeTab, select) as React.ReactElement<any>[];
    const completed = buttons.find(button => button.key === "Completed")!;
    const markup = renderToStaticMarkup(completed);
    expect(markup).toContain("Completed");
    expect(markup).not.toContain("<span");
    expect(markup).toContain(activeTab === "Completed" ? "bg-[#52baf3]" : "text-gray-700");
    completed.props.onClick();
    expect(select).toHaveBeenCalledWith("Completed");
    for (const button of buttons.filter(button => button.key !== "Completed")) {
      const html = renderToStaticMarkup(button);
      expect(html.includes("<span")).toBe(count > 0);
      if (count > 0) expect(html).toContain(`>${count}</span>`);
    }
    expect(counts.Completed).toBe(count);
  });
});
