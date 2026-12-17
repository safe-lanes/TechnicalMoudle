import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import type { DeactivationPermitChecklistItem } from "@shared/schema";

export interface DeactivationPermitSettingsData {
  enabled: boolean;
  thresholdEnabled: boolean;
  thresholdHours: number | null;
  checklistItems: DeactivationPermitChecklistItem[];
}

export const DEACTIVATION_PERMIT_SETTINGS_QUERY_KEY = ["/technical/api/deactivation-permits/settings"] as const;

export function useDeactivationPermitSettings() {
  const { currentUser } = useAuth();
  return useQuery<DeactivationPermitSettingsData>({
    queryKey: DEACTIVATION_PERMIT_SETTINGS_QUERY_KEY,
    enabled: !!currentUser,
    queryFn: async () => {
      const res = await fetch("/technical/api/deactivation-permits/settings");
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return res.json();
    },
    staleTime: 60_000,
    retry: false,
  });
}
