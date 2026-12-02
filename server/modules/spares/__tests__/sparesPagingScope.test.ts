import { describe, expect, it, vi } from "vitest";
import { getDb } from "../../../db";
import { parse } from "../controllers/sparesPagingController";

vi.mock("../../../db", () => ({ getDb: vi.fn() }));

function request(vesselId: string, query: Record<string, unknown>, userType: "Ship" | "Office" = "Office") {
  return {
    params: { vesselId },
    query,
    user: { userUuid: "user-without-assignment-rows" },
    rbac: { userType },
  } as any;
}

describe("Spares paging vessel scope without assignment-table reads", () => {
  it("uses a selected Ship vessel without querying master_user_vessels", async () => {
    vi.mocked(getDb).mockClear();
    const query = await parse(request("vessel-2", { kind: "inventory" }, "Ship"));
    expect(query).toMatchObject({
      scope: "my",
      vesselIds: "vessel-2",
      activeOnly: "true",
    });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("uses the client My Vessels list and keeps an empty list empty", async () => {
    const selected = await parse(request("all", {
      scope: "my", vesselIds: "vessel-1,vessel-2", kind: "inventory",
    }));
    expect(selected).toMatchObject({ scope: "my", vesselIds: "vessel-1,vessel-2" });

    const empty = await parse(request("all", {
      scope: "my", vesselIds: "", kind: "inventory",
    }));
    expect(empty).toMatchObject({ scope: "my", vesselIds: "" });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("keeps a Ship all-vessel request empty when no client vessel list is supplied", async () => {
    const query = await parse(request("all", { kind: "inventory" }, "Ship"));
    expect(query).toMatchObject({ scope: "my", vesselIds: "", activeOnly: "true" });
    expect(getDb).not.toHaveBeenCalled();
  });
});
