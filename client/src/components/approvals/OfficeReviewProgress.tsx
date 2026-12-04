/**
 * 19-Nov-2026 — Work Order form, Part C: the office review of this work order.
 * One box per Office Reviewer role (waiting / approved / rejected / not required) with the rule
 * (any one / all), who decided and when. The roles are the work order's own copy, taken from the
 * Job when the work order was generated: they are shown read-only here.
 * Earlier review rounds are listed in "Approval process" above (Work Order approval).
 */
import React from "react";
import { useQuery } from "@tanstack/react-query";
import { formatProcessActor, formatProcessTime } from "./ApprovalProcessSection";

export type OfficeReviewRoleState = "required" | "waiting" | "approved" | "rejected" | "not-required";
export interface OfficeReviewRoleView {
  roleId: string; roleName: string; state: OfficeReviewRoleState;
  byName: string | null; byPosition: string | null; at: string | null; remarks: string | null;
  noApprover: boolean;
}
export interface OfficeReviewView {
  required: boolean;
  rule: "any" | "all" | null;
  mode: "workflow" | "one-click" | "office";
  reviewStatus: "not-due" | "waiting" | "approved" | "returned" | "closed";
  roles: OfficeReviewRoleView[];
  canAct: boolean;
  actingAsAdmin: boolean;
  cannotActReason: string | null;
}

export const workOrderOfficeReviewKey = (id: string | null | undefined) => ["/technical/api/work-orders", id ?? null, "office-review"] as const;

/** null when the work order is not saved yet or the request fails: the caller then behaves as before. */
export function useWorkOrderOfficeReview(id: string | null | undefined, enabled = true) {
  return useQuery<OfficeReviewView | null>({
    queryKey: workOrderOfficeReviewKey(id),
    enabled: !!id && enabled,
    retry: false,
    queryFn: async () => {
      const res = await fetch(`/technical/api/work-orders/${encodeURIComponent(String(id))}/office-review`);
      return res.ok ? res.json() : null;
    },
  });
}

const STATE: Record<OfficeReviewRoleState, { label: string; box: string; dot: string }> = {
  required: { label: "Review required", box: "border-gray-200 bg-gray-50 text-gray-700", dot: "#98a2b3" },
  waiting: { label: "Waiting", box: "border-blue-200 bg-blue-50 text-blue-900", dot: "#2e90fa" },
  approved: { label: "Approved", box: "border-green-200 bg-green-50 text-green-900", dot: "#12b76a" },
  rejected: { label: "Rejected", box: "border-red-200 bg-red-50 text-red-900", dot: "#f04438" },
  "not-required": { label: "Not required", box: "border-gray-200 bg-gray-50 text-gray-500", dot: "#d0d5dd" },
};

const HEADLINE: Record<OfficeReviewView["reviewStatus"], string> = {
  "not-due": "Office review starts after the work order completion is approved.",
  waiting: "Waiting for office review.",
  approved: "Office review completed.",
  returned: "Office review rejected: the work order was sent back for rework.",
  closed: "Office review closed.",
};

export function OfficeReviewProgress({ view }: { view: OfficeReviewView | null | undefined }) {
  if (!view || !view.required || view.roles.length === 0) return null;
  const ruleText = view.roles.length > 1 ? (view.rule === "all" ? "all" : "any one") : null;
  return (
    <div className="rounded-md border border-gray-200 bg-white p-3 text-sm" data-testid="office-review-progress">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-[#1e3a5f]">Office Reviewer</span>
        {ruleText && <span className="text-gray-500" data-testid="office-review-rule">({ruleText})</span>}
        <span className="text-gray-600" data-testid="office-review-headline">— {HEADLINE[view.reviewStatus]}</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {view.roles.map((role) => {
          const style = STATE[role.state];
          return (
            <div key={role.roleId} className={`min-w-[190px] max-w-xs rounded-md border px-3 py-2 ${style.box}`}
              data-testid={`office-review-role-${role.state}`}>
              <div className="font-medium">{role.roleName}</div>
              <div className="mt-0.5 flex items-center gap-1.5 text-xs">
                <span style={{ width: 8, height: 8, borderRadius: 4, background: style.dot, display: "inline-block" }} />
                <span>{style.label}</span>
              </div>
              {(role.state === "approved" || role.state === "rejected") && (
                <div className="mt-1 text-xs">{formatProcessActor({ byName: role.byName, byPosition: null })} on {formatProcessTime(role.at)}</div>
              )}
              {role.remarks && (role.state === "approved" || role.state === "rejected") && (
                <div className="mt-1 whitespace-pre-wrap text-xs opacity-90">{role.remarks}</div>
              )}
              {role.noApprover && (
                <div className="mt-1 text-xs text-red-700" data-testid="office-review-role-no-approver">
                  No user holds this role for this vessel.
                </div>
              )}
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-gray-500" data-testid="office-review-readonly-note">
        These roles were taken from the Job when this work order was generated. They cannot be changed on the work order.
      </p>
    </div>
  );
}
