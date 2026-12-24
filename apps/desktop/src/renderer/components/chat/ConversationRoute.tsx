import { ConversationTabBar } from "@/components/layout/ConversationTabBar";
import { isWebClient } from "@/lib/capabilities";
import { ConversationPage } from "@/pages/ConversationPage";

/**
 * Layout route for draft (`/`) and open chat (`/conversations/:id`).
 *
 * Both child routes render this same element so ConversationPage + MessageInput stay
 * mounted across first-send navigation — avoids remount side-effects (history reload,
 * composer cleanup) when a draft promotes to a persisted conversation.
 */
export function ConversationRoute() {
  const webClient = isWebClient();
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {webClient && <ConversationTabBar />}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <ConversationPage />
      </div>
    </div>
  );
}
