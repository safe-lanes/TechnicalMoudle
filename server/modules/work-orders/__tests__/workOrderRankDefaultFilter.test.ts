import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearWorkOrdersRankFilterState,
  ensureSelectedRankInOptions,
  LEGACY_WORK_ORDERS_RANK_KEY,
  readWorkOrdersRankOverride,
  resolveRankNameById,
  resolveWorkOrderRankFilterState,
  shouldResetWorkOrdersPage,
  WORK_ORDERS_RANK_OVERRIDE_KEY,
  writeWorkOrdersRankOverride,
} from "@/pages/pms/workOrderRankFilter";
import type { RankApiRow } from "@/hooks/useRanks";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

const SAMPLE_RANKS: RankApiRow[] = [
  { id: 1, rankId: "R001", name: "Master", isDeleted: false },
  { id: 2, rankId: "R002", name: "Chief Engineer", isDeleted: false },
  { id: 3, rank_id: "R003", name: "2nd Engineer", is_deleted: false },
  { id: 4, rankId: "R004", name: "Deleted Rank", isDeleted: true },
];

describe("workOrderRankFilter", () => {
  const originalSessionStorage = globalThis.sessionStorage;

  beforeEach(() => {
    Object.defineProperty(globalThis, "sessionStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "sessionStorage", {
      value: originalSessionStorage,
      configurable: true,
      writable: true,
    });
  });

  describe("resolveRankNameById", () => {
    it("matches active rank by rankId or snake_case rank_id", () => {
      expect(resolveRankNameById(SAMPLE_RANKS, "R002")).toBe("Chief Engineer");
      expect(resolveRankNameById(SAMPLE_RANKS, " R003 ")).toBe("2nd Engineer");
    });

    it("falls back to numeric id when rankId string does not match", () => {
      expect(resolveRankNameById(SAMPLE_RANKS, "1")).toBe("Master");
    });

    it("ignores soft-deleted ranks and unrecognized rank IDs", () => {
      expect(resolveRankNameById(SAMPLE_RANKS, "R004")).toBeNull();
      expect(resolveRankNameById(SAMPLE_RANKS, "R999")).toBeNull();
      expect(resolveRankNameById(undefined, "R002")).toBeNull();
    });
  });

  describe("resolveWorkOrderRankFilterState", () => {
    const shipAccount = "tenant|u-ship-1|Ship|Ship|10|ce";
    const officeAccount = "tenant|u-office-1|Office|Office|20|supt";

    it("waits until currentUser hydrates before marking ready", () => {
      expect(
        resolveWorkOrderRankFilterState({
          currentUser: null,
          accountKey: "|||||",
          manualOverride: null,
          availableRanks: undefined,
          availableRanksPending: false,
        }),
      ).toEqual({
        selectedRank: "",
        isReady: false,
        needsRankIdLookup: false,
      });
    });

    it("defaults Ship user with rank_name immediately without rank lookup", () => {
      expect(
        resolveWorkOrderRankFilterState({
          currentUser: { userType: "Ship", rank_name: "Chief Engineer", rankId: "R002" },
          accountKey: shipAccount,
          manualOverride: null,
          availableRanks: undefined,
          availableRanksPending: true,
        }),
      ).toEqual({
        selectedRank: "Chief Engineer",
        isReady: true,
        needsRankIdLookup: false,
      });
    });

    it("holds table fetch while Ship user rank_id fallback lookup is pending", () => {
      expect(
        resolveWorkOrderRankFilterState({
          currentUser: { userType: "Ship", rank_name: null, rankId: "R002" },
          accountKey: shipAccount,
          manualOverride: null,
          availableRanks: undefined,
          availableRanksPending: true,
        }),
      ).toEqual({
        selectedRank: "",
        isReady: false,
        needsRankIdLookup: true,
      });
    });

    it("resolves Ship user rank_id from adm_available_ranks when rank_name is absent", () => {
      expect(
        resolveWorkOrderRankFilterState({
          currentUser: { userType: "Ship", rank_name: "", rankId: "R002" },
          accountKey: shipAccount,
          manualOverride: null,
          availableRanks: SAMPLE_RANKS,
          availableRanksPending: false,
        }),
      ).toEqual({
        selectedRank: "Chief Engineer",
        isReady: true,
        needsRankIdLookup: true,
      });
    });

    it("falls back cleanly to All Ranks when Ship user rank_id is unrecognized or lookup fails", () => {
      expect(
        resolveWorkOrderRankFilterState({
          currentUser: { userType: "Ship", rank_name: null, rankId: "R999" },
          accountKey: shipAccount,
          manualOverride: null,
          availableRanks: SAMPLE_RANKS,
          availableRanksPending: false,
        }),
      ).toEqual({
        selectedRank: "",
        isReady: true,
        needsRankIdLookup: true,
      });

      expect(
        resolveWorkOrderRankFilterState({
          currentUser: { userType: "Ship", rank_name: null, rankId: "R002" },
          accountKey: shipAccount,
          manualOverride: null,
          availableRanks: undefined,
          availableRanksPending: false,
        }),
      ).toEqual({
        selectedRank: "",
        isReady: true,
        needsRankIdLookup: true,
      });
    });

    it("defaults Ship user without rank_name or rankId to All Ranks", () => {
      expect(
        resolveWorkOrderRankFilterState({
          currentUser: { userType: "Ship", rank_name: null, rankId: null },
          accountKey: shipAccount,
          manualOverride: null,
          availableRanks: undefined,
          availableRanksPending: false,
        }),
      ).toEqual({
        selectedRank: "",
        isReady: true,
        needsRankIdLookup: false,
      });
    });

    it("keeps Office users on All Ranks even when profile includes rank_name and rankId", () => {
      expect(
        resolveWorkOrderRankFilterState({
          currentUser: { userType: "Office", rank_name: "Master", rankId: "R001" },
          accountKey: officeAccount,
          manualOverride: null,
          availableRanks: SAMPLE_RANKS,
          availableRanksPending: false,
        }),
      ).toEqual({
        selectedRank: "",
        isReady: true,
        needsRankIdLookup: false,
      });
    });

    it("preserves manual selection (another rank, All Ranks, or Clear) for the current account", () => {
      for (const value of ["2nd Engineer", "all", ""]) {
        expect(
          resolveWorkOrderRankFilterState({
            currentUser: { userType: "Ship", rank_name: "Chief Engineer", rankId: "R002" },
            accountKey: shipAccount,
            manualOverride: { accountKey: shipAccount, value },
            availableRanks: undefined,
            availableRanksPending: true,
          }),
        ).toEqual({
          selectedRank: value,
          isReady: true,
          needsRankIdLookup: false,
        });
      }
    });

    it("ignores manual override from a previous account on account switch", () => {
      expect(
        resolveWorkOrderRankFilterState({
          currentUser: { userType: "Ship", rank_name: "Master", rankId: "R001" },
          accountKey: "tenant|u-ship-2|Ship|Ship|11|master",
          manualOverride: { accountKey: shipAccount, value: "all" },
          availableRanks: undefined,
          availableRanksPending: false,
        }),
      ).toEqual({
        selectedRank: "Master",
        isReady: true,
        needsRankIdLookup: false,
      });
    });
  });

  describe("sessionStorage override persistence & clearing", () => {
    it("reads override only for matching accountKey and clears both current and legacy keys", () => {
      sessionStorage.setItem(LEGACY_WORK_ORDERS_RANK_KEY, JSON.stringify("Chief Engineer"));
      writeWorkOrdersRankOverride({ accountKey: "acct-1", value: "" });

      expect(sessionStorage.getItem(LEGACY_WORK_ORDERS_RANK_KEY)).toBeNull();
      expect(readWorkOrdersRankOverride("acct-1")).toEqual({ accountKey: "acct-1", value: "" });
      expect(readWorkOrdersRankOverride("acct-2")).toBeNull();

      clearWorkOrdersRankFilterState();
      expect(sessionStorage.getItem(WORK_ORDERS_RANK_OVERRIDE_KEY)).toBeNull();
      expect(readWorkOrdersRankOverride("acct-1")).toBeNull();
    });
  });

  describe("ensureSelectedRankInOptions", () => {
    it("keeps active rank visible when uniqueRanks is empty or does not contain it", () => {
      expect(ensureSelectedRankInOptions([], "Chief Engineer")).toEqual(["Chief Engineer"]);
      expect(ensureSelectedRankInOptions(["Master", "2nd Engineer"], "Chief Engineer")).toEqual([
        "Chief Engineer",
        "Master",
        "2nd Engineer",
      ]);
    });

    it("does not duplicate an existing rank or inject empty/all sentinels", () => {
      expect(ensureSelectedRankInOptions(["Master", "Chief Engineer"], "Chief Engineer")).toEqual([
        "Master",
        "Chief Engineer",
      ]);
      expect(ensureSelectedRankInOptions(["Master"], "")).toEqual(["Master"]);
      expect(ensureSelectedRankInOptions(["Master"], "all")).toEqual(["Master"]);
    });
  });

  describe("shouldResetWorkOrdersPage", () => {
    it("skips initial mount, vessel hydration, and default-rank hydration", () => {
      expect(
        shouldResetWorkOrdersPage({
          isMount: true,
          prevVesselId: undefined,
          vesselId: "V001",
          prevRankFilterReady: false,
          rankFilterReady: true,
        }),
      ).toBe(false);

      expect(
        shouldResetWorkOrdersPage({
          isMount: false,
          prevVesselId: "",
          vesselId: "V001",
          prevRankFilterReady: true,
          rankFilterReady: true,
        }),
      ).toBe(false);

      expect(
        shouldResetWorkOrdersPage({
          isMount: false,
          prevVesselId: "V001",
          vesselId: "V001",
          prevRankFilterReady: false,
          rankFilterReady: false,
        }),
      ).toBe(false);

      expect(
        shouldResetWorkOrdersPage({
          isMount: false,
          prevVesselId: "V001",
          vesselId: "V001",
          prevRankFilterReady: false,
          rankFilterReady: true,
        }),
      ).toBe(false);
    });

    it("resets to page 1 on real user filter/rank changes after hydration", () => {
      expect(
        shouldResetWorkOrdersPage({
          isMount: false,
          prevVesselId: "V001",
          vesselId: "V001",
          prevRankFilterReady: true,
          rankFilterReady: true,
        }),
      ).toBe(true);
    });
  });
});
