import React from "react";
import {
  EMPTY_DEPARTMENT_SELECTION,
  getDepartmentItemSelectionValue,
  getDepartmentSelectionValue,
  getDepartmentValueFromSelection,
  includeCurrentDepartmentOption,
  useMasterList,
} from "@/hooks/useDepartments";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Only mounted for Add Job; existing work-order Department fields are unchanged. */
export function AddJobDepartmentSelect({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const { data = [], isLoading, isError, isFetching, refetch } = useMasterList(
    "jobsDepartment",
    { refetchOnMount: "always" },
  );
  // Jobs store the display value, unlike Component departments which store listKey.
  const options = data
    .filter(item => item.isActive && item.listValue !== "")
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map(item => ({ value: item.listValue, label: item.listValue }));
  const unavailable = isLoading || isError || options.length === 0;
  const placeholder = isLoading
    ? "Loading Job Departments..."
    : isError
      ? "Job Departments unavailable"
      : options.length === 0
        ? "No active Job Departments"
        : "Select department";
  const currentIsInactive = !!value && !options.some(option => option.value === value);

  return (
    <>
      <Select
        value={getDepartmentSelectionValue(value, options)}
        onValueChange={selection => {
          const next = getDepartmentValueFromSelection(selection, options);
          if (next !== undefined) onChange(next);
        }}
        disabled={disabled || unavailable || isFetching}
      >
        <SelectTrigger className="text-sm" aria-label="Department" data-testid="WOF.A1.29">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={EMPTY_DEPARTMENT_SELECTION}>{placeholder}</SelectItem>
          {!unavailable && includeCurrentDepartmentOption(options, value).map(option => (
            <SelectItem
              key={getDepartmentItemSelectionValue(option)}
              value={getDepartmentItemSelectionValue(option)}
              disabled={option.currentOnly}
            >
              {option.label}{option.currentOnly ? " (not active)" : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {isError ? (
        <p className="text-xs text-red-600" role="alert">
          Could not load Job Department master values.{" "}
          <button type="button" className="underline" disabled={isFetching} onClick={() => void refetch()}>
            Retry
          </button>
        </p>
      ) : isLoading ? (
        <p className="text-xs text-gray-500" role="status">Loading active Job Department values…</p>
      ) : options.length === 0 ? (
        <p className="text-xs text-amber-700" role="status">
          No active Job Department values are available. Ask an administrator to add or activate a value.
        </p>
      ) : currentIsInactive ? (
        <p className="text-xs text-amber-700">
          The selected Department is no longer active. Select an active value or clear the selection.
        </p>
      ) : null}
    </>
  );
}
