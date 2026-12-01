import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  filterComponentTree,
  getEffectiveComponentDepartment,
  type ComponentTreeFilterNode,
} from '../../../../client/src/lib/componentTreeFilters';

const baseFilters = {
  searchTerm: '',
  criticalFilter: 'all',
  departmentFilter: 'all',
  hideInactive: false,
};

describe('Component department tree filtering', () => {
  it('uses the canonical field and falls back to legacy department fields', () => {
    expect(getEffectiveComponentDepartment({ eqptSystemDept: 'Deck', department: 'Engine' })).toBe('Deck');
    expect(getEffectiveComponentDepartment({ deptCategory: 'Electrical' })).toBe('Electrical');
    expect(getEffectiveComponentDepartment({ department: 'Galley' })).toBe('Galley');
  });

  it('combines department, text, and critical filters while keeping matching ancestors', () => {
    const tree: ComponentTreeFilterNode[] = [{
      code: '6',
      name: 'Machinery',
      children: [
        {
          code: '6.1',
          name: 'Main Engine',
          critical: true,
          eqptSystemDept: 'Engine',
          children: [
            { code: '6.1.1', name: 'Fuel pump', maker: 'Acme', critical: true, department: 'Engine' },
            { code: '6.1.2', name: 'Oil pump', maker: 'Acme', critical: false, eqptSystemDept: 'Engine' },
          ],
        },
        { code: '6.2', name: 'Deck crane', critical: true, eqptSystemDept: 'Deck' },
      ],
    }];

    const result = filterComponentTree(tree, {
      ...baseFilters,
      searchTerm: 'fuel',
      criticalFilter: 'critical',
      departmentFilter: 'Engine',
    });

    expect(result.map(node => node.code)).toEqual(['6']);
    expect(result[0].children?.map(node => node.code)).toEqual(['6.1']);
    expect(result[0].children?.[0].children?.map(node => node.code)).toEqual(['6.1.1']);
  });

  it('keeps legacy stored department values filterable by their exact value', () => {
    const tree: ComponentTreeFilterNode[] = [{
      code: '1',
      name: 'Category',
      children: [
        { code: '1.1', name: 'Legacy component', department: 'Legacy Dept' },
        { code: '1.2', name: 'Other component', eqptSystemDept: 'Engine' },
      ],
    }];

    const result = filterComponentTree(tree, {
      ...baseFilters,
      departmentFilter: 'Legacy Dept',
    });

    expect(result[0].children?.map(node => node.code)).toEqual(['1.1']);
  });

  it('does not include inactive rows for viewers who should not see them', () => {
    const tree: ComponentTreeFilterNode[] = [
      { code: 'A', name: 'Inactive', isActive: false },
      { code: 'B', name: 'Active', isActive: true },
    ];

    expect(filterComponentTree(tree, { ...baseFilters, hideInactive: true }).map(node => node.code)).toEqual(['B']);
  });
});

describe('Component department editor transport', () => {
  it('uses master-list keys as option values and sends the selected key in the existing field', () => {
    for (const file of [
      'client/src/components/AddEditComponentForm.tsx',
      'client/src/components/ComponentRegisterAddEdit.tsx',
    ]) {
      const source = readFileSync(file, 'utf8');
      expect(source).toContain('useDepartmentOptions');
      expect(source).toMatch(/value=\{(?:opt|option)\.value\}/);
      expect(source).toContain('eqptSystemDept: componentData.eqptSystemDept || null');
    }
  });

  it('uses the full component tree for hierarchy editing and reparent comparison', () => {
    const source = readFileSync('client/src/pages/pms/Components.tsx', 'utf8');
    expect(source).toContain('setEditTreeData(deepCloneTree(componentTreeData))');
    expect(source).toContain('collectReparents(editTreeData, componentTreeData)');
  });
});
