import { beforeEach, describe, expect, it, vi } from "vitest";

/** #815: Section H travels office to vessel, and only Section H waits when it cannot be sent. */
const V = "11111111-1111-4111-8111-111111111111";
const ENTRY = "component_class_regulatory", FILES = "component_class_regulatory_attachments";
const NEVER_SENT = ["fleet_vessel_mapping", "fleet_component_mapping", "fleet_job_vessel_mapping", "fleet_spare_vessel_mapping", "master_data"];
const ALL = ["component_class_regulatory_uuid_v1", "section_h_attachments_v1", "spare_classification_pair", "component_documents_uuid"];

const m = vi.hoisted(() => ({
  rows: {} as Record<string, any[]>, vessel: null as any, lookupFails: false,
  queries: [] as Array<{ sql: string; params: any[] }>, updateBatch: vi.fn(async (..._a: any[]) => {}),
}));
const tableOf = (sql: string) => /FROM "([^"]+)"/.exec(sql)?.[1] ?? "";
vi.mock("../../../db", () => ({
  getPool: async () => ({
    query: async (sql: string, params: any[] = []) => {
      m.queries.push({ sql, params });
      if (/FROM vessels/.test(sql)) {
        if (m.lookupFails) throw new Error("connection lost");
        return { rows: m.vessel ? [m.vessel] : [] };
      }
      // Mirrors the WHERE clause, so a wrong scope value really returns nothing.
      const scoped = /"(\w+)" = ANY\(\$1\)/.exec(sql);
      const rows = (m.rows[tableOf(sql)] ?? []).filter((r) => !scoped || params[0].includes(r[scoped[1]]));
      return { rows: rows.map((r) => ({ ...r, __wm: "2026-12-16 10:00:00.123456" })) };
    },
  }),
  getDb: async () => ({ insert: () => ({ values: () => ({ onConflictDoUpdate: async () => {} }) }) }),
}));
vi.mock("../repository", () => ({
  getBatch: async () => ({ status: "in_progress" }), updateBatch: m.updateBatch,
  getFieldLogsSinceCheckpoint: async () => [], getUnsyncedFieldLogs: async () => [],
}));
vi.mock("../syncDiagLogger", () => ({ syncDiag: () => {} }));
vi.mock("../healthMonitor", () => ({ getTableStats: async () => [] }));
vi.mock("../../alerts/repositories/alertsRepository", () => ({}));
vi.mock("../conflictReviewRepository", () => ({ getFieldDisplayName: (f: string) => f }));

import { preparePullData } from "../service";

const pull = async (capabilities = ALL) => {
  const r = await preparePullData("b", V, "SHIP-X", null, {}, capabilities);
  return { tables: r.oneWayRows.map((t) => t.tableName), rows: (t: string) => r.oneWayRows.find((x) => x.tableName === t)?.rows ?? [], max: r.oneWayTableMax };
};
const entry = (vessel_code: string, ccruuid: string | null = "e1") => ({ ccruuid, vessel_code });

beforeEach(() => {
  m.vessel = { vuuid: V, id: "WKFV", code: "FV01" }; m.lookupFails = false; m.queries = []; m.updateBatch.mockClear();
  m.rows = { jobs: [{ juuid: "j1", vessel_id: V }], [ENTRY]: [entry("FV01")], [FILES]: [{ ccrauuid: "a1", vessel_id: V }] };
  for (const t of NEVER_SENT) m.rows[t] = [{ id: 1, vessel_code: "FV01" }];
});

function expectOnlySectionHWaits(r: Awaited<ReturnType<typeof pull>>) {
  expect(r.tables).toContain("jobs");
  expect(r.tables).not.toContain(ENTRY);
  expect(r.tables).not.toContain(FILES);
  expect(r.max[ENTRY]).toBeUndefined();
  expect(r.max[FILES]).toBeUndefined();
  expect(r.max.jobs).toBeDefined();
  expect(m.updateBatch.mock.calls[0][1].errorMessage).toContain("Section H not sent");
}

describe("Section H delivery", () => {
  it.each([["code", "FV01"], ["vessel id", "WKFV"], ["vessel UUID", V]])("sends an entry saved with the %s", async (_n, code) => {
    m.rows[ENTRY] = [entry(code)];
    const r = await pull();
    expect(r.rows(ENTRY)).toEqual([entry(code)]);
    expect(r.max[ENTRY]).toBe("2026-12-16 10:00:00.123456");
    expect(m.updateBatch.mock.calls[0][1].errorMessage).toBeUndefined();
  });
  it("does not send another vessel's entry", async () => {
    m.rows[ENTRY] = [entry("OTHER")];
    expect((await pull()).tables).not.toContain(ENTRY);
  });
  it("uses a changed vessel code at once, without a restart", async () => {
    await pull();
    m.vessel = { ...m.vessel, code: "NEW1" }; m.rows[ENTRY] = [entry("NEW1")];
    expect((await pull()).rows(ENTRY)).toHaveLength(1);
  });
});

describe("Only Section H waits", () => {
  it("when the vessel lookup fails", async () => { m.lookupFails = true; expectOnlySectionHWaits(await pull()); });
  it("when the vessel is not found", async () => { m.vessel = null; expectOnlySectionHWaits(await pull()); });
  it("when an entry has no UUID", async () => { m.rows[ENTRY].push(entry("FV01", null)); expectOnlySectionHWaits(await pull()); });
  it("when the vessel runs an older build", async () => {
    expectOnlySectionHWaits(await pull(ALL.filter((c) => c !== "component_class_regulatory_uuid_v1")));
  });
  it("but an older build with no Section H entries is not reported as held", async () => {
    m.rows[ENTRY] = []; m.rows[FILES] = [];
    const r = await pull(["spare_classification_pair"]);
    expect(r.max[ENTRY]).toBeDefined();
    expect(m.updateBatch.mock.calls[0][1].errorMessage).toBeUndefined();
  });
});

it("never sends the fleet mapping tables and master_data, and does not query them", async () => {
  const r = await pull();
  for (const t of NEVER_SENT) {
    expect(r.tables).not.toContain(t);
    expect(r.max[t]).toBeDefined();
    expect(m.queries.some((q) => tableOf(q.sql) === t)).toBe(false);
  }
});
