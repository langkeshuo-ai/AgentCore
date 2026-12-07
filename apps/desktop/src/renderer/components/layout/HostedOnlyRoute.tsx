import { useLocalDeployment } from "@/hooks/useLocalDeployment";
import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";

export function HostedOnlyRoute({ children }: { children: ReactNode }) {
  return useLocalDeployment() ? <Navigate to="/" replace /> : children;
}
