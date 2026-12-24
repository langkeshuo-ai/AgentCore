import { UI_STORAGE_PREFIX } from "@/lib/uiStorage";
import {
  normalizeFontSize,
  normalizeTheme,
  normalizeZoom,
  useUIStore,
} from "@/stores/ui";

const THEME_KEY = `${UI_STORAGE_PREFIX}theme`;
const FONT_SIZE_KEY = `${UI_STORAGE_PREFIX}font-size`;
const ZOOM_KEY = `${UI_STORAGE_PREFIX}zoom`;

/** Undefined covers both key removal (null) and malformed persisted JSON. */
function decodeStoredJson(raw: string | null): unknown {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function mirrorOtherWindowPreference(
  key: string | null,
  newValue: string | null,
): void {
  const value = decodeStoredJson(newValue);
  switch (key) {
    case THEME_KEY:
      useUIStore.setState({ theme: normalizeTheme(value) });
      break;
    case FONT_SIZE_KEY:
      useUIStore.setState({ fontSize: normalizeFontSize(value) });
      break;
    case ZOOM_KEY:
      useUIStore.setState({ zoom: normalizeZoom(value) });
      break;
  }
}

let activeCleanup: (() => void) | null = null;

/**
 * Mirror appearance preferences written by another same-origin renderer.
 * Each Electron window owns a separate store; browser `storage` events bridge
 * them without writing back, so mounted theme/appearance hooks re-apply the
 * new values in this window. Returns an idempotent cleanup; repeated installs
 * share one listener, and a stale cleanup cannot remove a later installation.
 */
export function installUiPreferenceSync(): () => void {
  if (activeCleanup) return activeCleanup;
  const onStorage = (event: StorageEvent) => {
    mirrorOtherWindowPreference(event.key, event.newValue);
  };
  window.addEventListener("storage", onStorage);
  const cleanup = () => {
    if (activeCleanup !== cleanup) return;
    window.removeEventListener("storage", onStorage);
    activeCleanup = null;
  };
  activeCleanup = cleanup;
  return cleanup;
}
