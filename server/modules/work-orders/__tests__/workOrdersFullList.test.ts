import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import {
  compareWorkOrderListDefault, compareWorkOrderListRows, countWorkOrderListTiers,
  filterWorkOrderList, fullWorkOrderListQuery, summarizeWorkOrderList,
  type WorkOrderListRow,
} from "../../../../client/src/pages/pms/workOrdersList";
import { WORK_ORDER_TABS } from "@shared/utils/workOrderFilters";

const row = (id: string, extra: Partial<WorkOrderListRow> = {}): WorkOrderListRow => ({
  wouuid: id, status: "Active", computedStatus: "Active", workOrderType: "Planned",
  dueDate: "2026-10-01", createdAt: "2026-01-01T00:00:00Z", assignedTo: "Chief Engineer", ...extra,
});
afterEach(() => vi.unstubAllGlobals());

describe("restored Work Orders full-list derivation", () => {
  it("routes all seven tabs and counts the complete scope, independently of filtering", () => {
    const rows = [
      row("scheduled"), row("due", { computedStatus: "Due" }), row("grace", { computedStatus: "Due (Grace P)" }),
      row("overdue", { computedStatus: "Overdue" }),
      row("postponed", { status: "Postponement Approved", computedStatus: "Postponement Approved" }),
      row("unplanned", { workOrderType: "Unplanned", status: "Draft", computedStatus: "Active" }),
      row("pending", { status: "Pending Approval", computedStatus: "Pending Approval", isExecution: true }),
      row("review", { status: "Pending Office Review", computedStatus: "Pending Office Review", isExecution: true }),
      row("completed", { status: "Closed", computedStatus: "Completed", isExecution: true }),
    ];
    const summary = summarizeWorkOrderList(rows);
    for (const tab of WORK_ORDER_TABS) {
      const filtered = filterWorkOrderList(rows, { activeTab: tab });
      expect(summary.statusCounts[tab]).toBe(filtered.length);
      expect(filtered.length).toBeGreaterThan(0);
    }
    expect(filterWorkOrderList(rows, { search: "no match" })).toEqual([]);
    expect(summary.statusCounts.Due).toBe(2);
    expect(rows[0].wouuid).toBe("scheduled"); // derivation never mutates the source
  });

  it("filters/sorts all rows before slicing and keeps full-scope rank choices", () => {
    const rows = Array.from({ length: 31 }, (_, i) => row(String(i), {
      jobTitle: `Job ${i}`, workOrderNo: String(i).padStart(3, "0"), assignedTo: i === 30 ? "Master" : " Chief Engineer ",
    }));
    const all = filterWorkOrderList(rows, { sortField: "workOrderNo", sortDir: "desc" });
    expect(all.slice(0, 10)[0].wouuid).toBe("30");
    expect(all.slice(20).length).toBe(11);
    expect(filterWorkOrderList(rows, { rank: "Master", search: "Job 30" }).map(r => r.wouuid)).toEqual(["30"]);
    expect(summarizeWorkOrderList(rows).rankOptions).toEqual(["Chief Engineer", "Master"]);
  });

  it("preserves literal search and combined rank/criticality/postponement/period filters", () => {
    const rows = [
      row("yes", { computedStatus: "Postponed", jobTitle: "100%_ pump", criticality: "Yes", postponementReason: "Spares" }),
      row("other", { jobTitle: "10000 pump", criticality: "No" }),
    ];
    const options = {
      activeTab: "Postponed", search: "%_", rank: "Chief Engineer", criticality: ["critical"],
      postponementReason: "Spares", period: { mode: "year-only" as const, year: 2026 },
    };
    expect(filterWorkOrderList(rows, options).map(r => r.wouuid)).toEqual(["yes"]);
    expect(filterWorkOrderList(rows, { ...options, period: { mode: "year-only", year: 2025 } })).toEqual([]);
  });

  it("keeps approved missing/valid/invalid date ordering transitive in both directions", () => {
    const rows = [row("invalid", { dueDate: "15-invalid" }), row("feb", { dueDate: "01-02-2026" }),
      row("missing", { dueDate: "" }), row("jan", { dueDate: "31-01-2026" })];
    expect(filterWorkOrderList(rows, { sortField: "dueDate", sortDir: "asc" }).map(r => r.wouuid))
      .toEqual(["missing", "jan", "feb", "invalid"]);
    expect(filterWorkOrderList(rows, { sortField: "dueDate", sortDir: "desc" }).map(r => r.wouuid))
      .toEqual(["invalid", "feb", "jan", "missing"]);
    const ordered = [...rows].sort((a, b) => compareWorkOrderListRows(a, b, "dueDate", "asc", "Planned"));
    for (let i = 0; i < ordered.length; i++) for (let j = i + 1; j < ordered.length; j++)
      expect(compareWorkOrderListRows(ordered[i], ordered[j], "dueDate", "asc", "Planned")).toBeLessThan(0);
  });

  it("uses creation time and stable UUID ties, even for descending primary sorts", () => {
    const a = row("a"), b = row("b"), recent = row("recent", { createdAt: "2026-02-01T00:00:00Z" });
    expect([b, a, recent].sort(compareWorkOrderListDefault).map(r => r.wouuid)).toEqual(["recent", "a", "b"]);
    expect(filterWorkOrderList([b, a, recent], { sortField: "jobTitle", sortDir: "desc" }).map(r => r.wouuid))
      .toEqual(["recent", "a", "b"]);
    expect(compareWorkOrderListDefault(row("null", { createdAt: null }), recent)).toBeLessThan(0);
  });

  it("uses submitted dates/execution IDs in approval and completed tabs", () => {
    for (const tab of ["Pending Approval", "Completed"]) {
      const a = row("a", { executionId: "A", workOrderNo: "Z", submittedDate: "2026-01-01", dueDate: "2026-12-01" });
      const b = row("b", { executionId: "Z", workOrderNo: "A", submittedDate: "2026-12-01", dueDate: "2026-01-01" });
      expect(compareWorkOrderListRows(a, b, "workOrderNo", "asc", tab)).toBeLessThan(0);
      expect(compareWorkOrderListRows(a, b, "dueDate", "asc", tab)).toBeLessThan(0);
    }
  });

  it("counts live effective tiers on all filtered records, not only a page", () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ tier: i < 15 ? "superintendent_locked" : "standard", lock: i < 5 }));
    const counts = countWorkOrderListTiers(rows, r => r.tier === "superintendent_locked" && !r.lock
      ? "superintendent_notification" : r.tier);
    expect(counts).toEqual({ superintendent_locked: 5, superintendent_notification: 10, standard: 10, ce_with_justification: 0 });
    expect(countWorkOrderListTiers([{ tier: "other" }], r => r.tier).standard).toBe(0);
  });

  it("does not use observed columns for status or filtering", () => {
    const observed = { ...row("observed"), currentStatus: "Overdue", current_status: "Overdue" };
    expect(filterWorkOrderList([observed], { activeTab: "Overdue" })).toEqual([]);
    expect(filterWorkOrderList([observed], { activeTab: "Planned" })).toEqual([observed]);
  });
});

