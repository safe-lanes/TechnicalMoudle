import type { RankApiRow } from "@/hooks/useRanks";

export const WORK_ORDERS_RANK_OVERRIDE_KEY = "workOrdersRankOverride";
export const LEGACY_WORK_ORDERS_RANK_KEY = "workOrdersRank";

export interface StoredRankOverride {
  accountKey: string;
  value: string;
}

export interface RankFilterUser {
  userType?: "Office" | "Ship";
  rank_name?: string | null;
  rankId?: string | null;
}

export interface ResolvedWorkOrderRankFilter {
  selectedRank: string;
  isReady: boolean;
  needsRankIdLookup: boolean;
}

export function readWorkOrdersRankOverride(accountKey: string): StoredRankOverride | null {
  if (!accountKey) return null;
  try {
    const raw = sessionStorage.getItem(WORK_ORDERS_RANK_OVERRIDE_KEY);
    if (raw == null) return null;
    const parsed = JSON.parse(raw) as Partial<StoredRankOverride> | null;
    if (
      parsed &&
      typeof parsed.accountKey === "string" &&
      typeof parsed.value === "string" &&
      parsed.accountKey === accountKey
    ) {
      return { accountKey: parsed.accountKey, value: parsed.value };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeWorkOrdersRankOverride(override: StoredRankOverride): void {
  try {
    sessionStorage.setItem(WORK_ORDERS_RANK_OVERRIDE_KEY, JSON.stringify(override));
    sessionStorage.removeItem(LEGACY_WORK_ORDERS_RANK_KEY);
  } catch {
    // Ignore storage errors in private/restricted browser modes
  }
}

export function clearWorkOrdersRankFilterState(): void {
  try {
    sessionStorage.removeItem(WORK_ORDERS_RANK_OVERRIDE_KEY);
    sessionStorage.removeItem(LEGACY_WORK_ORDERS_RANK_KEY);
  } catch {
    // Ignore storage errors in private/restricted browser modes
  }
}

export function resolveRankNameById(
  rows: readonly RankApiRow[] | null | undefined,
  rankId?: string | null,
): string | null {
  const target = typeof rankId === "string" ? rankId.trim() : "";
  if (!target || !Array.isArray(rows) || rows.length === 0) return null;

  const activeRows = rows.filter(
    (r) => !(r.isDeleted ?? r.is_deleted) && typeof r.name === "string" && r.name.trim().length > 0,
  );

  const byRankId = activeRows.find(
    (r) => r.rankId?.trim() === target || r.rank_id?.trim() === target,
  );
  if (byRankId) return byRankId.name.trim();

  const byNumericId = activeRows.find((r) => r.id != null && String(r.id) === target);
  return byNumericId ? byNumericId.name.trim() : null;
}

export function resolveWorkOrderRankFilterState(params: {
  currentUser: RankFilterUser | null;
  accountKey: string;
  manualOverride: StoredRankOverride | null;
  availableRanks?: readonly RankApiRow[] | null;
  availableRanksPending: boolean;
}): ResolvedWorkOrderRankFilter {
  const { currentUser, accountKey, manualOverride, availableRanks, availableRanksPending } = params;

  if (!currentUser) {
    return { selectedRank: "", isReady: false, needsRankIdLookup: false };
  }

  const activeOverride =
    manualOverride && manualOverride.accountKey === accountKey ? manualOverride : null;
  if (activeOverride !== null) {
    return { selectedRank: activeOverride.value, isReady: true, needsRankIdLookup: false };
  }

  if (currentUser.userType !== "Ship") {
    return { selectedRank: "", isReady: true, needsRankIdLookup: false };
  }

  const directRankName =
    typeof currentUser.rank_name === "string" ? currentUser.rank_name.trim() : "";
  if (directRankName) {
    return { selectedRank: directRankName, isReady: true, needsRankIdLookup: false };
  }

  const rankId = typeof currentUser.rankId === "string" ? currentUser.rankId.trim() : "";
  if (!rankId) {
    return { selectedRank: "", isReady: true, needsRankIdLookup: false };
  }

  if (availableRanksPending) {
    return { selectedRank: "", isReady: false, needsRankIdLookup: true };
  }

  const matchedRankName = resolveRankNameById(availableRanks, rankId);
  return {
    selectedRank: matchedRankName ?? "",
    isReady: true,
    needsRankIdLookup: true,
  };
}

export function ensureSelectedRankInOptions(
  uniqueRanks: readonly string[],
  selectedRank: string,
): string[] {
  if (!selectedRank || selectedRank === "all") {
    return [...uniqueRanks];
  }
  if (uniqueRanks.includes(selectedRank)) {
    return [...uniqueRanks];
  }
  return [selectedRank, ...uniqueRanks];
}

export function shouldResetWorkOrdersPage(params: {
  isMount: boolean;
  prevVesselId: string | null | undefined;
  vesselId: string | null | undefined;
  prevRankFilterReady: boolean;
  rankFilterReady: boolean;
}): boolean {
  const { isMount, prevVesselId, vesselId, prevRankFilterReady, rankFilterReady } = params;
  if (isMount) return false;
  if (!rankFilterReady) return false;
  if (!prevRankFilterReady && rankFilterReady) return false;
  if (!prevVesselId && vesselId) return false;
  return true;
}
