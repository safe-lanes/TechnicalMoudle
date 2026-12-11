/**
 * Forms Master, reworked (mig 198, 2-Dec-2026): shared contracts of the form library.
 * Requirement: Jeevan's Form Integration plan v8, Stage 1.
 */
import { z } from "zod";

/** Fixed categories. The category decides the Job section: A3.2 (safety) or A3.3 (operational). */
export const FORM_LIBRARY_CATEGORIES = ["safety", "operational"] as const;
export type FormLibraryCategory = (typeof FORM_LIBRARY_CATEGORIES)[number];
export const FORM_LIBRARY_CATEGORY_LABELS: Record<FormLibraryCategory, string> = {
  safety: "Safety Checklists / Forms",
  operational: "Operational Checklists / Forms",
};

/** One Word or Excel file per form, without macros, at most 10 MB. */
export const FORM_LIBRARY_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const FORM_LIBRARY_FILE_TYPES = {
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
} as const;
export type FormLibraryFileExtension = keyof typeof FORM_LIBRARY_FILE_TYPES;

const trimmed = (max: number) =>
  z.string().transform((value) => value.replace(/\s+/g, " ").trim()).pipe(z.string().min(1).max(max));

export const formLibraryFormInput = z.object({
  formId: trimmed(50),
  formName: trimmed(200),
  groupUuid: z.string().uuid().nullable().optional(),
  category: z.enum(FORM_LIBRARY_CATEGORIES),
}).strict();
export type FormLibraryFormInput = z.infer<typeof formLibraryFormInput>;

export const formLibraryGroupInput = z.object({ groupName: trimmed(100) }).strict();
export type FormLibraryGroupInput = z.infer<typeof formLibraryGroupInput>;

export const formLibraryListInput = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20),
  search: z.string().max(200).default(""),
  /** A group uuid, or "none" for forms without a group. */
  group: z.union([z.string().uuid(), z.literal("none")]).optional(),
  category: z.enum(FORM_LIBRARY_CATEGORIES).optional(),
}).strict();
export type FormLibraryListInput = z.infer<typeof formLibraryListInput>;

export interface FormLibraryGroupView {
  flguuid: string; groupKey: string; groupName: string; displayOrder: number;
}
export interface FormLibraryRevisionView {
  flruuid: string; revisionNo: number; revisionDate: string; fileName: string; fileSize: number;
  isCurrent: boolean; uploadedByName: string | null;
}
export interface FormLibraryFormView {
  fluuid: string; formId: string; formName: string; category: FormLibraryCategory; categoryLabel: string;
  groupUuid: string | null; groupKey: string | null; groupName: string | null; formType: string;
  /** The current revision; null while the form has no file yet. */
  currentRevision: FormLibraryRevisionView | null;
  /** Number of active Jobs that use the form. Form ID is locked and Delete is blocked while it is above zero. */
  jobCount: number;
}
export interface FormLibraryFormDetails extends FormLibraryFormView {
  /** Newest first. */
  revisions: FormLibraryRevisionView[];
}
export interface FormLibraryList {
  forms: FormLibraryFormView[]; total: number; page: number; pageSize: number;
  capabilities: { create: boolean; edit: boolean; delete: boolean };
}

// ── Forms on the Job (Job form section A3, mig 199) ─────────────────────────────────────────────

/** "When needed": the four levels a form can have on a Job. */
export const FORM_LEVELS = ["office_approval", "attach_before_start", "attach_before_submit", "optional"] as const;
export type FormLevel = (typeof FORM_LEVELS)[number];
export const FORM_LEVEL_INFO: Record<FormLevel, { label: string; description: string; steps: string; dot: string }> = {
  office_approval: {
    label: "Office Approval Before Starting Work",
    description: "Crew completes the form before starting work. The office approves before work can be recorded.",
    steps: "Complete form → Office approves → Do the work", dot: "#F97316",
  },
  attach_before_start: {
    label: "Attach Before Starting Work",
    description: "Crew completes the form before starting work. No approval.",
    steps: "Complete form → Do the work", dot: "#3B82F6",
  },
  attach_before_submit: {
    label: "Attach Before Submitting Work",
    description: "Crew completes the form after the work, before submitting. No approval.",
    steps: "Do the work → Complete form → Submit", dot: "#22C55E",
  },
  optional: {
    label: "Optional",
    description: "Available if needed. Nothing is blocked.",
    steps: "Not required", dot: "#9CA3AF",
  },
};

/** Add forms to a Job: each chosen form must come with its level (it starts blank on the screen). */
export const jobFormAddInput = z.object({
  items: z.array(z.object({ formUuid: z.string().uuid(), whenNeeded: z.enum(FORM_LEVELS) }).strict()).min(1).max(50),
}).strict();
export type JobFormAddInput = z.infer<typeof jobFormAddInput>;
export const jobFormConfigureInput = z.object({ whenNeeded: z.enum(FORM_LEVELS) }).strict();