describe("full-list transport and retained screen operations", () => {
  it("does not refetch for local navigation, but does refresh under the existing invalidation prefix", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify([row("one")])));
    vi.stubGlobal("fetch", fetcher);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const options = () => fullWorkOrderListQuery<WorkOrderListRow>("account", "vessel", "/technical/api/work-orders?vesselId=vessel", true);
    const observer = new QueryObserver(client, options());
    const unsubscribe = observer.subscribe(() => {});
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
      for (const tab of WORK_ORDER_TABS) {
        filterWorkOrderList(observer.getCurrentResult().data ?? [], { activeTab: tab, search: "local", sortField: "dueDate" });
        observer.setOptions(options());
      }
      expect(fetcher).toHaveBeenCalledTimes(1);
      for (const action of ["save", "approve", "reject", "bulk approve", "bulk reject", "reopen", "postpone", "Generate Now"]) {
        await client.invalidateQueries({ queryKey: ["/technical/api/work-orders"] });
      }
      expect(fetcher).toHaveBeenCalledTimes(9);
      expect(fetcher.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    } finally { unsubscribe(); client.clear(); }
  });

  it("keeps reports, accounts and vessel scopes in separate caches and never fetches disabled scopes", async () => {
    const fetcher = vi.fn(async () => new Response("[]"));
    vi.stubGlobal("fetch", fetcher);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const a = fullWorkOrderListQuery("a", "v1", "/technical/api/work-orders?vesselId=v1", true);
    const b = fullWorkOrderListQuery("b", "v1", "/technical/api/work-orders?vesselId=v1", true);
    expect(a.queryKey).not.toEqual(b.queryKey);
    expect(a.queryKey).not.toEqual(["/technical/api/work-orders", "v1"]);
    expect(a.queryKey).not.toEqual(fullWorkOrderListQuery("a", "v2", "", true).queryKey);
    const empty = new QueryObserver(client, fullWorkOrderListQuery("a", "my:", "", false));
    const stop = empty.subscribe(() => {});
    expect(fetcher).not.toHaveBeenCalled();
    expect(empty.getCurrentResult().fetchStatus).toBe("idle");
    stop(); client.clear();
  });

  it("clears previous-scope rows and aborts obsolete requests during vessel/account changes", async () => {
    const pending: { signal: AbortSignal; resolve: (response: Response) => void }[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string, options: { signal: AbortSignal }) => {
      if (url.endsWith("=old")) return Promise.resolve(new Response(JSON.stringify([row("old")])));
      return new Promise<Response>((resolve, reject) => {
        pending.push({ signal: options.signal, resolve });
        options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const options = (account: string, vessel: string) =>
      fullWorkOrderListQuery<WorkOrderListRow>(account, vessel, `/technical/api/work-orders?vesselId=${vessel}`, true);
    const observer = new QueryObserver(client, options("account-a", "old"));
    const stop = observer.subscribe(() => {});
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().data?.[0].wouuid).toBe("old"));
      observer.setOptions(options("account-a", "new"));
      expect(observer.getCurrentResult().data).toBeUndefined();
      expect(pending.length).toBe(1);
      observer.setOptions(options("account-b", "new"));
      expect(observer.getCurrentResult().data).toBeUndefined();
      expect(pending[0].signal.aborted).toBe(true);
      pending[1].resolve(new Response(JSON.stringify([row("account-b-only")])));
      await vi.waitFor(() => expect(observer.getCurrentResult().data?.[0].wouuid).toBe("account-b-only"));
    } finally { stop(); client.clear(); }
  });

  it("surfaces API failures without falling back to another loading path", async () => {
    const fetcher = vi.fn(async () => new Response('{"error":"Service unavailable"}', { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const query = fullWorkOrderListQuery("a", "v", "/technical/api/work-orders?vesselId=v", true);
    await expect(query.queryFn({ signal: new AbortController().signal })).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed/envelope responses rather than silently treating them as an empty list", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"items":[]}')));
    const options = fullWorkOrderListQuery("a", "v", "/technical/api/work-orders?vesselId=v", true);
    await expect(options.queryFn({ signal: new AbortController().signal })).rejects.toThrow("Invalid Work Orders");
  });

  it("keeps the table wired to isolated server paging, existing grid behavior, exports and queue", () => {
    const source = readFileSync("client/src/pages/pms/WorkOrders.tsx", "utf8");
    expect(source).toContain("const listParams = getReadParams()");
    expect(source).toContain("`/technical/api/work-orders/list-page?${listParams.toString()}`");
    expect(source).not.toContain("fullWorkOrderListQuery");
    expect(source).not.toContain("filteredWorkOrders.slice");
    expect(source).not.toContain("/technical/api/work-orders/paged");
    expect(source).toContain("(!isMyVessels || assignedVesselIds.length > 0)");
    expect(source).toContain("loading={vesselScopeReady && (isLoading || isFetching)}");
    expect(source).toContain('error ? "Work orders could not be loaded."');
    expect(source).toContain("onSortChanged={handleWoSortChanged}");
    expect(source).not.toContain("onServerQueryChanged=");
    for (const endpoint of ["review-queue", "exports?", "exports/${data.token}", "component-jobs-availability"])
      expect(source).toContain(`/technical/api/work-orders/${endpoint}`);
  });
});
