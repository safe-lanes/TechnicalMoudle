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
