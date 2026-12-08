/**
 * Job form, section A3: Required Safety Checklists / Forms (A3.2) and Required Operational Checklists / Forms (A3.3).
 * Jeevan's Form Integration plan v8, Stage 2 (mig 199).
 *  - View: number, form name (hover: the "When needed" level, its description and the order of steps), download.
 *  - Edit (office, Office user): Add Form per section (tick forms, choose the level for each), Configure, Remove.
 * Changes are saved at once (like Work Instructions) and apply to Work Orders generated afterwards.
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FORM_LEVELS, FORM_LEVEL_INFO, FORM_LIBRARY_CATEGORY_LABELS,
  type FormLevel, type FormLibraryCategory, type FormLibraryList, type JobFormRequirementList, type JobFormRequirementView,
} from "@shared/pmsFormLibraryContracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Download, Eye, Info, Plus, Settings2, Trash2 } from "lucide-react";
import { viewFormInHelper } from "@/lib/formHelperLauncher";
import { useToast } from "@/hooks/use-toast";
import { downloadAuthedFile } from "@/lib/authedDownload";
import { formLibraryError, formLibraryListUrl, revisionDownloadUrl } from "@/lib/formLibraryApi";

const API = "/technical/api";
const SECTIONS: Array<{ key: FormLibraryCategory; number: string; title: string }> = [
  { key: "safety", number: "A3.2", title: "Required Safety Checklists / Forms" },
  { key: "operational", number: "A3.3", title: "Required Operational Checklists / Forms" },
];

async function send<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, credentials: "include", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(await formLibraryError(res));
  return res.json() as Promise<T>;
}

function LevelDot({ level }: { level: FormLevel }) {
  return <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: FORM_LEVEL_INFO[level]?.dot ?? "#9CA3AF" }} aria-hidden="true" />;
}
export function LevelChip({ level }: { level: FormLevel }) {
  return <span className="inline-flex items-center gap-1.5 rounded-full border bg-white px-2 py-0.5 text-xs text-gray-700"><LevelDot level={level} />{FORM_LEVEL_INFO[level]?.label ?? level}</span>;
}

function LevelSelect({ value, onChange, blockedReason, testId }: { value: FormLevel | ""; onChange: (v: FormLevel | "") => void; blockedReason: string | null; testId?: string }) {
  return <select value={value} onChange={(e) => onChange(e.target.value as FormLevel | "")} aria-label="When needed" data-testid={testId}
    className="h-9 w-full rounded-md border bg-background px-2 text-sm">
    <option value="">Select when needed</option>
    {FORM_LEVELS.map((l) => <option key={l} value={l} disabled={l === "office_approval" && !!blockedReason}>{FORM_LEVEL_INFO[l].label}</option>)}
  </select>;
}

interface Props { jobId: string | undefined; isEditMode: boolean }

export default function JobFormsSection({ jobId, isEditMode }: Props) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const listUrl = jobId ? `${API}/jobs/${encodeURIComponent(jobId)}/form-requirements` : null;
  const list = useQuery<JobFormRequirementList>({ queryKey: [listUrl], enabled: !!listUrl });
  const [addTo, setAddTo] = useState<FormLibraryCategory | null>(null);
  const [configure, setConfigure] = useState<JobFormRequirementView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const data = list.data;
  const canEdit = isEditMode && !!data?.canEdit;
  const blockedReason = data?.officeApprovalBlockedReason ?? null;
  const refresh = () => qc.invalidateQueries({ queryKey: [listUrl] });

  const act = async (action: () => Promise<unknown>, done: string, after?: () => void) => {
    setBusy(true); setError("");
    try { await action(); after?.(); await refresh(); toast({ title: done }); }
    catch (e) { setError(e instanceof Error ? e.message : "The change could not be saved."); }
    finally { setBusy(false); }
  };
  const remove = (row: JobFormRequirementView) => {
    void (async () => {
      try { await send("DELETE", `${listUrl}/${row.jfruuid}`); await refresh(); toast({ title: "Form removed from this Job" }); }
      catch (e) { toast({ title: "The form was not removed", description: e instanceof Error ? e.message : undefined, variant: "destructive" }); }
    })();
  };
  const download = (row: JobFormRequirementView) => {
    void downloadAuthedFile(`${API}/job-form-requirements/${row.jfruuid}/download`, row.fileName)
      .catch(() => toast({ title: "The form file is not available yet", description: "It arrives by sync.", variant: "destructive" }));
  };

  if (!jobId) return null;
  return <TooltipProvider delayDuration={150}>
    <div className="space-y-3" data-testid="job-forms-section">
      {SECTIONS.map((section) => {
        const rows = data?.[section.key] ?? [];
        return <div key={section.key}>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-gray-700">{section.number} {section.title}:</h3>
            {canEdit && <Button type="button" variant="outline" size="sm" onClick={() => { setError(""); setAddTo(section.key); }} data-testid={`button-add-form-${section.key}`}>
              <Plus className="mr-1 h-4 w-4" />Add Form</Button>}
          </div>
          {list.isLoading ? <p className="ml-4 text-sm italic text-gray-500">Loading…</p>
            : list.error ? <p className="ml-4 text-sm text-destructive">The forms of this Job could not be loaded.</p>
            : rows.length === 0 ? <p className="ml-4 text-sm italic text-gray-500">No forms required</p>
            : <ul className="ml-4 space-y-1 text-sm text-gray-700">
              {rows.map((row) => <li key={row.jfruuid} className="flex flex-wrap items-center gap-2" data-testid={`job-form-${row.formId}`}>
                <span className="w-14 shrink-0 text-gray-500">{section.number}.{row.position}</span>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button type="button" className="min-w-0 cursor-help text-left underline decoration-dotted underline-offset-4">{row.formName}</button>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">
                    <div className="flex items-center gap-1.5 font-semibold"><LevelDot level={row.whenNeeded} />{row.whenNeededLabel}</div>
                    <div className="mt-1 text-xs">{FORM_LEVEL_INFO[row.whenNeeded]?.description}</div>
                    <div className="mt-1 text-xs opacity-80">{FORM_LEVEL_INFO[row.whenNeeded]?.steps}</div>
                    <div className="mt-1 text-xs opacity-80">{row.formId} · Rev {row.sourceRevisionNo}</div>
                  </TooltipContent>
                </Tooltip>
                <Button type="button" size="icon" variant="ghost" className="h-7 w-7" title={row.fileAvailable ? "View: open read-only in Word or Excel" : "The form file has not arrived yet"}
                  aria-label={`View ${row.formName}`} disabled={!row.fileAvailable} data-testid={`button-view-job-form-${row.formId}`}
                  onClick={() => void viewFormInHelper(`${API}/job-form-requirements/${row.jfruuid}/view-sessions`, toast, () => download(row))}><Eye className="h-4 w-4" /></Button>
                <Button type="button" size="icon" variant="ghost" className="h-7 w-7" title={row.fileAvailable ? "Download the form" : "The form file has not arrived yet"}
                  aria-label={`Download ${row.formName}`} disabled={!row.fileAvailable} onClick={() => download(row)}><Download className="h-4 w-4" /></Button>
                {canEdit && <>
                  <LevelChip level={row.whenNeeded} />
                  <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => { setError(""); setConfigure(row); }} data-testid={`button-configure-${row.formId}`}>
                    <Settings2 className="mr-1 h-4 w-4" />Configure</Button>
                  <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-destructive" onClick={() => remove(row)} data-testid={`button-remove-${row.formId}`}>
                    <Trash2 className="mr-1 h-4 w-4" />Remove</Button>
                </>}
              </li>)}
            </ul>}
        </div>;
      })}
      {isEditMode && data && !data.canEdit && <p className="flex items-center gap-1 text-xs text-gray-500"><Info className="h-3 w-3" />Forms are added to Jobs in the office.</p>}
    </div>

    {addTo && listUrl && <AddFormsDialog section={addTo} existing={[...(data?.safety ?? []), ...(data?.operational ?? [])]} blockedReason={blockedReason}
      busy={busy} error={error} onClose={() => { setAddTo(null); setError(""); }}
      onAdd={(items) => act(() => send("POST", listUrl, { items }), items.length === 1 ? "Form added to the Job" : `${items.length} forms added to the Job`, () => setAddTo(null))} />}
    {configure && listUrl && <ConfigureDialog row={configure} blockedReason={blockedReason} busy={busy} error={error}
      onClose={() => { setConfigure(null); setError(""); }}
      onSave={(whenNeeded) => act(() => send("PUT", `${listUrl}/${configure.jfruuid}`, { whenNeeded }), "Form updated", () => setConfigure(null))} />}
  </TooltipProvider>;
}

/** Why "Office Approval Before Starting Work" cannot be chosen: always shown, so the greyed option is explained. */
function BlockedNotice({ reason }: { reason: string }) {
  return <p className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="office-approval-blocked-notice">
    <Info className="mt-0.5 h-4 w-4 shrink-0" /><span>"Office Approval Before Starting Work" is not available: {reason}</span></p>;
}

