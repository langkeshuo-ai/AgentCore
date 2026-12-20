import type { LocalCliAutomationApi } from "@shared/local-cli-automation-contract";

declare global {
  interface Window {
    localCliAutomationApi?: LocalCliAutomationApi;
  }
}
