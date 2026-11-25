import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  EMPTY_DEPARTMENT_SELECTION,
  getActiveDepartmentOptions,
  getDepartmentListMessage,
  getDepartmentSelectionValue,
  getDepartmentValueFromSelection,
  includeCurrentDepartmentOption,
} from '../../../../client/src/hooks/useDepartments';

const activeOptions = getActiveDepartmentOptions([
  { id: 3, listType: 'department', listKey: 'Deck', listValue: 'Deck Department', displayOrder: 2, isActive: true },
  { id: 1, listType: 'department', listKey: 'Engine', listValue: 'Engine Room', displayOrder: 1, isActive: true },
  { id: 2, listType: 'department', listKey: 'Inactive', listValue: 'Inactive Department', displayOrder: 0, isActive: false },
]);

describe('Component Change Request department dropdown', () => {
  it('shows active Master List values, sorted and mapped from listKey to listValue', () => {
    expect(activeOptions).toEqual([
      { value: 'Engine', label: 'Engine Room' },
      { value: 'Deck', label: 'Deck Department' },
    ]);
  });

  it('keeps a stored value that is not in the active list visible but not selectable', () => {
    const options = includeCurrentDepartmentOption(activeOptions, 'Legacy Department');

    expect(options[0]).toEqual({
      value: 'Legacy Department',
      label: 'Legacy Department',
      currentOnly: true,
    });
    expect(getDepartmentSelectionValue('Legacy Department', activeOptions))
      .toBe('__department_current__:Legacy Department');
    expect(getDepartmentValueFromSelection('__department_current__:Legacy Department', activeOptions))
      .toBeUndefined();
    expect(getDepartmentValueFromSelection('__department_key__:Deck', activeOptions)).toBe('Deck');
    expect(getDepartmentValueFromSelection(EMPTY_DEPARTMENT_SELECTION, activeOptions)).toBe('');
  });

  it('shows a short department-only message for loading, failure, and no active values', () => {
    expect(getDepartmentListMessage(activeOptions, true, null)).toBe('Loading departments...');
    expect(getDepartmentListMessage(activeOptions, false, new Error('offline'))).toBe('Departments unavailable');
    expect(getDepartmentListMessage([], false, null)).toBe('No active departments');
    expect(getDepartmentListMessage(activeOptions, false, null)).toBeNull();
  });

  it('only adds a department proposal from an actual dropdown selection and preserves its payload shape', () => {
    const source = readFileSync('client/src/components/ProposeChanges.tsx', 'utf8');
    const selectionHandler = source.match(
      /const handleDepartmentSelection = \(selection: string\) => \{[\s\S]*?\n  \};/,
    )?.[0];
    const initializationEffect = source.match(
      /\/\/ Initialize from existing proposed changes[\s\S]*?\}, \[existingProposedChanges, existingMovePreview\]\);/,
    )?.[0];

    expect(source).toContain("useDepartmentOptions(targetType === 'component')");
    expect(source).toContain('onValueChange={handleDepartmentSelection}');
    expect(initializationEffect).toContain('setProposedFields(fields)');
    expect(initializationEffect).not.toContain("handleToggleField('deptCategory'");
    expect(selectionHandler).toContain("handleFieldChange('deptCategory', value)");
    expect(selectionHandler).toContain("handleToggleField('deptCategory', true)");
    expect(source).toContain('changes.push({');
    expect(source).toContain('path,');
    expect(source).toContain('label: getFieldLabel(path, targetType)');
    expect(source).toContain('before,');
    expect(source).toContain('after');
    expect(source).not.toContain("onChange={(e) => handleFieldChange('deptCategory', e.target.value)}");
  });

  it('keeps list status local to the department field and retains the empty option', () => {
    const source = readFileSync('client/src/components/ProposeChanges.tsx', 'utf8');
    const hookSource = readFileSync('client/src/hooks/useDepartments.ts', 'utf8');
    const departmentSelect = source.match(
      /<Select\s+value={departmentSelectionValue}[\s\S]*?<\/Select>/,
    )?.[0];

    expect(source).toContain('<SelectItem value={EMPTY_DEPARTMENT_SELECTION}>No department</SelectItem>');
    expect(source).toContain('disabled={option.currentOnly}');
    expect(source).toContain('departmentListMessage &&');
    expect(source).toContain('role="status"');
    expect(source).toContain('departmentsLoading');
    expect(source).toContain('departmentsError,');
    expect(hookSource).toContain('if (isLoading) return "Loading departments..."');
    expect(hookSource).toContain('if (error) return "Departments unavailable"');
    expect(hookSource).toContain('if (options.length === 0) return "No active departments"');
    expect(departmentSelect).toContain("disabled={!proposedFields['deptCategory'] || disabled}");
    expect(departmentSelect).not.toContain('departmentsLoading');
    expect(departmentSelect).not.toContain('departmentsError');
    expect(departmentSelect).not.toContain('departmentOptions.length');
    expect(source).toContain('onClick={handleReviewChanges}');
  });

  it('uses the same Master List dropdown in Components inline modify mode', () => {
    const source = readFileSync('client/src/pages/pms/Components.tsx', 'utf8');
    const componentSection = source.match(
      /const ComponentInformationSection:[\s\S]*?const FleetComponentInformationSection:/,
    )?.[0];
    const departmentField = componentSection?.match(
      /Equipment \/ System Department[\s\S]*?<\/div>\n        <div>\n          <label[^>]*>[\s\S]*?Class Item/,
    )?.[0];

    expect(componentSection).toContain('useDepartmentOptions(isModifyMode)');
    expect(departmentField).toContain('value={departmentSelectionValue}');
    expect(departmentField).toContain('onValueChange={handleDepartmentSelection}');
    expect(departmentField).toContain('<SelectItem value={EMPTY_DEPARTMENT_SELECTION}>No department</SelectItem>');
    expect(departmentField).toContain('disabled={option.currentOnly}');
    expect(departmentField).toContain('{option.label}');
    expect(departmentField).toContain('departmentListMessage &&');
    expect(departmentField).not.toContain('type="text"');
    expect(componentSection).toContain("handleFieldChange('eqptSystemDept', value)");
  });
});
