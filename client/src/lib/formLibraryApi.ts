/**
 * Forms Master (form library, mig 198): small client helpers shared by the Forms Master screen and its dialogs.
 * Requests go through the app's own fetch, which carries the signed-in identity.
 */
export const FORM_LIBRARY_API = "/technical/api/form-library";

/** The message the server gave for a refused request, in plain words; never a raw JSON body. */
export async function formLibraryError(res: Response): Promise<string> {
  let message = "";
  try {
    const body = await res.clone().json();
    if (typeof body?.error === "string") message = body.error;
    const issue = Array.isArray(body?.details) ? body.details[0] : null;
    if (issue?.message && message === "Validation failed") {
      message = `${Array.isArray(issue.path) && issue.path.length ? `${issue.path.join(".")}: ` : ""}${issue.message}`;
    }
  } catch { /* not JSON */ }
  if (message) return message;
  if (res.status === 413) return "The file is too large.";
  return `The request could not be completed (${res.status}).`;
}

/** Sends JSON or a multipart form and returns the parsed reply; throws an Error carrying the server's message. */
export async function formLibraryRequest<T>(method: string, path: string, body?: FormData | Record<string, unknown>): Promise<T> {
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  const res = await fetch(`${FORM_LIBRARY_API}${path}`, {
    method, credentials: "include",
    headers: body && !isForm ? { "Content-Type": "application/json" } : undefined,
    body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await formLibraryError(res));
  return res.json() as Promise<T>;
}

export function formLibraryListUrl(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => { if (value !== undefined && value !== "") search.set(key, String(value)); });
  return `${FORM_LIBRARY_API}/forms?${search.toString()}`;
}

export const revisionDownloadUrl = (flruuid: string) => `${FORM_LIBRARY_API}/revisions/${encodeURIComponent(flruuid)}/download`;

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatRevisionDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
}

/** The file picker accepts only the two allowed types; the server checks the content again. */
export const FORM_FILE_ACCEPT = ".docx,.xlsx";
