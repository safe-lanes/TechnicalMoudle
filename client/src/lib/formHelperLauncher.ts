/**
 * "Open / Edit" of a Work Order form: asks the server for an edit session and hands it to the SAIL Form Helper on
 * this PC through the registered link type `sailform:`. The helper fetches the form, opens it in Word or Excel and
 * sends every Save back to SAIL. If the helper is not installed, the browser cannot open the link: the user is
 * told how to install it (the installer is served by this SAIL server) and that Download / Upload still works.
 */
import { formLibraryError } from "@/lib/formLibraryApi";

const API = "/technical/api";
/** The installer comes from this SAIL server and carries this server's own address (worked out by the server). */
export const FORM_HELPER_INSTALL_URL = `${API}/form-helper/installer`;

type Toast = (options: { title: string; description?: string; variant?: "default" | "destructive" }) => unknown;

/** Whether this PC can run the helper at all (Windows only). */
export function formHelperSupported(): boolean {
  return typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);
}

/**
 * Starts the helper. A web page cannot ask Windows whether a link type is registered, so the page watches whether
 * it loses focus (Word or the helper's window coming up) within a few seconds; if not, it lists what to check. The
 * browser's own "Open SAIL Form Helper?" question does not take the focus away, so the hint must not claim the
 * helper is missing (it may simply be waiting for that answer).
 */
export async function openFormInHelper(wofuuid: string, toast: Toast, onDone?: () => unknown): Promise<void> {
  if (!formHelperSupported()) {
    toast({ title: "Open / Edit needs a Windows PC with Word or Excel", description: "Use \"Cannot open in Word?\" in the form to download and upload it instead." });
    return;
  }
  let launch: { launchUrl: string };
  try {
    const res = await fetch(`${API}/work-order-forms/${encodeURIComponent(wofuuid)}/sessions`, { method: "POST", credentials: "include" });
    if (!res.ok) throw new Error(await formLibraryError(res));
    launch = await res.json();
  } catch (e) {
    toast({ title: "The form could not be opened", description: e instanceof Error ? e.message : undefined, variant: "destructive" });
    return;
  }
  let left = false;
  const onBlur = () => { left = true; };
  window.addEventListener("blur", onBlur, { once: true });
  // A hidden frame keeps this page in place when the link type is not registered.
  const frame = document.createElement("iframe");
  frame.style.display = "none";
  frame.src = launch.launchUrl;
  document.body.appendChild(frame);
  toast({ title: "Opening the form in Word or Excel…", description: "Fill the form and press Save. Close it when you have finished." });
  window.setTimeout(() => {
    window.removeEventListener("blur", onBlur);
    frame.remove();
    if (!left) {
      toast({
        title: "Word or Excel did not open?",
        description: "If the browser is asking to open SAIL Form Helper, choose Open. If nothing happened: close any copy of this form that is already open in Word or Excel and press Open / Edit again; on a PC used for the first time, install the helper from the form's \"Install SAIL Form Helper\" link. \"Cannot open in Word?\" lets you download and upload the form instead.",
      });
    }
  }, 8000);
  // The saved form appears after the user saves in Word; refresh the list when the user comes back to this page.
  const onFocus = () => { window.removeEventListener("focus", onFocus); void onDone?.(); };
  window.addEventListener("focus", onFocus);
}

/**
 * "View": opens a file read-only in Word or Excel through the helper (8-Dec-2026). `sessionUrl` is the server
 * route that makes the view ticket for this file. Needs helper 1.1.0 or later; without the helper, or on a PC that
 * is not Windows, the file is downloaded instead (`fallback`).
 */
export async function viewFormInHelper(sessionUrl: string, toast: Toast, fallback: () => unknown): Promise<void> {
  if (!formHelperSupported()) { void fallback(); return; }
  let launch: { launchUrl: string };
  try {
    const res = await fetch(sessionUrl, { method: "POST", credentials: "include" });
    if (!res.ok) throw new Error(await formLibraryError(res));
    launch = await res.json();
  } catch (e) {
    toast({ title: "The form could not be opened", description: e instanceof Error ? e.message : undefined, variant: "destructive" });
    return;
  }
  let left = false;
  const onBlur = () => { left = true; };
  window.addEventListener("blur", onBlur, { once: true });
  const frame = document.createElement("iframe");
  frame.style.display = "none";
  frame.src = launch.launchUrl;
  document.body.appendChild(frame);
  toast({ title: "Opening the form read-only in Word or Excel…", description: "The form opens for reading only. Nothing you change there is saved to SAIL." });
  window.setTimeout(() => {
    window.removeEventListener("blur", onBlur);
    frame.remove();
    if (!left) {
      toast({
        title: "Word or Excel did not open?",
        description: "If the browser is asking to open SAIL Form Helper, choose Open. View needs SAIL Form Helper 1.1.0 or later on this PC: install it again from SAIL if the helper says the link is not valid. You can also use Download.",
      });
    }
  }, 8000);
}
