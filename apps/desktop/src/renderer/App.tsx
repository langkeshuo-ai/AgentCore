import { QueryClientProvider } from "@tanstack/react-query";
import { Suspense } from "react";
import { RouterProvider } from "react-router-dom";
import { AuthGate } from "./components/auth/AuthGate";
import { PushBridge } from "./components/layout/PushBridge";
import { Toaster } from "./components/ui/Toaster";
import { TooltipProvider } from "./components/ui/tooltip";
import { usePlainCopyListener } from "./hooks/usePlainCopyListener";
import { queryClient } from "./lib/queryClient";
import { router } from "./router";

function RouteFallback() {
  return (
    <output
      aria-live="polite"
      style={{
        display: "grid",
        placeItems: "center",
        height: "100vh",
        width: "100vw",
        fontSize: 13,
        opacity: 0.65,
      }}
    >
      加载中…
    </output>
  );
}

export function App() {
  usePlainCopyListener();
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={300}>
        <PushBridge />
        <AuthGate>
          <Suspense fallback={<RouteFallback />}>
            <RouterProvider router={router} />
          </Suspense>
        </AuthGate>
        {/* Toast host lives outside the router so any screen (incl. the auth gate
            and the route-error fallback) can surface a toast. */}
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
