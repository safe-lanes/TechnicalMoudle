/**
 * Approval Engine — core DTOs and the card (module adapter) contract. Design v3.
 *
 * RULES OF THIS FOLDER (enforced by __tests__/importBoundary.test.ts):
 *   server/modules/approval-engine/** imports NOTHING outside itself except node_modules
 *   and node builtins. No Express types in core, no module objects, plain JSON DTOs only.
 */

// ── Scope ────────────────────────────────────────────────────────────────────
/** Where in a product a workflow applies. actionId is '' when the screen has one action. */
export interface Scope {
  moduleId: string;
  screenId: string;
  actionId: string;
}
export const scopeKey = (s: Scope) => `${s.moduleId}/${s.screenId}/${s.actionId}`;

// ── Workflow graph (v3 §A1) ─────────────────────────────────────────────────
/** All node types exist in the schema from day one; v1 implements approval-step + end only. */
export type NodeType = 'approval-step' | 'condition' | 'parallel-fork' | 'parallel-join' | 'end';
/** v3 §A2 — quorum, not AND/OR booleans. AND = all, OR = any. */
export type QuorumRule = 'all' | 'any' | 'nOfM';
export type WorkflowMode = 'simple' | 'advanced';

export interface RoleSlotDef {
  /** Stable role id (ruid-style) — NEVER a display name (v3 §A9). */
  roleId: string;
  /** Display snapshot taken at save time; rendering only. */
  roleLabel: string;
}
export interface NodeDef {
  key: string;
  type: NodeType;
  label: string;
  ordinal: number;
  quorum?: { rule: QuorumRule; n?: number };
  slots?: RoleSlotDef[];
}
export interface EdgeDef { from: string; to: string; }

/** What a caller saves (version and status are assigned by the engine). */
export interface WorkflowDefInput {
  scope: Scope;
  classification: string;
  mode: WorkflowMode;
  label: string;
  nodes: NodeDef[];
  edges: EdgeDef[];
}
export interface StoredWorkflow extends WorkflowDefInput {
  wfuuid: string;
  version: number;
  status: 'draft' | 'active' | 'superseded';
  createdBy: string;
  createdAt: string;
}
export interface StoredWorkflowSummary {
  wfuuid: string; scope: Scope; classification: string; mode: WorkflowMode;
  label: string; version: number; status: string; createdBy: string; createdAt: string;
}

// ── Requests / progress ──────────────────────────────────────────────────────
export type RequestStatus = 'pending' | 'approved' | 'returned' | 'withdrawn';
export type SlotStatus = 'pending' | 'active' | 'approved' | 'rejected' | 'superseded';

export interface RequestRow {
  requuid: string;
  scope: Scope;
  classification: string;
  subjectRef: string;
  vesselId: string | null;
  /** Full workflow snapshot at submit time — edits never touch in-flight requests. */
  snapshot: WorkflowDefInput & { wfuuid: string; version: number };
  status: RequestStatus;
  currentNodeKey: string | null;
  submittedBy: string;
  submittedAt: string;
  finalizedAt: string | null;
}
export interface RequestSlotRow {
  requuid: string;
  nodeKey: string;
  slotOrdinal: number;
  roleId: string;
  roleLabel: string;
  status: SlotStatus;
  /** Resolved at node activation (card.resolveApprovers) — feeds pendingForUser + events. */
  resolvedApproverIds: string[] | null;
  decidedBy: string | null;
  decidedAt: string | null;
  remarks: string | null;
}
export interface SlotUpdate {
  nodeKey: string;
  slotOrdinal: number;
  status: SlotStatus;
  resolvedApproverIds?: string[];
  decidedBy?: string | null;
  decidedAt?: string | null;
  remarks?: string | null;
}
export interface PendingItem {
  requuid: string; scope: Scope; classification: string; subjectRef: string;
  nodeKey: string; nodeLabel: string; roleId: string; roleLabel: string; submittedAt: string;
}

// ── Engine operation DTOs ────────────────────────────────────────────────────
/** Tenant + actor context every operation carries (v3 §A7). */
export interface EngineCtx {
  tenantId: string;
  // isAdmin (optional): the HOST marks admin actors (e.g. Sail/Super/PMS Admin) so the engine
  // can grant them a decide override — parity with the host's legacy admin bypass. The engine
  // stays host-role-agnostic; it never inspects role NAMES.
  actor: { userId: string; role: string | null; userType: 'Office' | 'Ship' | null; isAdmin?: boolean };
}
export type SubmitOutcome =
  | { outcome: 'STARTED'; requuid: string; activeNodeKey: string }
  | { outcome: 'NO_WORKFLOW' }      // module falls back to its legacy behaviour
  | { outcome: 'DISABLED' }         // scope disabled for this tenant
  | { outcome: 'ALREADY_PENDING'; requuid: string };
export interface SubmitInput {
  scope: Scope;
  subjectRef: string;
  /** Opaque subject payload handed to card.classify — the engine never interprets it. */
  subject: unknown;
  vesselId?: string | null;
}
export interface DecideInput { decision: 'approve' | 'reject'; remarks?: string; }
export interface DecideResult {
  requuid: string;
  requestStatus: RequestStatus;
  nodeKey: string;
  nodeSatisfied: boolean;
  activatedNodeKey: string | null;
  /** set when onDecision threw — the request state above is already committed. */
  callbackError?: string;
}

