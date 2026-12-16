/**
 * Forms Master, reworked (mig 198, 2-Dec-2026): PMS Admin → Fleet Master Data → Forms Master.
 * Jeevan's Form Integration plan v8, Stage 1: list (Form ID, Form Name, Group, Category, Actions), Add form, Edit with
 * revision history, Attach (next revision), Download (current revision), Label Configuration (groups), Delete.
 * Office only: a vessel receives a form through a Job that uses it.
 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FORM_LIBRARY_CATEGORIES, FORM_LIBRARY_CATEGORY_LABELS,
  type FormLibraryFormDetails, type FormLibraryFormView, type FormLibraryGroupView, type FormLibraryList,
} from "@shared/pmsFormLibraryContracts";
import { useToast } from "@/hooks/use-toast";
import { useSyncInstanceInfo } from "@/hooks/useSyncInstanceInfo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ChevronLeft, ChevronRight, Download, Eye, FileText, Link as LinkIcon, Paperclip, Pencil, Plus, Search, Settings2, Trash2 } from "lucide-react";
import { downloadAuthedFile } from "@/lib/authedDownload";
import { FORM_LIBRARY_API, formLibraryListUrl, formLibraryRequest, revisionDownloadUrl } from "@/lib/formLibraryApi";
import FormLibraryFormDialog, { type FormLibraryFormValue } from "@/components/admin/FormLibraryFormDialog";
import FormLibraryAttachDialog from "@/components/admin/FormLibraryAttachDialog";
import FormLibraryGroupsDialog from "@/components/admin/FormLibraryGroupsDialog";
import FormLibraryJobLinkDialog from "@/components/admin/FormLibraryJobLinkDialog";

const PAGE_SIZE = 20;
type Editor = { mode: "add" } | { mode: "edit" | "view"; fluuid: string };

export default function FormLibraryManagement({ onBack }: { onBack: () => void }) {
  const { isShip } = useSyncInstanceInfo();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState("");
  const [category, setCategory] = useState("");
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [attachTo, setAttachTo] = useState<FormLibraryFormView | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FormLibraryFormView | null>(null);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [jobLinkFor, setJobLinkFor] = useState<FormLibraryFormView | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState("");

  const listUrl = formLibraryListUrl({ page, pageSize: PAGE_SIZE, search, group, category });
  const listQuery = useQuery<FormLibraryList>({ queryKey: [listUrl], enabled: !isShip });
  const groupsQuery = useQuery<FormLibraryGroupView[]>({ queryKey: [`${FORM_LIBRARY_API}/groups`], enabled: !isShip });
  const detailsUrl = editor && editor.mode !== "add" ? `${FORM_LIBRARY_API}/forms/${editor.fluuid}` : null;
  const detailsQuery = useQuery<FormLibraryFormDetails>({ queryKey: [detailsUrl], enabled: !!detailsUrl });

  const refresh = () => qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith(FORM_LIBRARY_API) });
  const caps = listQuery.data?.capabilities ?? { create: false, edit: false, delete: false };
  const groups = groupsQuery.data ?? [];
  const forms = listQuery.data?.forms ?? [];
  const total = listQuery.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  useEffect(() => { if (listQuery.data && !listQuery.isFetching && page > pageCount) setPage(pageCount); }, [listQuery.data, listQuery.isFetching, page, pageCount]);

  const run = async (action: () => Promise<unknown>, done: string, after: () => void) => {
    setBusy(true); setSaveError("");
    try { await action(); after(); await refresh(); toast({ title: done }); }
    catch (e) { setSaveError(e instanceof Error ? e.message : "The change could not be saved."); }
    finally { setBusy(false); }
  };
  const saveForm = (value: FormLibraryFormValue) => {
    if (!editor) return;
    if (editor.mode === "add") {
      const body = new FormData();
      body.append("formId", value.formId); body.append("formName", value.formName); body.append("category", value.category);
      if (value.groupUuid) body.append("groupUuid", value.groupUuid);
      if (value.file) body.append("file", value.file);
      void run(() => formLibraryRequest("POST", "/forms", body), "Form added", () => setEditor(null));
    } else if (editor.mode === "edit") {
      void run(() => formLibraryRequest("PUT", `/forms/${editor.fluuid}`,
        { formId: value.formId, formName: value.formName, category: value.category, groupUuid: value.groupUuid }), "Form saved", () => setEditor(null));
    }
  };
  const uploadRevision = (file: File) => {
    if (!attachTo) return;
    const body = new FormData(); body.append("file", file);
    void run(() => formLibraryRequest("POST", `/forms/${attachTo.fluuid}/revisions`, body), "New revision saved", () => setAttachTo(null));
  };
  const deleteForm = async (form: FormLibraryFormView) => {
    try { await formLibraryRequest("DELETE", `/forms/${form.fluuid}`); await refresh(); toast({ title: "Form deleted" }); }
    catch (e) { toast({ title: "The form was not deleted", description: e instanceof Error ? e.message : undefined, variant: "destructive" }); }
  };
  const download = (form: FormLibraryFormView) => {
    if (!form.currentRevision) return;
    void downloadAuthedFile(revisionDownloadUrl(form.currentRevision.flruuid), form.currentRevision.fileName)
      .catch(() => toast({ title: "The file could not be downloaded", variant: "destructive" }));
  };
  const closeEditor = () => { setEditor(null); setSaveError(""); };

  const header = <div>
    <button onClick={onBack} className="mb-2 text-sm text-muted-foreground hover:text-foreground">‹ Fleet Master Data</button>
    <h1 className="text-2xl font-semibold tracking-tight">Forms Master</h1>
    <p className="mt-1 text-sm text-muted-foreground">Forms used on Jobs and Work Orders. One Word or Excel file per form, with its revisions.</p>
  </div>;

  if (isShip) {
    return <main className="space-y-5 pb-8">{header}
      <div className="rounded-md border border-amber-300/70 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="forms-master-office-only">
        Forms Master is kept in the office. This vessel receives its forms through the Jobs that use them.
      </div>
    </main>;
  }

  const loadError = listQuery.error ?? groupsQuery.error;
  return <main className="space-y-5 pb-8">
    <div className="flex flex-wrap items-start justify-between gap-3">
      {header}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => setGroupsOpen(true)} data-testid="button-label-configuration"><Settings2 className="mr-2 h-4 w-4" />Label Configuration</Button>
        {caps.create && <Button onClick={() => { setSaveError(""); setEditor({ mode: "add" }); }} data-testid="button-add-form"><Plus className="mr-2 h-4 w-4" />Add form</Button>}
      </div>
    </div>
    <section className="rounded-lg border bg-white shadow-sm">
      <div className="grid gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <div className="relative min-w-0 sm:col-span-2 lg:col-span-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search Form ID or Form Name" className="h-8 pl-9 bg-white border-gray-300 text-sm text-gray-700 placeholder:text-gray-500 shadow-sm" aria-label="Search forms" data-testid="input-search-forms" />
        </div>
        <select aria-label="Group filter" value={group} onChange={(e) => { setGroup(e.target.value); setPage(1); }} className="h-8 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700 shadow-sm hover:bg-gray-50" data-testid="select-filter-group">
          <option value="">All groups</option><option value="none">No group</option>
          {groups.map((g) => <option key={g.flguuid} value={g.flguuid}>{g.groupKey}. {g.groupName}</option>)}
        </select>
        <select aria-label="Category filter" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }} className="h-8 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700 shadow-sm hover:bg-gray-50" data-testid="select-filter-category">
          <option value="">All categories</option>
          {FORM_LIBRARY_CATEGORIES.map((c) => <option key={c} value={c}>{FORM_LIBRARY_CATEGORY_LABELS[c]}</option>)}
        </select>
      </div>
      {loadError
        ? <div className="m-6 rounded-lg border border-destructive/30 bg-destructive/5 p-5 text-sm">
          <p className="font-semibold">Forms Master could not be loaded</p>
          <Button className="mt-3" variant="outline" size="sm" onClick={() => { void listQuery.refetch(); void groupsQuery.refetch(); }}>Retry</Button>
        </div>
        : listQuery.isLoading
          ? <div className="space-y-3 p-5" aria-label="Loading forms">{Array.from({ length: 5 }, (_, i) => <div key={i} className="h-10 animate-pulse rounded bg-muted" />)}</div>
          : <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-sm">
                <thead className="bg-muted/70 text-xs uppercase tracking-wide text-muted-foreground"><tr>
                  <th className="px-3 py-3">Form ID</th><th className="px-3 py-3">Form Name</th><th className="px-3 py-3">Group</th><th className="px-3 py-3">Category</th><th className="px-3 py-3">Actions</th>
                </tr></thead>
                <tbody className="divide-y">
                  {forms.map((form) => <tr key={form.fluuid} className="hover:bg-muted/30" data-testid={`row-form-${form.formId}`}>
                    <td className="px-3 py-3 font-medium">{form.formId}</td>
                    <td className="max-w-80 px-3 py-3">{form.formName}</td>
                    <td className="px-3 py-3">{form.groupName ? `${form.groupKey}. ${form.groupName}` : "—"}</td>
                    <td className="px-3 py-3">{form.categoryLabel}</td>
                    <td className="px-3 py-2"><div className="flex gap-1">
                      <Button size="icon" variant="ghost" title="View" aria-label={`View ${form.formId}`} onClick={() => setEditor({ mode: "view", fluuid: form.fluuid })}><Eye className="h-4 w-4" /></Button>
                      {caps.edit && <Button size="icon" variant="ghost" title="Edit" aria-label={`Edit ${form.formId}`} onClick={() => { setSaveError(""); setEditor({ mode: "edit", fluuid: form.fluuid }); }}><Pencil className="h-4 w-4" /></Button>}
                      <Button size="icon" variant="ghost" title={form.currentRevision ? `Download Rev ${form.currentRevision.revisionNo}` : "No file yet"} aria-label={`Download ${form.formId}`}
                        disabled={!form.currentRevision} onClick={() => download(form)}><Download className="h-4 w-4" /></Button>
                      {caps.edit && <Button size="icon" variant="ghost" title="Attach (new revision)" aria-label={`Attach file to ${form.formId}`} onClick={() => { setSaveError(""); setAttachTo(form); }}><Paperclip className="h-4 w-4" /></Button>}
                      <Button size="icon" variant="ghost" title={`Job link (${form.jobCount} Job${form.jobCount === 1 ? "" : "s"})`} aria-label={`Jobs using ${form.formId}`} onClick={() => setJobLinkFor(form)}><LinkIcon className="h-4 w-4" /></Button>
                      {caps.delete && <Button size="icon" variant="ghost" title="Delete" aria-label={`Delete ${form.formId}`} onClick={() => setDeleteTarget(form)}><Trash2 className="h-4 w-4" /></Button>}
                    </div></td>
                  </tr>)}
                  {!forms.length && <tr><td colSpan={5} className="p-12 text-center">
                    <div className="mx-auto max-w-sm">
                      <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-muted"><FileText className="h-5 w-5 text-muted-foreground" /></div>
                      <p className="font-medium">{search || group || category ? "No forms match the search" : "No forms yet"}</p>
                      <p className="mt-1 text-sm text-muted-foreground">{search || group || category ? "Change the search or the filters." : "Use Add form to create the first form."}</p>
                    </div>
                  </td></tr>}
                </tbody>
              </table>
            </div>
            <footer className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm text-muted-foreground">
              <span>{total ? `${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, total)} of ${total}` : "0 forms"}</span>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}><ChevronLeft className="mr-1 h-4 w-4" />Previous</Button>
                <span>Page {page} of {pageCount}</span>
                <Button variant="outline" size="sm" disabled={page >= pageCount} onClick={() => setPage((p) => p + 1)}>Next<ChevronRight className="ml-1 h-4 w-4" /></Button>
              </div>
            </footer>
          </>}
    </section>

    <FormLibraryFormDialog
      open={!!editor && (editor.mode === "add" || !!detailsQuery.data)}
      mode={editor?.mode ?? "view"} form={editor && editor.mode !== "add" ? detailsQuery.data : null}
      groups={groups} busy={busy} saveError={saveError} onClose={closeEditor} onSave={saveForm} />
    <FormLibraryAttachDialog open={!!attachTo} form={attachTo} busy={busy} saveError={saveError}
      onClose={() => { setAttachTo(null); setSaveError(""); }} onUpload={uploadRevision} />
    <FormLibraryJobLinkDialog open={!!jobLinkFor} form={jobLinkFor} onClose={() => setJobLinkFor(null)} />
    <FormLibraryGroupsDialog open={groupsOpen} groups={groups} canEdit={caps.edit} onClose={() => setGroupsOpen(false)} onChanged={refresh} />
    <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this form?</AlertDialogTitle>
          <AlertDialogDescription>{deleteTarget?.formId} · {deleteTarget?.formName} will be removed from the Forms Master. A form that is used in a Job cannot be deleted.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => { if (deleteTarget) void deleteForm(deleteTarget); setDeleteTarget(null); }}>Delete form</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </main>;
}
