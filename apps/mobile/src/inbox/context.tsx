import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { AppState } from "react-native";
import { useMobileSession } from "../auth/context.tsx";
import { createMobileInboxController } from "./controller.ts";

export type MobileInboxController = ReturnType<typeof createMobileInboxController>;
export type MobileInboxSnapshot = ReturnType<MobileInboxController["getSnapshot"]>;

const InboxContext = createContext<MobileInboxController | null>(null);

export function MobileInboxProvider({ children }: { children: ReactNode }) {
  const { state } = useMobileSession();
  const [controller] = useState(createMobileInboxController);
  const session = state.status === "signed_in" ? state : null;
  const workspaceId = session?.activeWorkspace?.id ?? null;
  const client = session?.signingOut ? null : (session?.workspaceClient ?? null);

  useEffect(() => {
    void controller.setWorkspace(workspaceId, client);
  }, [controller, workspaceId, client]);

  useEffect(() => {
    if (AppState.currentState === "active") controller.startStream();
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void controller.resumeStream();
      else controller.pauseStream();
    });
    return () => {
      subscription.remove();
      controller.pauseStream();
    };
  }, [controller]);

  return <InboxContext.Provider value={controller}>{children}</InboxContext.Provider>;
}

export function useMobileInbox(): {
  inbox: MobileInboxSnapshot;
  controller: MobileInboxController;
} {
  const controller = useContext(InboxContext);
  if (!controller) {
    throw new Error("useMobileInbox must be used within MobileInboxProvider.");
  }
  const inbox = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  return { inbox, controller };
}
