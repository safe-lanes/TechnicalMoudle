import fs from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

// Execute the actual screen expressions, not a copy of the search algorithm.
// Do not import the full screen or initialize auth, queries, or RH mutations.
const path = 'client/src/pages/pms/RunningHours.tsx';
const source = fs.readFileSync(path, 'utf8');
const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function findNodes<T extends ts.Node>(guard: (node: ts.Node) => node is T): T[] {
  const found: T[] = [];
  function visit(node: ts.Node) {
    if (guard(node)) found.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return found;
}
function initializer(name: string): string {
  const declarations = findNodes(ts.isVariableDeclaration).filter(node =>
    node.name.getText(ast) === name || (ts.isObjectBindingPattern(node.name) &&
      node.name.elements.some(element => element.name.getText(ast) === name)));
  if (declarations.length !== 1 || !declarations[0].initializer) {
    throw new Error(`Expected one initialized production declaration for ${name}`);
  }
  return declarations[0].initializer.getText(ast);
}
const footer = findNodes(ts.isConditionalExpression).find(node =>
  node.whenTrue.getText(ast).includes('Showing ${filteredRunningHoursData.length} of'));
if (!footer) throw new Error('Overview footer expression not found');
const overviewGrid = findNodes(ts.isJsxSelfClosingElement).find(node =>
  node.attributes.properties.some(prop => ts.isJsxAttribute(prop) &&
    prop.name.getText(ast) === 'testId' && prop.initializer?.getText(ast) === '"rh-overview-grid"'));
if (!overviewGrid) throw new Error('Overview grid not found');

interface Row {
  id: string; component: string; sfiCode?: string | null; componentCode?: string | null;
  vesselId: string; componentCategory: string; runningHours: string; lastUpdated: string;
  utilizationRate: number; periodRunningHours: number; lastUpdatedBy: string;
}
const row = (id: string, component: string, sfiCode?: string | null, componentCode?: string | null): Row =>
  ({ id, component, sfiCode, componentCode, vesselId: 'fixture-vessel', componentCategory: 'Fixture category',
    runningHours: '120 hrs', lastUpdated: '07-Dec-2026 12:00', utilizationRate: 25,
    periodRunningHours: 60, lastUpdatedBy: 'Fixture operator' });
const rows = [
  row('radar', 'S-Band Radar', '411.001', '411.001'),
  row('radar-two', 'X-Band Radar', '411.002', '411.002'),
  row('distinct', 'Cooling Pump', 'DISPLAY-AB.01', 'INTERNAL-ZX.02'),
  row('leading', 'Zero-prefixed equipment', '001.007', 'CODE-A[1]'),
  row('missing', 'Missing code machinery'),
  row('null', 'Null code machinery', null, null),
  row('empty', 'Empty code machinery', '', ''),
];
const js = ts.transpileModule(`
  const filteredRunningHoursData = ${initializer('filteredRunningHoursData')};
  const filteredHistoryComponents = ${initializer('filteredHistoryComponents')};
  const exportToCSV = ${initializer('exportToCSV')};
  const clearFilters = ${initializer('clearFilters')};
  const footerText = ${footer.getText(ast)};
  const emptyMessage = ${overviewGrid.attributes.properties
    .filter(ts.isJsxAttribute).find(prop => prop.name.getText(ast) === 'noRowsMessage')!
    .initializer!.getText(ast).slice(1, -1)};
  ({ filteredRunningHoursData, filteredHistoryComponents, exportToCSV, clearFilters, footerText, emptyMessage });
`, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;

function execute(searchTerm: string, input: readonly Row[] = rows, isLoadingParents = false) {
  let capturedBlob: Blob | undefined;
  const anchor = { href: '', download: '', click: vi.fn() };
  const spies = {
    fetch: vi.fn(() => { throw new Error('Search must not fetch or write'); }),
    toast: vi.fn(), setSearchTerm: vi.fn(), setPeriodFilter: vi.fn(), setVesselId: vi.fn(),
  };
  const result = runInNewContext(js, {
    runningHoursData: input, searchTerm, historyComponentSearch: searchTerm, isLoadingParents,
    vesselId: 'fixture-vessel', periodLabel: 'Monthly', Date, Blob, ...spies,
    URL: { createObjectURL(blob: Blob) { capturedBlob = blob; return 'blob:fixture'; } },
    document: { createElement(tag: string) { expect(tag).toBe('a'); return anchor; } },
  }) as {
    filteredRunningHoursData: Row[]; filteredHistoryComponents: Row[];
    exportToCSV: () => void; clearFilters: () => void; footerText: string; emptyMessage: string;
  };
  return { ...result, ...spies, anchor, blob: () => capturedBlob };
}
const ids = (values: Row[]) => Array.from(values, row => row.id);

describe('Running Hours Overview actual production search', () => {
  it.each([
    ['Radar', ['radar', 'radar-two']],
    ['rAdAr', ['radar', 'radar-two']],
    ['411.001', ['radar']],
    ['411', ['radar', 'radar-two']],
    ['DISPLAY-AB.01', ['distinct']],
    ['display-ab', ['distinct']],
    ['INTERNAL-ZX.02', ['distinct']],
    ['internal-zx', ['distinct']],
    ['001.007', ['leading']],
    ['A[1]', ['leading']],
    ['411.00.', []],
    ['not-loaded', []],
    ['fixture category', []],
    ['120 hrs', []],
    [' Radar ', []],
    ['411001', []],
  ])('matches literal name/code input %s without changing its meaning', (term, expected) => {
    const result = execute(term);
    expect(ids(result.filteredRunningHoursData)).toEqual(expected);
    expect(result.fetch).not.toHaveBeenCalled();
  });

  it.each(['missing', 'null', 'empty'])('retains name matches with %s optional codes', id => {
    expect(ids(execute(`${id} code machinery`).filteredRunningHoursData)).toEqual([id]);
  });

  it('returns each source row once in source order without mutation, including existing duplicates', () => {
    const frozen = Object.freeze(rows.map(item => Object.freeze({ ...item })));
    const before = JSON.stringify(frozen);
    const result = execute('', frozen);
    expect(ids(result.filteredRunningHoursData)).toEqual(rows.map(row => row.id));
    result.filteredRunningHoursData.forEach((item, index) => expect(item).toBe(frozen[index]));
    expect(JSON.stringify(frozen)).toBe(before);
    // Matching all three fields does not multiply rows; pre-existing duplicates remain.
    const allFields = row('all-fields', 'RADAR 411.001', '411.001', '411.001');
    expect(execute('411.001', [allFields]).filteredRunningHoursData).toHaveLength(1);
    expect(execute('411.001', [allFields, allFields]).filteredRunningHoursData).toHaveLength(2);
  });

  it('searches only the supplied scope and preserves History matching separately', () => {
    expect(execute('411', rows.slice(2)).filteredRunningHoursData).toHaveLength(0);
    expect(execute('display-ab').filteredHistoryComponents).toHaveLength(0);
    expect(ids(execute('internal-zx').filteredHistoryComponents)).toEqual(['distinct']);
    expect(ids(execute('Radar').filteredHistoryComponents)).toEqual(['radar', 'radar-two']);
  });

  it.each([
    ['411.001', 'Showing 1 of 7 components', 'No results found.'],
    ['411', 'Showing 2 of 7 components', 'No results found.'],
    ['not-loaded', 'Showing 0 of 7 components', 'No results found.'],
    ['', 'Showing 7 components', 'No running hours data available'],
  ])('keeps the actual footer and empty-message bindings for %s', (term, count, empty) => {
    const result = execute(term);
    expect(result.footerText).toBe(count);
    expect(result.emptyMessage).toBe(empty);
  });

  it('keeps the initial loading message distinct from successful no-data and search states', () => {
    expect(execute('411', [], true).emptyMessage).toBe('Loading running hours data...');
    expect(execute('', []).footerText).toBe('Showing 0 components');
  });

  it('Clear still resets search and period, not vessel scope, and grid/bulk/query sources stay separate', () => {
    const result = execute('411');
    result.clearFilters();
    expect(result.setSearchTerm).toHaveBeenCalledExactlyOnceWith('');
    expect(result.setPeriodFilter).toHaveBeenCalledExactlyOnceWith(null);
    expect(result.setVesselId).not.toHaveBeenCalled();
    const gridRows = overviewGrid.attributes.properties.filter(ts.isJsxAttribute)
      .find(prop => prop.name.getText(ast) === 'rowData');
    expect(gridRows?.initializer?.getText(ast)).toBe('{filteredRunningHoursData}');
    expect(source).toContain('{runningHoursData.map((item) => {');
    const parentsQuery = initializer('rawRunningHoursData');
    expect(parentsQuery).toContain("queryKey: ['/technical/api/running-hours/parents', rhScopeKey, periodFilter]");
    expect(parentsQuery).toContain("params.append('vesselIds', assignedVesselIds.join(','))");
    expect(parentsQuery).not.toContain('searchTerm');
    expect(result.fetch).not.toHaveBeenCalled();
  });
});

describe('Running Hours actual Overview CSV consumer', () => {
  it.each([
    ['411.001', ['S-Band Radar']],
    ['411', ['S-Band Radar', 'X-Band Radar']],
    ['display-ab', ['Cooling Pump']],
    ['not-loaded', []],
  ])('exports only the same top-bar result for %s with the existing columns and filename', async (term, names) => {
    const result = execute(term);
    result.exportToCSV();
    const blob = result.blob();
    expect(blob?.type).toBe('text/csv;charset=utf-8;');
    const lines = (await blob!.text()).split('\n');
    expect(lines[0]).toBe('Vessel,Component,Component Code,Component Category,Running Hours (cumulative),Last Updated (local),Utilization Rate % (Monthly),Period Running Hours (Monthly),Last Updated By,Notes');
    expect(lines.slice(1)).toEqual(result.filteredRunningHoursData.map(item =>
      ['fixture-vessel', item.component, item.componentCode || '', 'Fixture category', '120',
        '07-Dec-2026 12:00', '25.0%', '60', 'Fixture operator', ''].map(value => `"${value}"`).join(',')));
    expect(result.filteredRunningHoursData.map(row => row.component)).toEqual(names);
    expect(result.anchor.download).toMatch(/^running-hours_\d{8}_\d{4}\.csv$/);
    expect(result.anchor.href).toBe('blob:fixture');
    expect(result.anchor.click).toHaveBeenCalledOnce();
    expect(result.toast).toHaveBeenCalledWith({
      title: 'Export Complete',
      description: `Exported ${names.length} records to ${result.anchor.download}`,
    });
    expect(result.fetch).not.toHaveBeenCalled();
  });
});