// ── Events (v3 §A8) — engine emits, core sends nothing itself ───────────────
export type EngineEvent =
  | { type: 'step-activated'; tenantId: string; requuid: string; scope: Scope; subjectRef: string; nodeKey: string; approverUserIds: string[] }
  | { type: 'request-completed'; tenantId: string; requuid: string; scope: Scope; subjectRef: string }
  | { type: 'request-returned'; tenantId: string; requuid: string; scope: Scope; subjectRef: string; returnedBy: string; remarks: string | null }
  /** 28-Sep-2026: the SENDER withdrew a pending request; approverUserIds = the active step's approvers. */
  | { type: 'request-withdrawn'; tenantId: string; requuid: string; scope: Scope; subjectRef: string; withdrawnBy: string; approverUserIds: string[]; reason: string | null }
  /** 22-Oct-2026 (Jeevan #9): one approver approved / rejected one step — hosts record per-step history from it. */
  | { type: 'slot-decided'; tenantId: string; requuid: string; scope: Scope; subjectRef: string; vesselId: string | null; nodeKey: string; nodeLabel: string | null; decision: 'approve' | 'reject'; decidedBy: string; remarks: string | null; adminOverride: boolean;
      /** 19-Nov-2026: the role of the slot that was decided (label as snapshotted at submit). */
      roleId?: string | null; roleLabel?: string | null };

// ── Card contract (v3 §A4) — the module adapter ─────────────────────────────
export interface CardScope {
  screenId: string;
  actionId: string;
  label: string;
  classifications: { id: string; label: string }[];
}
export interface CardCtx { tenantId: string; }
export interface RoleOption { roleId: string; roleLabel: string; }
export interface DecisionNotice {
  requuid: string;
  scope: Scope;
  classification: string;
  subjectRef: string;
  outcome: 'approved' | 'returned';
  decidedBy: string;
  remarks: string | null;
}
/**
 * 18-Nov-2026 — a "subject-defined" slot. A card may let a workflow step name a special role
 * (e.g. "the Job's Office Reviewers") that is replaced, when a request is submitted, by the real
 * roles held on the subject (one slot per role), optionally with the step's AND/OR rule taken
 * from the subject too. The replacement is written into the request's snapshot, so the request
 * keeps it for its whole life; later edits to the subject or the workflow never change it.
 */
export interface SlotExpansion {
  /** The roles that replace the special slot (one slot each). Must not be empty. */
  slots: RoleSlotDef[];
  /** Step rule from the subject. Applied only when the special slot is the step's ONLY slot. */
  quorum?: { rule: 'all' | 'any' };
}
export interface ApprovalCard {
  moduleId: string;
  label: string;
  scopes: CardScope[];
  /**
   * OPTIONAL. Called at submit for every slot of every approval step. Return null to keep the
   * slot as configured, or a SlotExpansion to replace it. Cards without this hook behave exactly
   * as before.
   */
  expandSlot?(ctx: CardCtx, scope: Scope, slot: RoleSlotDef, subject: unknown, subjectRef: string): Promise<SlotExpansion | null>;
  /**
   * OPTIONAL (19-Nov-2026). Lets a host admin (ctx.actor.isAdmin) decide the ACTIVE step in place
   * of its assigned approvers, even when those approvers exist. Asked only when the admin is not
   * an approver of the step and the step is not stuck (the stuck-step rule needs no hook). On
   * approve, the whole step is completed whatever its rule; the decision is recorded as an admin
   * override. Cards without this hook keep the narrow rule: admins decide stuck steps only.
   */
  adminMayDecide?(ctx: CardCtx, info: { scope: Scope; classification: string; subjectRef: string; actor: { userId: string; role: string | null } }): Promise<boolean>;
  /**
   * OPTIONAL (Step D — Deactivation Permits). Controls whether a host admin may rescue an empty/stuck step
   * whose remaining slots resolved to zero approvers. When omitted, defaults to true (existing behavior).
   */
  adminMayRescueEmptyStep?(ctx: CardCtx, info: { scope: Scope; classification: string; subjectRef: string; actor: { userId: string; role: string | null } }): Promise<boolean>;
  /**
   * OPTIONAL (Step D — Deactivation Permits). Validates a workflow definition before saving (e.g. refusing
   * disallowed roles like Sail Admin on specific scopes). Throw EngineError to refuse.
   */
  validateWorkflow?(ctx: CardCtx, def: WorkflowDefInput): Promise<void>;
  /**
   * OPTIONAL (19-Nov-2026). Called after the engine has confirmed the actor may decide, BEFORE
   * anything is recorded. Throw an EngineError to refuse the decision (nothing is written, the
   * request stays as it was). Use it for the module's own preconditions, so an approval is never
   * recorded and then left unapplied. `completesRequest` = this approve would finish the request.
   */
  beforeDecide?(ctx: CardCtx, info: { scope: Scope; classification: string; subjectRef: string; decision: 'approve' | 'reject';
    remarks: string | null; completesRequest: boolean; actor: { userId: string; role: string | null } }): Promise<void>;
  /** Roles offered to the builder + resolved for slots. Stable ids, display labels. */
  listRoles(ctx: CardCtx, scope: Scope): Promise<RoleOption[]>;
  /** Maps a subject to one of the scope's classification ids. */
  classify(ctx: CardCtx, scope: Scope, subject: unknown): Promise<string>;
  /** User ids currently holding the role (per tenant / vessel as the card sees fit). */
  resolveApprovers(ctx: CardCtx, scope: Scope, roleId: string, subjectRef: string): Promise<string[]>;
  /** Fired EXACTLY once when a request reaches a terminal state. Must be idempotent. */
  onDecision(ctx: CardCtx, notice: DecisionNotice): Promise<void>;
  /** Optional notification hook on step activation. */
  onPending?(ctx: CardCtx, evt: { requuid: string; scope: Scope; subjectRef: string; nodeKey: string; approverUserIds: string[] }): Promise<void>;
}