function ReviewerError({ reason }: { reason: string | null }) {
  if (!reason) return null;
  return <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive" data-testid="office-reviewer-error">{reason}</p>;
}

function AddFormsDialog({ section, existing, blockedReason, busy, error, onClose, onAdd }: {
  section: FormLibraryCategory; existing: JobFormRequirementView[]; blockedReason: string | null; busy: boolean; error: string;
  onClose: () => void; onAdd: (items: Array<{ formUuid: string; whenNeeded: FormLevel }>) => void;
}) {
  const number = section === "safety" ? "A3.2" : "A3.3";
  const library = useQuery<FormLibraryList>({ queryKey: [formLibraryListUrl({ category: section, pageSize: 200 })] });
  const [chosen, setChosen] = useState<Record<string, FormLevel | "">>({});
  useEffect(() => { setChosen({}); }, [section]);
  const added = useMemo(() => new Set(existing.map((r) => r.formUuid)), [existing]);
  const forms = library.data?.forms ?? [];
  const picked = Object.entries(chosen);
  const ready = picked.length > 0 && picked.every(([, level]) => level !== "");
  const wantsApproval = picked.some(([, level]) => level === "office_approval");

  return <Dialog open onOpenChange={(v) => !v && onClose()}>
    <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
      <DialogHeader>
        <DialogTitle className="text-lg">Add forms to {number}</DialogTitle>
        <DialogDescription className="text-sm">{FORM_LIBRARY_CATEGORY_LABELS[section]} from the Forms Master. Tick a form and choose when it is needed.</DialogDescription>
      </DialogHeader>
      <div className="rounded-md border">
        {library.isLoading && <p className="p-4 text-sm text-muted-foreground">Loading…</p>}
        {library.error && <p className="p-4 text-sm text-destructive">The Forms Master could not be loaded.</p>}
        {!library.isLoading && !library.error && forms.length === 0 && <p className="p-4 text-sm text-muted-foreground">No forms of this category in the Forms Master yet.</p>}
        {forms.map((form) => {
          const isAdded = added.has(form.fluuid);
          const noFile = !form.currentRevision;
          const isChosen = form.fluuid in chosen;
          return <div key={form.fluuid} className={`flex flex-wrap items-center gap-3 border-b px-3 py-2 last:border-b-0 ${isAdded || noFile ? "opacity-60" : ""}`} data-testid={`pick-form-${form.formId}`}>
            <input type="checkbox" checked={isAdded || isChosen} disabled={isAdded || noFile} aria-label={`Select ${form.formName}`}
              onChange={(e) => setChosen((prev) => { const next = { ...prev }; if (e.target.checked) next[form.fluuid] = ""; else delete next[form.fluuid]; return next; })} />
            <div className="min-w-0 flex-1">
              <div className="text-sm">{form.formName} <span className="text-xs text-muted-foreground">{form.formId}</span></div>
              <div className="text-xs text-muted-foreground">{form.groupName ? `${form.groupKey}. ${form.groupName}` : "No group"}{isAdded ? " · already on this Job" : noFile ? " · no file yet in the Forms Master" : ""}</div>
            </div>
            {form.currentRevision && <Button type="button" size="icon" variant="ghost" className="h-7 w-7" aria-label={`Download ${form.formName}`} title="Download to check the form"
              onClick={() => void downloadAuthedFile(revisionDownloadUrl(form.currentRevision!.flruuid), form.currentRevision!.fileName).catch(() => undefined)}><Download className="h-4 w-4" /></Button>}
            {isChosen && <div className="w-64"><LevelSelect value={chosen[form.fluuid]} blockedReason={blockedReason} testId={`select-level-${form.formId}`}
              onChange={(level) => setChosen((prev) => ({ ...prev, [form.fluuid]: level }))} /></div>}
          </div>;
        })}
      </div>
      {blockedReason && <BlockedNotice reason={blockedReason} />}
      {wantsApproval && <ReviewerError reason={blockedReason} />}
      {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="button" disabled={!ready || busy || (wantsApproval && !!blockedReason)} data-testid="button-add-forms-confirm"
          onClick={() => onAdd(picked.map(([formUuid, level]) => ({ formUuid, whenNeeded: level as FormLevel })))}>
          {busy ? "Adding…" : `Add ${picked.length || ""} form${picked.length === 1 ? "" : "s"} to ${number}`}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function ConfigureDialog({ row, blockedReason, busy, error, onClose, onSave }: {
  row: JobFormRequirementView; blockedReason: string | null; busy: boolean; error: string; onClose: () => void; onSave: (level: FormLevel) => void;
}) {
  const [level, setLevel] = useState<FormLevel | "">(row.whenNeeded);
  useEffect(() => { setLevel(row.whenNeeded); }, [row]);
  const info = level ? FORM_LEVEL_INFO[level] : null;
  return <Dialog open onOpenChange={(v) => !v && onClose()}>
    <DialogContent className="max-w-lg">
      <DialogHeader>
        <DialogTitle className="text-lg">Configure form</DialogTitle>
        <DialogDescription className="text-sm">{row.formId} · {row.formName}</DialogDescription>
      </DialogHeader>
      <label className="text-sm font-semibold">When needed: <span className="text-destructive">*</span>
        <div className="mt-1 font-normal"><LevelSelect value={level} onChange={setLevel} blockedReason={blockedReason} testId="select-configure-level" /></div>
      </label>
      {info && <div className="rounded-md border bg-muted/40 p-3 text-sm">
        <div className="flex items-center gap-1.5 font-semibold"><span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: info.dot }} />{info.label}</div>
        <div className="mt-1 text-muted-foreground">{info.description}</div>
        <div className="mt-1 text-xs text-muted-foreground">{info.steps}</div>
      </div>}
      {blockedReason && <BlockedNotice reason={blockedReason} />}
      {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="button" disabled={!level || busy} onClick={() => level && onSave(level)} data-testid="button-configure-save">{busy ? "Saving…" : "Save"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
