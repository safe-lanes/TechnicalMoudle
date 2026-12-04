import { useEffect, useState } from "react";
import type { FormLibraryGroupView } from "@shared/pmsFormLibraryContracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { formLibraryRequest } from "@/lib/formLibraryApi";

interface Props {
  open: boolean;
  groups: FormLibraryGroupView[];
  canEdit: boolean;
  onClose: () => void;
  /** Called after every successful change so the screen reloads its groups and list. */
  onChanged: () => Promise<void> | void;
}

/** Label Configuration: groups only. The key (A, B, C ...) is assigned by the system; categories are fixed. */
export default function FormLibraryGroupsDialog({ open, groups, canEdit, onClose, onChanged }: Props) {
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { if (open) { setNewName(""); setEditing(null); setError(""); } }, [open]);

  const run = async (action: () => Promise<unknown>, after?: () => void) => {
    setBusy(true); setError("");
    try { await action(); after?.(); await onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : "The change could not be saved."); }
    finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(value) => !value && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-lg">Label Configuration</DialogTitle>
          <DialogDescription className="text-sm">Groups for the Forms Master. The key is assigned automatically. Categories are fixed.</DialogDescription>
        </DialogHeader>
        <div className="rounded-md border">
          {groups.length === 0 && <p className="p-4 text-sm text-muted-foreground">No groups yet.</p>}
          {groups.map((g) => <div key={g.flguuid} className="flex items-center gap-2 border-b px-3 py-2 text-sm last:border-b-0">
            <span className="w-8 shrink-0 font-semibold">{g.groupKey}</span>
            {editing === g.flguuid
              ? <><Input value={editName} maxLength={100} onChange={(e) => setEditName(e.target.value)} className="h-8" aria-label={`Name of group ${g.groupKey}`} />
                <Button size="icon" variant="ghost" aria-label="Save name" disabled={busy || !editName.trim()}
                  onClick={() => run(() => formLibraryRequest("PUT", `/groups/${g.flguuid}`, { groupName: editName }), () => setEditing(null))}><Check className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" aria-label="Cancel" onClick={() => setEditing(null)}><X className="h-4 w-4" /></Button></>
              : <><span className="min-w-0 flex-1 truncate">{g.groupName}</span>
                {canEdit && <Button size="icon" variant="ghost" aria-label={`Rename group ${g.groupKey}`} onClick={() => { setEditing(g.flguuid); setEditName(g.groupName); setError(""); }}><Pencil className="h-4 w-4" /></Button>}
                {canEdit && <Button size="icon" variant="ghost" aria-label={`Delete group ${g.groupKey}`} disabled={busy}
                  onClick={() => run(() => formLibraryRequest("DELETE", `/groups/${g.flguuid}`))}><Trash2 className="h-4 w-4" /></Button>}</>}
          </div>)}
        </div>
        {canEdit && <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 text-sm font-semibold">New group:
            <Input value={newName} maxLength={100} onChange={(e) => setNewName(e.target.value)} className="mt-1 font-normal" placeholder="Group name" data-testid="input-new-group" />
          </label>
          <Button disabled={busy || !newName.trim()} onClick={() => run(() => formLibraryRequest("POST", "/groups", { groupName: newName }), () => setNewName(""))} data-testid="button-add-group">
            <Plus className="mr-1 h-4 w-4" />Add group</Button>
        </div>}
        {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p>}
        <DialogFooter><Button variant="outline" onClick={onClose}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
