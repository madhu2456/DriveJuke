// T7 API client (C-02/N-10): folderless whole-library root + one-level folder listings. Seams pinned by
// tests/ui.test.ts: globalThis.fetch, RELATIVE same-origin paths only (gate:cdn), folderId in the PATH
// segment (never a query param), envelope verbatim. No auth flow here — T10 owns sign-in prompting.
export interface FileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string; // Drive v3 size is a decimal STRING (C-13) — preserved, never coerced
}
export interface ListResponse {
  files: FileItem[];
  nextPageToken?: string;
}
export async function listFolder(folderId?: string, opts?: { q?: string; pageSize?: number }): Promise<ListResponse> {
  const path = folderId ? `/api/folders/${encodeURIComponent(folderId)}/files` : "/api/files"; // no folderId ⇒ EXACT /api/files (C-02)
  const params = new URLSearchParams();
  if (opts?.q) params.set("q", opts.q); // query params appended only when set
  if (opts?.pageSize) params.set("pageSize", String(opts.pageSize));
  const query = params.toString();
  const res = await globalThis.fetch(query === "" ? path : `${path}?${query}`);
  if (!res.ok) throw new Error(`listFolder: HTTP ${res.status} for ${path}`); // status carried on the thrown Error
  return (await res.json()) as ListResponse;
}
