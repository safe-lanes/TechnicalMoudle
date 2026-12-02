// Preserve existing helper exports for independent callers/tests.
export * from "@shared/workOrders/tableList";
import type { WorkOrderPage } from "@shared/workOrdersPagination";
import { workOrderResponseError } from "@/lib/workOrderErrorFeedback";

/** Only scope/account determine list transport, never tab/filter/sort/page.
 * Separate from reports' array cache keys, but retain the invalidation prefix.
 */
export function fullWorkOrderListQuery<T>(account: string, scope: string, url: string, enabled: boolean) {
  return {
    queryKey: ["/technical/api/work-orders", "full-list", account, scope] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<T[]> => {
      const response = await fetch(url, { signal });
      if (!response.ok) throw await workOrderResponseError(response);
      const result: unknown = await response.json();
      if (!Array.isArray(result)) throw new Error("Invalid Work Orders list response.");
      return result as T[];
    },
    enabled,
    refetchOnMount: "always" as const,
  };
}

/** Every list criterion is included in url; keep account/scope isolation and
 * the Work Orders invalidation prefix without colliding with raw-array reads. */
export function workOrderTablePageQuery<T>(account: string, scope: string, url: string, enabled: boolean) {
  return {
    queryKey: ["/technical/api/work-orders", "table-page", account, scope, url] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<WorkOrderPage<T>> => {
      const response = await fetch(url, { signal });
      if (!response.ok) throw await workOrderResponseError(response);
      const json = await response.json();
      if (!json?.success || !Array.isArray(json.data?.items))
        throw new Error("Invalid Work Orders page response.");
      return json.data;
    },
    enabled,
    refetchOnMount: "always" as const,
  };
}
