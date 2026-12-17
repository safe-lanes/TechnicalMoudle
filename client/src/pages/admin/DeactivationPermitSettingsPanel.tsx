import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, ArrowDown, Plus, Pencil, Check, X } from "lucide-react";
import {
  useDeactivationPermitSettings,
  DEACTIVATION_PERMIT_SETTINGS_QUERY_KEY,
} from "@/hooks/useDeactivationPermitSettings";

export function DeactivationPermitSettingsPanel({ readOnly }: { readOnly: boolean }) {
  const queryClient = useQueryClient();
  const { data, error } = useDeactivationPermitSettings();

  const [enabledDraft, setEnabledDraft] = useState<boolean | null>(null);
  const [thresholdEnabledDraft, setThresholdEnabledDraft] = useState<boolean | null>(null);
  const [thresholdHoursDraft, setThresholdHoursDraft] = useState<string | null>(null);

  const [newItemText, setNewItemText] = useState("");
  const [editingUuid, setEditingUuid] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [checklistError, setChecklistError] = useState<string | null>(null);

  const effEnabled = enabledDraft ?? data?.enabled ?? false;
  const effThresholdEnabled = thresholdEnabledDraft ?? data?.thresholdEnabled ?? false;
  const effThresholdHours =
    thresholdHoursDraft !== null
      ? thresholdHoursDraft
      : data?.thresholdHours != null
        ? String(data.thresholdHours)
        : "";

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: DEACTIVATION_PERMIT_SETTINGS_QUERY_KEY });
  };

  const saveSettings = useMutation({
    mutationFn: async () => {
      let hoursNum: number | null = null;
      if (effThresholdHours.trim() !== "") {
        hoursNum = Number(effThresholdHours);
        if (!Number.isFinite(hoursNum) || hoursNum <= 0) {
          throw new Error("Threshold hours must be a number greater than 0.");
        }
      }
      if (effThresholdEnabled && (hoursNum === null || hoursNum <= 0)) {
        throw new Error("Enter threshold hours greater than 0 when the threshold is turned on.");
      }
      const res = await fetch("/technical/api/deactivation-permits/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: effEnabled,
          thresholdEnabled: effThresholdEnabled,
          thresholdHours: hoursNum,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body?.error || body?.message || (res.status === 403 ? "You do not have permission to change these settings." : `Save failed (HTTP ${res.status})`));
      }
      return body;
    },
    onSuccess: () => {
      setEnabledDraft(null);
      setThresholdEnabledDraft(null);
      setThresholdHoursDraft(null);
      invalidate();
    },
  });

  const addItem = useMutation({
    mutationFn: async (itemText: string) => {
      const res = await fetch("/technical/api/deactivation-permits/checklist-items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemText }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setNewItemText("");
      setChecklistError(null);
      invalidate();
    },
    onError: (e: Error) => setChecklistError(e.message),
  });

  const updateItem = useMutation({
    mutationFn: async ({ dpcuuid, patch }: { dpcuuid: string; patch: { itemText?: string; isActive?: boolean } }) => {
      const res = await fetch(`/technical/api/deactivation-permits/checklist-items/${encodeURIComponent(dpcuuid)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setEditingUuid(null);
      setEditingText("");
      setChecklistError(null);
      invalidate();
    },
    onError: (e: Error) => setChecklistError(e.message),
  });

  const reorderItems = useMutation({
    mutationFn: async (orderedUuids: string[]) => {
      const res = await fetch("/technical/api/deactivation-permits/checklist-items/reorder", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderedUuids }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || body?.message || `Failed (HTTP ${res.status})`);
      return body;
    },
    onSuccess: () => {
      setChecklistError(null);
      invalidate();
    },
    onError: (e: Error) => setChecklistError(e.message),
  });

  if (error || !data) return null;

  const dirty =
    effEnabled !== data.enabled ||
    effThresholdEnabled !== data.thresholdEnabled ||
    effThresholdHours !== (data.thresholdHours != null ? String(data.thresholdHours) : "");

  const items = data.checklistItems ?? [];

  const moveItem = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const next = items.map((i) => i.dpcuuid);
    const tmp = next[index];
    next[index] = next[target];
    next[target] = tmp;
    reorderItems.mutate(next);
  };

  return (
    <section
      data-testid="deactivation-permit-settings"
      style={{
        margin: "12px 0",
        padding: "14px 16px",
        border: "1px solid #d0d5dd",
        borderRadius: 8,
        background: "#fff",
        fontSize: 13,
      }}
    >
      <h3 style={{ margin: "0 0 10px", fontSize: 14, fontWeight: 600, color: "#1e3a5f" }}>
        Critical Equipment Deactivation Permit settings
      </h3>

      <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <input
          type="checkbox"
          checked={effEnabled}
          disabled={readOnly}
          onChange={(e) => setEnabledDraft(e.target.checked)}
          data-testid="checkbox-deactivation-permit-enabled"
        />
        <span>
          <strong>Enable Critical Equipment Deactivation Permit</strong> (when off, nothing changes on Jobs or Work Orders)
        </span>
      </label>

      <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <input
          type="checkbox"
          checked={effThresholdEnabled}
          disabled={readOnly}
          onChange={(e) => setThresholdEnabledDraft(e.target.checked)}
          data-testid="checkbox-deactivation-threshold-enabled"
        />
        <span>Require a permit only when estimated out-of-service duration exceeds threshold</span>
      </label>

      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, marginLeft: 24 }}>
        <span>Threshold (hours):</span>
        <input
          type="number"
          min="0.01"
          step="0.5"
          value={effThresholdHours}
          disabled={readOnly || !effThresholdEnabled}
          onChange={(e) => setThresholdHoursDraft(e.target.value)}
          placeholder="e.g. 2"
          style={{
            width: 96,
            padding: "3px 6px",
            border: "1px solid #d0d5dd",
            borderRadius: 4,
            background: readOnly || !effThresholdEnabled ? "#f9fafb" : "#fff",
          }}
          data-testid="input-deactivation-threshold-hours"
        />
        <span style={{ color: "#667085", fontSize: 12 }}>
          (Required and must be greater than 0 when threshold is on)
        </span>
      </div>

      {!readOnly && (
        <div style={{ marginBottom: 14 }}>
          <button
            onClick={() => saveSettings.mutate()}
            disabled={!dirty || saveSettings.isPending}
            style={{
              padding: "5px 14px",
              borderRadius: 6,
              border: "1px solid #2e90fa",
              background: dirty ? "#2e90fa" : "#fff",
              color: dirty ? "#fff" : "#667085",
              cursor: dirty ? "pointer" : "not-allowed",
            }}
            data-testid="button-save-deactivation-permit-settings"
          >
            {saveSettings.isPending ? "Saving…" : "Save settings"}
          </button>
          {saveSettings.isError && (
            <span style={{ color: "#b42318", marginLeft: 10 }}>
              {(saveSettings.error as Error).message}
            </span>
          )}
          {saveSettings.isSuccess && !dirty && (
            <span style={{ color: "#067647", marginLeft: 10 }}>Saved.</span>
          )}
        </div>
      )}

      <div style={{ borderTop: "1px solid #eaecf0", paddingTop: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <h4 style={{ margin: 0, fontSize: 13, fontWeight: 600, color: "#1e3a5f" }}>
            Pre-commencement checklist items ({items.filter((i) => i.isActive).length} active)
          </h4>
          {readOnly && (
            <span style={{ fontSize: 12, color: "#667085" }}>Read-only</span>
          )}
        </div>

        {checklistError && (
          <div style={{ color: "#b42318", marginBottom: 8, fontSize: 12 }}>{checklistError}</div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 320, overflowY: "auto" }}>
          {items.map((item, idx) => (
            <div
              key={item.dpcuuid}
              data-testid={`checklist-item-row-${idx + 1}`}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "5px 8px",
                borderRadius: 4,
                border: "1px solid #eaecf0",
                background: item.isActive ? "#fff" : "#f9fafb",
                opacity: item.isActive ? 1 : 0.65,
              }}
            >
              <span style={{ width: 22, color: "#667085", fontSize: 12 }}>{idx + 1}.</span>
              {editingUuid === item.dpcuuid ? (
                <>
                  <input
                    type="text"
                    value={editingText}
                    onChange={(e) => setEditingText(e.target.value)}
                    style={{ flex: 1, padding: "2px 6px", border: "1px solid #2e90fa", borderRadius: 4 }}
                    data-testid="input-edit-checklist-item"
                  />
                  <button
                    type="button"
                    onClick={() => updateItem.mutate({ dpcuuid: item.dpcuuid, patch: { itemText: editingText } })}
                    disabled={!editingText.trim() || updateItem.isPending}
                    title="Save"
                    style={{ padding: 3, border: "none", background: "transparent", cursor: "pointer", color: "#067647" }}
                  >
                    <Check className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => { setEditingUuid(null); setEditingText(""); }}
                    title="Cancel"
                    style={{ padding: 3, border: "none", background: "transparent", cursor: "pointer", color: "#667085" }}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </>
              ) : (
                <>
                  <span style={{ flex: 1, textDecoration: item.isActive ? "none" : "line-through" }}>
                    {item.itemText}
                  </span>
                  {!readOnly && (
                    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      <button
                        type="button"
                        onClick={() => moveItem(idx, -1)}
                        disabled={idx === 0 || reorderItems.isPending}
                        title="Move up"
                        style={{ padding: 2, border: "none", background: "transparent", cursor: idx === 0 ? "not-allowed" : "pointer", color: "#667085" }}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveItem(idx, 1)}
                        disabled={idx === items.length - 1 || reorderItems.isPending}
                        title="Move down"
                        style={{ padding: 2, border: "none", background: "transparent", cursor: idx === items.length - 1 ? "not-allowed" : "pointer", color: "#667085" }}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => { setEditingUuid(item.dpcuuid); setEditingText(item.itemText); }}
                        title="Edit text"
                        style={{ padding: 2, border: "none", background: "transparent", cursor: "pointer", color: "#667085" }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => updateItem.mutate({ dpcuuid: item.dpcuuid, patch: { isActive: !item.isActive } })}
                        disabled={updateItem.isPending}
                        style={{
                          padding: "2px 7px",
                          fontSize: 11,
                          borderRadius: 4,
                          border: "1px solid #d0d5dd",
                          background: item.isActive ? "#fff" : "#ecfdf3",
                          color: item.isActive ? "#475467" : "#067647",
                          cursor: "pointer",
                        }}
                      >
                        {item.isActive ? "Switch off" : "Switch on"}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
        </div>

        {!readOnly && (
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <input
              type="text"
              value={newItemText}
              onChange={(e) => setNewItemText(e.target.value)}
              placeholder="Add new checklist line..."
              style={{ flex: 1, padding: "5px 8px", border: "1px solid #d0d5dd", borderRadius: 4 }}
              data-testid="input-new-checklist-item"
            />
            <button
              type="button"
              onClick={() => newItemText.trim() && addItem.mutate(newItemText.trim())}
              disabled={!newItemText.trim() || addItem.isPending}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "5px 12px",
                borderRadius: 6,
                border: "1px solid #2e90fa",
                background: newItemText.trim() ? "#2e90fa" : "#fff",
                color: newItemText.trim() ? "#fff" : "#667085",
                cursor: newItemText.trim() ? "pointer" : "not-allowed",
              }}
              data-testid="button-add-checklist-item"
            >
              <Plus className="h-3.5 w-3.5" />
              Add item
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
