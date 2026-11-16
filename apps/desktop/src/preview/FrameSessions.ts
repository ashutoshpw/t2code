import type { FrameDetachWatch } from "./GuestInput.ts";

export const trackFrameSession = (
  tab: {
    readonly frameSessions: Map<string, string>;
    readonly frameDetachListeners: Map<string, Set<() => void>>;
  },
  method: string,
  params: unknown,
) => {
  if (method === "Target.attachedToTarget") {
    const { sessionId, targetInfo } = params as {
      readonly sessionId?: string;
      readonly targetInfo?: { readonly targetId?: string; readonly type?: string };
    };
    if (targetInfo?.type === "iframe" && targetInfo.targetId && sessionId) {
      tab.frameSessions.set(targetInfo.targetId, sessionId);
    }
  } else if (method === "Target.detachedFromTarget") {
    const { sessionId } = params as { readonly sessionId?: string };
    for (const [frameId, frameSession] of tab.frameSessions) {
      if (frameSession === sessionId) tab.frameSessions.delete(frameId);
    }
    if (sessionId === undefined) return;
    const listeners = tab.frameDetachListeners.get(sessionId);
    tab.frameDetachListeners.delete(sessionId);
    for (const listener of listeners ?? []) listener();
  }
};

export const watchFrameDetach =
  (tab: {
    readonly frameSessions: Map<string, string>;
    readonly frameDetachListeners: Map<string, Set<() => void>>;
  }): FrameDetachWatch =>
  (sessionId, listener) => {
    if (![...tab.frameSessions.values()].includes(sessionId)) {
      listener();
      return () => {};
    }
    const listeners = tab.frameDetachListeners.get(sessionId) ?? new Set();
    tab.frameDetachListeners.set(sessionId, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && tab.frameDetachListeners.get(sessionId) === listeners) {
        tab.frameDetachListeners.delete(sessionId);
      }
    };
  };
