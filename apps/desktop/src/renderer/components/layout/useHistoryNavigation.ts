import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";

/**
 * Tracks the router's in-app history so the title-bar back/forward controls can
 * disable themselves at either end. React Router keeps a stable `location.key`
 * per history entry, including when a POP restores an earlier entry.
 */
export function useHistoryNavigation() {
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const entriesRef = useRef<string[]>([location.key]);
  const indexRef = useRef(0);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);

  useEffect(() => {
    const entries = entriesRef.current;
    let index = indexRef.current;
    if (navigationType === "PUSH") {
      if (entries[index] !== location.key) {
        entries.splice(index + 1);
        entries.push(location.key);
        index = entries.length - 1;
      }
    } else if (navigationType === "REPLACE") {
      entries[index] = location.key;
    } else {
      const found = entries.indexOf(location.key);
      if (found >= 0) {
        index = found;
      } else {
        entries.splice(index + 1);
        entries.push(location.key);
        index = entries.length - 1;
      }
    }
    indexRef.current = index;
    setCanGoBack(index > 0);
    setCanGoForward(index < entries.length - 1);
  }, [location.key, navigationType]);

  return {
    canGoBack,
    canGoForward,
    goBack: () => navigate(-1),
    goForward: () => navigate(1),
  };
}
