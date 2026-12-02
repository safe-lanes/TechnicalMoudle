import type { SparePageQuery } from "@shared/sparesPagination";
import type { AuthenticatedRequest } from "../../../middleware/auth";

/** Keep the existing selected-vessel/My Vessels query shape without consulting
 * master_user_vessels, which is not populated on Ship installations.
 */
export async function resolveSparesScope(req: Pick<AuthenticatedRequest, "user" | "rbac" | "params">, q: SparePageQuery): Promise<SparePageQuery> {
  const ship = req.rbac?.userType === "Ship";
  if (q.scope !== "my" && !ship) return q;
  const requested = q.vesselIds === undefined
    ? undefined
    : Array.from(new Set(q.vesselIds.split(",").filter(Boolean)));
  const routeVessel = req.params.vesselId;
  const selectedVessel = routeVessel && routeVessel !== "all" && routeVessel !== "my"
    ? routeVessel
    : undefined;
  const selected = requested ?? (selectedVessel ? [selectedVessel] : []);
  const vesselIds = selectedVessel ? selected.filter(id => id === selectedVessel) : selected;
  return { ...q, scope: "my", vesselIds: vesselIds.join(",") };
}
