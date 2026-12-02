import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { FormLibraryFormView, FormLibraryJobLink } from "@shared/pmsFormLibraryContracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FORM_LIBRARY_API } from "@/lib/formLibraryApi";

interface Props { open: boolean; form: FormLibraryFormView | null; onClose: () => void }
type VesselOption = { vuuid?: string; id?: string; name?: string; vesselName?: string };

/** Job link: the active Jobs of one vessel that use the form. For reference only. */
export default function FormLibraryJobLinkDialog({ open, form, onClose }: Props) {
  const [vesselId, setVesselId] = useState("");
  useEffect(() => { if (open) setVesselId(""); }, [open, form]);
  const vessels = useQuery<VesselOption[]>({ queryKey: ["/technical/api/vessels"], enabled: open });
  const url = open && form && vesselId ? `${FORM_LIBRARY_API}/forms/${form.fluuid}/jobs?vesselId=${encodeURIComponent(vesselId)}` : null;
  const jobs = useQuery<FormLibraryJobLink[]>({ queryKey: [url], enabled: !!url });
  const options = (Array.isArray(vessels.data) ? vessels.data : []).filter((v) => v.vuuid);

  return (
    <Dialog open={open} onOpenChange={(value) => !value && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-lg">Jobs using this form</DialogTitle>
          <DialogDescription className="text-sm">{form ? `${form.formId} · ${form.formName}` : ""}</DialogDescription>
        </DialogHeader>
        <label className="text-sm font-semibold">Vessel:
          <select value={vesselId} onChange={(e) => setVesselId(e.target.value)} className="mt-1 h-10 w-full rounded-md border bg-background px-3 text-sm font-normal" data-testid="select-job-link-vessel">
            <option value="">Select vessel</option>
            {options.map((v) => <option key={v.vuuid} value={v.vuuid}>{v.name || v.vesselName || v.id || v.vuuid}</option>)}
          </select>
        </label>
        <div className="rounded-md border">
          {!vesselId ? <p className="p-4 text-sm text-muted-foreground">Select a vessel to see its Jobs that use this form.</p>
            : jobs.isLoading ? <p className="p-4 text-sm text-muted-foreground">Loading…</p>
            : jobs.error ? <p className="p-4 text-sm text-destructive">The Jobs could not be loaded.</p>
            : (jobs.data ?? []).length === 0 ? <p className="p-4 text-sm text-muted-foreground">No active Job on this vessel uses the form.</p>
            : <table className="w-full text-left text-sm">
              <thead className="bg-muted/70 text-xs uppercase tracking-wide text-muted-foreground"><tr>
                <th className="px-3 py-2">Job ID</th><th className="px-3 py-2">Component Name</th><th className="px-3 py-2">Job Title</th><th className="px-3 py-2">Job Interval</th><th className="px-3 py-2">When needed</th>
              </tr></thead>
              <tbody className="divide-y">{(jobs.data ?? []).map((j) => <tr key={j.juuid}>
                <td className="whitespace-nowrap px-3 py-2 font-medium">{j.jobNo}</td><td className="px-3 py-2">{j.componentName || "—"}</td>
                <td className="px-3 py-2">{j.jobTitle}</td><td className="whitespace-nowrap px-3 py-2">{j.jobInterval}</td><td className="px-3 py-2">{j.whenNeededLabel}</td>
              </tr>)}</tbody>
            </table>}
        </div>
        <p className="text-xs text-muted-foreground">This list is for reference only.</p>
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
