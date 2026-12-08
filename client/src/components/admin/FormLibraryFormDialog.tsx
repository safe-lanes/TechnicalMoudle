import { useEffect, useRef, useState } from "react";
import {
  FORM_LIBRARY_CATEGORIES, FORM_LIBRARY_CATEGORY_LABELS, FORM_LIBRARY_MAX_FILE_BYTES, formLibraryFormInput,
  type FormLibraryCategory, type FormLibraryFormDetails, type FormLibraryGroupView,
} from "@shared/pmsFormLibraryContracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Download, Eye, FileText, Lock } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { viewFormInHelper } from "@/lib/formHelperLauncher";
import { downloadAuthedFile } from "@/lib/authedDownload";
import { FORM_FILE_ACCEPT, FORM_LIBRARY_API, formatFileSize, formatRevisionDate, revisionDownloadUrl } from "@/lib/formLibraryApi";

export interface FormLibraryFormValue {
  formId: string; formName: string; category: FormLibraryCategory; groupUuid: string | null; file: File | null;
}
interface Props {
  open: boolean;
  /** "add" has no form; "edit" and "view" show the form with its revision history. */
  mode: "add" | "edit" | "view";
  form?: FormLibraryFormDetails | null;
  groups: FormLibraryGroupView[];
  busy?: boolean;
  saveError?: string;
  onClose: () => void;
  onSave: (value: FormLibraryFormValue) => void;
}

const labelClass = "text-sm font-semibold";
const selectClass = "mt-1 h-10 w-full rounded-md border bg-background px-3 text-sm font-normal disabled:opacity-70";

