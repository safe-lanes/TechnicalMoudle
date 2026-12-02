import { useEffect, useRef, useState } from "react";
import { FORM_LIBRARY_MAX_FILE_BYTES, type FormLibraryFormView } from "@shared/pmsFormLibraryContracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FileText, Upload } from "lucide-react";
import { FORM_FILE_ACCEPT, formatFileSize, formatRevisionDate } from "@/lib/formLibraryApi";

interface Props {
  open: boolean;
  form: FormLibraryFormView | null;
  busy?: boolean;
  saveError?: string;
  onClose: () => void;
  onUpload: (file: File) => void;
}

/** Attach: upload the form's file. The system makes it the next revision; the previous revision is kept. */
export default function FormLibraryAttachDialog({ open, form, busy, saveError, onClose, onUpload }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setFile(null); setError("");
    if (input.current) input.current.value = "";
  }, [open, form]);

  const choose = (chosen: File | null) => {
    setError(""); setFile(null);
    if (!chosen) return;
    if (!/\.(docx|xlsx)$/i.test(chosen.name)) { setError("Only Word (.docx) or Excel (.xlsx) files without macros can be used as forms."); return; }
    if (chosen.size > FORM_LIBRARY_MAX_FILE_BYTES) { setError(`The file is larger than ${FORM_LIBRARY_MAX_FILE_BYTES / 1024 / 1024} MB.`); return; }
    setFile(chosen);
  };
  const current = form?.currentRevision ?? null;
  const next = current ? current.revisionNo + 1 : 0;

  return (
    <Dialog open={open} onOpenChange={(value) => !value && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="text-lg">Attach form file</DialogTitle>
          <DialogDescription className="text-sm">{form ? `${form.formId} · ${form.formName}` : ""}</DialogDescription>
        </DialogHeader>
        <div className="rounded-md border bg-muted/40 p-3 text-sm">
          <div className="text-xs text-muted-foreground">Current file</div>
          {current
            ? <div className="mt-1 flex flex-wrap items-center gap-2"><FileText className="h-4 w-4 text-muted-foreground" /><span>{current.fileName}</span>
              <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-800">Rev {current.revisionNo}</span>
              <span className="text-xs text-muted-foreground">{formatRevisionDate(current.revisionDate)} · {formatFileSize(current.fileSize)}</span></div>
            : <div className="mt-1 text-muted-foreground">No file yet.</div>}
        </div>
        <div className="rounded-md border border-dashed p-4 text-sm">
          <div className="mb-2 flex items-center gap-2 font-semibold"><Upload className="h-4 w-4" />Upload {current ? "a new revision" : "the form file"}</div>
          <input ref={input} type="file" accept={FORM_FILE_ACCEPT} onChange={(e) => choose(e.target.files?.[0] ?? null)} data-testid="input-attach-file" />
          <p className="mt-2 text-xs text-muted-foreground">One Word (.docx) or Excel (.xlsx) file without macros, up to {FORM_LIBRARY_MAX_FILE_BYTES / 1024 / 1024} MB.</p>
          {file && <p className="mt-2 text-xs">{file.name} · {formatFileSize(file.size)} will be saved as <strong>Rev {next}</strong> with today's date.{current ? ` Rev ${current.revisionNo} is kept in the revision history.` : ""}</p>}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {saveError && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{saveError}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!file || busy} onClick={() => file && onUpload(file)} data-testid="button-upload-revision">{busy ? "Uploading…" : `Upload as Rev ${next}`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