export interface JobFormRequirementView {
  jfruuid: string; jobId: string; formUuid: string; formId: string; formName: string;
  section: FormLibraryCategory; whenNeeded: FormLevel; whenNeededLabel: string;
  /** Numbering inside the Job form: 1, 2, 3 ... in the order added, per section. */
  position: number;
  sourceRevisionNo: number; fileName: string; fileSize: number;
  /** false while the Job's copy of the file has not reached this installation yet (it arrives by sync). */
  fileAvailable: boolean;
}
export interface JobFormRequirementList {
  safety: JobFormRequirementView[]; operational: JobFormRequirementView[];
  /** Whether the forms of this Job can be changed here (office installation, Office user, vessel Job). */
  canEdit: boolean;
  /** Why the level Office Approval Before Starting Work cannot be chosen on this Job; null when it can. */
  officeApprovalBlockedReason: string | null;
}
/** Forms Master → Job link: one active Job that uses the form. */
export interface FormLibraryJobLink {
  juuid: string; jobNo: string; componentName: string | null; jobTitle: string; jobInterval: string; whenNeededLabel: string;
}

// ── Forms on the Work Order (Work Order section B1, mig 200) ─────────────────────────────────────

export const WO_FORM_STATES = ["blank", "draft", "completed"] as const;
export type WorkOrderFormState = (typeof WO_FORM_STATES)[number];
export const WO_FORM_APPROVAL = ["none", "awaiting", "approved", "rejected", "revoked"] as const;
export type WorkOrderFormApproval = (typeof WO_FORM_APPROVAL)[number];

/** Work Order statuses in which the crew is still working on the Work Order (forms can be filled). */
export const WO_FORM_OPEN_STATUSES = ["Active", "Due", "Due (Grace P)", "Overdue", "Postponed", "Rejected", "Reopened"] as const;

export const workOrderFormReasonInput = z.object({
  reason: z.string().transform((v) => v.replace(/\s+/g, " ").trim()).pipe(z.string().min(3, "A reason is required.").max(500)),
}).strict();

/** What blocks the crew, worked out by the server from the forms of the Work Order. */
export interface WorkOrderFormGate {
  /** false = recording the work (B2) is locked; `workLockReason` says why. */
  workAllowed: boolean; workLockReason: string | null;
  /** false = the Work Order cannot be submitted yet; `submitBlockReasons` lists the forms. */
  submitAllowed: boolean; submitBlockReasons: string[];
  /** Forms unlocked by a Master override whose office decision is still open or negative. */
  overrideWarnings: string[];
}
export interface WorkOrderFormEventView {
  event: string; label: string; versionNo: number | null; remarks: string | null;
  actorName: string | null; actorPosition: string | null; occurredAt: string;
}
export interface WorkOrderFormView {
  wofuuid: string; workOrderId: string; formId: string; formName: string;
  section: FormLibraryCategory; whenNeeded: FormLevel; whenNeededLabel: string;
  /** Numbering inside the Work Order: 1, 2, 3 ... per section. */
  position: number; copyNo: number;
  state: WorkOrderFormState; stateLabel: string;
  approvalStatus: WorkOrderFormApproval;
  /** One line for the row: "Blank", "Draft, not completed", "Completed", "Awaiting approval", "Approved - form is locked" ... */
  statusLine: string;
  /** Whether the form counts as attached for its level. */
  satisfied: boolean;
  required: boolean;
  revisionNo: number | null; fileName: string | null; fileSize: number | null;
  /** false while the file to show has not reached this installation yet (it arrives by sync). */
  fileAvailable: boolean;
  completedAt: string | null; completedByName: string | null;
  /** Last save of the current file on this installation (who and when); null for a Blank form or when not known here. */
  lastSaved: { at: string; byName: string | null } | null;
  override: { at: string; byName: string | null; reason: string | null } | null;
  /** What the signed-in user may do with this form here and now. */
  can: { edit: boolean; upload: boolean; complete: boolean; reopen: boolean; discard: boolean; addCopy: boolean; download: boolean; removeCopy: boolean };
  /** Why the form cannot be edited, in plain words; null when it can. */
  lockedReason: string | null;
  history: WorkOrderFormEventView[];
  /** Office approval of the form (only for Office Approval Before Starting Work). */
  approval: WorkOrderFormApprovalView;
  /**
   * Work Order Batching: set on a form row of a Master work order that is filled for its batch. `level` is the
   * strictest "When needed" setting among the work orders of the batch; `decidable` are the copies on the
   * Inherited work orders that wait for the office approval of the signed-in user.
   */
  batch?: {
    masterId: string; key: string; level: FormLevel; levelLabel: string; requiredBy: string[];
    awaiting: number; decidable: Array<{ wofuuid: string; workOrderNo: string | null }>;
  };
}
export interface WorkOrderFormApprovalView {
  /** workflow = a request is running or has run · none = no approval needed or not started · office = this is a vessel. */
  mode: 'workflow' | 'none' | 'office';
  rule: 'any' | 'all' | null;
  roles: Array<{ roleName: string; state: 'waiting' | 'approved' | 'rejected' | 'not-required'; byName: string | null; at: string | null; remarks: string | null; noApprover: boolean }>;
  canDecide: boolean; canRevoke: boolean; canOverride: boolean;
  note: string | null;
}
export interface WorkOrderFormList {
  safety: WorkOrderFormView[]; operational: WorkOrderFormView[];
  gate: WorkOrderFormGate;
  /** true on the installation that owns the Work Order's forms (where the crew fills them). */
  editableHere: boolean;
}
