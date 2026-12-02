import type { StorePageQuery } from "@shared/storesPagination";
import type { AuthenticatedRequest } from "../../../middleware/auth";

/** Keep the existing selected-vessel/My Vessels query shape without consulting
 * master_user_vessels, which is not populated on Ship installations.
 */
export async function resolveStoresScope(req: AuthenticatedRequest, query: StorePageQuery) {
  const ship = req.rbac?.userType === "Ship";
  if (query.scope !== "my" && !ship) return query;
  const requested = query.vesselIds === undefined
    ? undefined
    : Array.from(new Set(query.vesselIds.split(",").filter(Boolean)));
  const routeVessel = req.params.vesselId;
  const selectedVessel = routeVessel && routeVessel !== "all" && routeVessel !== "my"
    ? routeVessel
    : undefined;
  const selected = requested ?? (selectedVessel ? [selectedVessel] : []);
  const vesselIds = selectedVessel ? selected.filter(id => id === selectedVessel) : selected;
  return { ...query, vesselIds: vesselIds.join(","), scope: "my" as const };
}
