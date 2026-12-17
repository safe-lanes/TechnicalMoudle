import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useDeactivationPermitSettings } from "@/hooks/useDeactivationPermitSettings";
import {
  isWorkOrderSubmittedForPermitQuestions,
  normalizeDeactivationPermitConfig,
  permitRequirement,
  permitRequirementText,
} from "@shared/deactivationPermit";

interface WorkOrderOutOfServiceQuestionProps {
  workOrderId?: string | null;
  workOrderType: string | null;
  status: string | null;
  deactivationPermitConfig: unknown;
  isUnplannedCreate?: boolean;
  unplannedComponentCritical?: boolean;
  takesOutOfService: string | null;
  estimatedOutOfServiceHours: string | number | null;
  onLocalChange?: (next: { takesOutOfService: string | null; estimatedOutOfServiceHours: string | null }) => void;
}

export function WorkOrderOutOfServiceQuestion({
  workOrderId,
  workOrderType,
  status,
  deactivationPermitConfig,
  isUnplannedCreate = false,
  unplannedComponentCritical = false,
  takesOutOfService,
  estimatedOutOfServiceHours,
  onLocalChange,
}: WorkOrderOutOfServiceQuestionProps) {
  const queryClient = useQueryClient();
  const { data: settings } = useDeactivationPermitSettings();

  const [answer, setAnswer] = useState<string>(takesOutOfService ?? "");
  const [hours, setHours] = useState<string>(
    estimatedOutOfServiceHours != null ? String(estimatedOutOfServiceHours) : "",
  );
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setAnswer(takesOutOfService ?? "");
  }, [takesOutOfService]);

  useEffect(() => {
    setHours(estimatedOutOfServiceHours != null ? String(estimatedOutOfServiceHours) : "");
  }, [estimatedOutOfServiceHours]);

  const patchMutation = useMutation({
    mutationFn: async (payload: { takesOutOfService: string | null; estimatedOutOfServiceHours: string | null }) => {
      if (!workOrderId) return null;
      const res = await fetch(`/technical/api/work-orders/${encodeURIComponent(workOrderId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body?.error || body?.message || `Failed to save (HTTP ${res.status})`);
      }
      return body;
    },
    onSuccess: () => {
      setSaveError(null);
      queryClient.invalidateQueries({ queryKey: ["/technical/api/work-orders"] });
      if (workOrderId) {
        queryClient.invalidateQueries({ queryKey: ["/technical/api/deactivation-permits/work-order", workOrderId] });
      }
    },
    onError: (e: Error) => {
      setSaveError(e.message);
    },
  });

  if (!settings?.enabled) return null;

  const normalizedConfig = isUnplannedCreate
    ? { critical: unplannedComponentCritical, jobSetting: "blank" as const }
    : normalizeDeactivationPermitConfig(deactivationPermitConfig);

  if (!normalizedConfig || !normalizedConfig.critical) return null;

  const isUnplanned = isUnplannedCreate || (workOrderType ?? "").trim().toLowerCase() === "unplanned";
  const showQuestions = isUnplanned || normalizedConfig.jobSetting === "blank";
  const readOnly = !isUnplannedCreate && isWorkOrderSubmittedForPermitQuestions(status);

  const req = permitRequirement(
    {
      deactivationPermitConfig: normalizedConfig,
      workOrderType: isUnplanned ? "Unplanned" : workOrderType,
      takesOutOfService: answer || null,
      estimatedOutOfServiceHours: answer === "yes" && hours.trim() !== "" ? hours.trim() : null,
    },
    {
      enabled: settings.thresholdEnabled,
      hours: settings.thresholdHours,
    },
  );

  const commit = (nextAnswer: string, nextHours: string) => {
    const cleanedAnswer = nextAnswer || null;
    const cleanedHours = cleanedAnswer === "yes" && nextHours.trim() !== "" ? nextHours.trim() : null;
    if (cleanedAnswer === "yes" && cleanedHours !== null) {
      const n = Number(cleanedHours);
      if (!Number.isFinite(n) || n <= 0) {
        setSaveError("Estimated duration (hours) must be greater than 0.");
        return;
      }
    }
    setSaveError(null);
    onLocalChange?.({ takesOutOfService: cleanedAnswer, estimatedOutOfServiceHours: cleanedHours });
    if (!isUnplannedCreate && workOrderId) {
      patchMutation.mutate({ takesOutOfService: cleanedAnswer, estimatedOutOfServiceHours: cleanedHours });
    }
  };

  return (
    <div
      className="mt-4 pt-4 border-t border-gray-200 space-y-3"
      data-testid="wo-deactivation-permit-questions"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className={`inline-flex items-center px-2.5 py-1 rounded text-xs font-medium ${
            req === "required"
              ? "bg-amber-100 text-amber-900 border border-amber-300"
              : req === "ask_crew"
                ? "bg-blue-50 text-blue-800 border border-blue-200"
                : "bg-gray-100 text-gray-700 border border-gray-200"
          }`}
          data-testid="wo-deactivation-permit-status-line"
        >
          {permitRequirementText(req)}
        </span>
        {readOnly && showQuestions && (
          <span className="text-xs text-gray-500">Locked after submission</span>
        )}
      </div>

      {showQuestions && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label className="text-sm text-[#8798ad]">Takes equipment out of service?</Label>
            <Select
              value={answer || "__blank__"}
              disabled={readOnly || patchMutation.isPending}
              onValueChange={(value) => {
                const next = value === "__blank__" ? "" : value;
                const nextH = next === "yes" ? hours : "";
                setAnswer(next);
                setHours(nextH);
                commit(next, nextH);
              }}
            >
              <SelectTrigger className="text-sm" data-testid="select-wo-takes-out-of-service">
                <SelectValue placeholder="Select..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__blank__">Not answered</SelectItem>
                <SelectItem value="yes">Yes</SelectItem>
                <SelectItem value="no">No</SelectItem>
                <SelectItem value="already">Already out of service</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {answer === "yes" && (
            <div className="space-y-1.5">
              <Label className="text-sm text-[#8798ad]">Estimated duration (hours)</Label>
              <Input
                type="number"
                min="0.01"
                step="0.5"
                value={hours}
                disabled={readOnly || patchMutation.isPending}
                onChange={(e) => {
                  setHours(e.target.value);
                  if (isUnplannedCreate) {
                    onLocalChange?.({
                      takesOutOfService: "yes",
                      estimatedOutOfServiceHours: e.target.value.trim() || null,
                    });
                  }
                }}
                onBlur={() => {
                  if (!readOnly) commit(answer, hours);
                }}
                placeholder="e.g. 4"
                className="text-sm"
                data-testid="input-wo-estimated-out-of-service-hours"
              />
            </div>
          )}
        </div>
      )}

      {saveError && (
        <p className="text-xs text-red-600" data-testid="wo-out-of-service-error">
          {saveError}
        </p>
      )}
    </div>
  );
}