export default function FormLibraryFormDialog({ open, mode, form, groups, busy, saveError, onClose, onSave }: Props) {
  const { toast } = useToast();
  const [formId, setFormId] = useState("");
  const [formName, setFormName] = useState("");
  const [category, setCategory] = useState<FormLibraryCategory | "">("");
  const [groupUuid, setGroupUuid] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const readOnly = mode === "view";
  const idLocked = mode !== "add" && (form?.jobCount ?? 0) > 0;

  useEffect(() => {
    if (!open) return;
    setFormId(form?.formId ?? ""); setFormName(form?.formName ?? "");
    setCategory(form?.category ?? ""); setGroupUuid(form?.groupUuid ?? "");
    setFile(null); setError("");
    if (fileInput.current) fileInput.current.value = "";
  }, [open, form]);

  const chooseFile = (chosen: File | null) => {
    setError("");
    if (chosen && !/\.(docx|xlsx)$/i.test(chosen.name)) {
      setFile(null); setError("Only Word (.docx) or Excel (.xlsx) files without macros can be used as forms.");
      if (fileInput.current) fileInput.current.value = "";
      return;
    }
    if (chosen && chosen.size > FORM_LIBRARY_MAX_FILE_BYTES) {
      setFile(null); setError(`The file is larger than ${FORM_LIBRARY_MAX_FILE_BYTES / 1024 / 1024} MB.`);
      if (fileInput.current) fileInput.current.value = "";
      return;
    }
    setFile(chosen);
  };

  const submit = () => {
    const parsed = formLibraryFormInput.safeParse({ formId, formName, category, groupUuid: groupUuid || null });
    if (!parsed.success) { setError("Enter the Form ID, the Form Name and choose a Category."); return; }
    setError("");
    onSave({ ...parsed.data, groupUuid: parsed.data.groupUuid ?? null, file });
  };

  const title = mode === "add" ? "Add form" : mode === "edit" ? "Edit form" : "View form";
  const description = mode === "add"
    ? "Enter the form details and attach its Word or Excel file. The file is saved as Rev 0."
    : mode === "edit" ? "Change the form details. To replace the file, use Attach in the list; it creates the next revision."
    : "Form details and revision history.";

  return (
    <Dialog open={open} onOpenChange={(value) => !value && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-lg">{title}</DialogTitle>
          <DialogDescription className="text-sm">{description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className={labelClass}>Form ID: <span className="text-destructive">*</span>
            <Input maxLength={50} value={formId} readOnly={readOnly || idLocked} onChange={(e) => setFormId(e.target.value)}
              className={`mt-1 font-normal ${readOnly || idLocked ? "bg-muted" : ""}`} data-testid="input-form-id" />
            {idLocked && !readOnly && <span className="mt-1 flex items-center gap-1 text-xs font-normal text-muted-foreground"><Lock className="h-3 w-3" />Locked: the form is used in a Job.</span>}
          </label>
          <label className={labelClass}>Form Name: <span className="text-destructive">*</span>
            <Input maxLength={200} value={formName} readOnly={readOnly} onChange={(e) => setFormName(e.target.value)}
              className={`mt-1 font-normal ${readOnly ? "bg-muted" : ""}`} data-testid="input-form-name" />
          </label>
          <label className={labelClass}>Group:
            <select value={groupUuid} disabled={readOnly} onChange={(e) => setGroupUuid(e.target.value)} className={selectClass} data-testid="select-form-group">
              <option value="">No group</option>
              {groups.map((g) => <option key={g.flguuid} value={g.flguuid}>{g.groupKey}. {g.groupName}</option>)}
            </select>
          </label>
          <label className={labelClass}>Category: <span className="text-destructive">*</span>
            <select value={category} disabled={readOnly} onChange={(e) => setCategory(e.target.value as FormLibraryCategory)} className={selectClass} data-testid="select-form-category">
              <option value="">Select category</option>
              {FORM_LIBRARY_CATEGORIES.map((c) => <option key={c} value={c}>{FORM_LIBRARY_CATEGORY_LABELS[c]}</option>)}
            </select>
          </label>
          <div className="sm:col-span-2">
            <div className={labelClass}>Form option:</div>
            <div className="mt-1 flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2"><input type="radio" checked readOnly />File Attachment</label>
              <label className="flex items-center gap-2 text-muted-foreground"><input type="radio" disabled />Form Builder <span className="rounded bg-muted px-1.5 py-0.5 text-xs">Coming soon</span></label>
            </div>
          </div>
          {mode === "add" && <div className="sm:col-span-2">
            <div className={labelClass}>Form file:</div>
            <div className="mt-1 rounded-md border border-dashed p-4 text-sm">
              <input ref={fileInput} type="file" accept={FORM_FILE_ACCEPT} onChange={(e) => chooseFile(e.target.files?.[0] ?? null)} data-testid="input-form-file" />
              <p className="mt-2 text-xs text-muted-foreground">One Word (.docx) or Excel (.xlsx) file without macros, up to {FORM_LIBRARY_MAX_FILE_BYTES / 1024 / 1024} MB. The file can also be attached later.</p>
              {file && <p className="mt-1 text-xs">{file.name} · {formatFileSize(file.size)}</p>}
            </div>
          </div>}
        </div>

        {mode !== "add" && form && <section className="rounded-md border">
          <h3 className="border-b px-4 py-2 text-sm font-semibold" style={{ color: "#1E3A5F" }}>Revision history</h3>
          {form.revisions.length === 0
            ? <p className="p-4 text-sm text-muted-foreground">No file yet. Use Attach in the list to upload the form's file.</p>
            : <table className="w-full text-left text-sm">
              <thead className="bg-muted/70 text-xs uppercase tracking-wide text-muted-foreground"><tr>
                <th className="px-3 py-2">Revision</th><th className="px-3 py-2">File</th><th className="px-3 py-2">Revision Date</th><th className="px-3 py-2">Uploaded By</th><th className="px-3 py-2">View / Download</th>
              </tr></thead>
              <tbody className="divide-y">{form.revisions.map((r) => <tr key={r.flruuid}>
                <td className="px-3 py-2 whitespace-nowrap">Rev {r.revisionNo}{r.isCurrent && <span className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-800">Current</span>}</td>
                <td className="px-3 py-2"><span className="inline-flex items-center gap-1"><FileText className="h-4 w-4 text-muted-foreground" />{r.fileName}</span> <span className="text-xs text-muted-foreground">{formatFileSize(r.fileSize)}</span></td>
                <td className="px-3 py-2 whitespace-nowrap">{formatRevisionDate(r.revisionDate)}</td>
                <td className="px-3 py-2">{r.uploadedByName || "—"}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  <Button size="icon" variant="ghost" aria-label={`View Rev ${r.revisionNo}`} title="View: open read-only in Word or Excel" data-testid={`button-view-revision-${r.revisionNo}`}
                    onClick={() => void viewFormInHelper(`${FORM_LIBRARY_API}/revisions/${encodeURIComponent(r.flruuid)}/view-sessions`, toast,
                      () => void downloadAuthedFile(revisionDownloadUrl(r.flruuid), r.fileName).catch(() => setError("The file could not be downloaded.")))}><Eye className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" aria-label={`Download Rev ${r.revisionNo}`} title="Download"
                    onClick={() => void downloadAuthedFile(revisionDownloadUrl(r.flruuid), r.fileName).catch(() => setError("The file could not be downloaded."))}><Download className="h-4 w-4" /></Button></td>
              </tr>)}</tbody>
            </table>}
        </section>}

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {saveError && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{saveError}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{readOnly ? "Close" : "Cancel"}</Button>
          {!readOnly && <Button onClick={submit} disabled={busy} data-testid="button-save-form">{busy ? "Saving…" : mode === "add" ? "Add form" : "Save"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
