/** One build-time origin for main, renderer, cookies and CSP. */
export const LOCAL_API_BASE = "http://127.0.0.1:18474";
export const LOCAL_API_PORT = 18474;
export const LOCAL_PG_PORT = 18475;

/** An unpackaged compiled build still serves its assets from the local API. */
export function usesRendererDevServer(
  isDev: boolean,
  rendererUrl: string | undefined,
): boolean {
  return isDev && Boolean(rendererUrl);
}
