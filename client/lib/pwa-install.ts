// client/lib/pwa-install.ts
//
// Native PWA install prompt controller (Chromium/Android/Desktop) + iOS guide
// fallback. Phaser-free so the menu shell can offer a subtle install button
// without loading the game engine.

import { readDisplayEnvironment } from "./display-mode";

export interface BeforeInstallPromptEventLike extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type InstallAction = "native" | "ios-guide" | "hidden";

export interface InstallActionInput {
  hasDeferredPrompt: boolean;
  isIOS: boolean;
  isStandalone: boolean;
}

/** Pure decision for whether the menu should offer native install or iOS steps. */
export function resolveInstallAction(input: InstallActionInput): InstallAction {
  if (input.isStandalone) return "hidden";
  if (input.hasDeferredPrompt) return "native";
  if (input.isIOS) return "ios-guide";
  return "hidden";
}

export interface PwaInstallController {
  getAction(): InstallAction;
  triggerInstall(): Promise<"accepted" | "dismissed" | "unavailable">;
  onChange(listener: (action: InstallAction) => void): () => void;
  destroy(): void;
}

export function createPwaInstallController(deps?: {
  win?: Pick<Window, "addEventListener" | "removeEventListener">;
  readEnv?: () => { isIOS: boolean; isStandalone: boolean };
}): PwaInstallController {
  const win = deps?.win ?? (typeof window !== "undefined" ? window : undefined);
  const readEnv = deps?.readEnv ?? (() => readDisplayEnvironment());

  let deferredPrompt: BeforeInstallPromptEventLike | null = null;
  let installed = false;
  const listeners = new Set<(action: InstallAction) => void>();

  function currentAction(): InstallAction {
    const env = readEnv();
    return resolveInstallAction({
      hasDeferredPrompt: deferredPrompt !== null,
      isIOS: env.isIOS,
      isStandalone: installed || env.isStandalone,
    });
  }

  function notify(): void {
    const next = currentAction();
    for (const listener of listeners) listener(next);
  }

  const onBeforeInstallPrompt = (event: Event): void => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEventLike;
    notify();
  };

  const onAppInstalled = (): void => {
    installed = true;
    deferredPrompt = null;
    notify();
  };

  win?.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
  win?.addEventListener("appinstalled", onAppInstalled);

  return {
    getAction: currentAction,

    async triggerInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
      const promptEvent = deferredPrompt;
      if (!promptEvent) return "unavailable";
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        if (choice.outcome === "accepted") {
          installed = true;
          deferredPrompt = null;
          notify();
        }
        return choice.outcome;
      } catch {
        deferredPrompt = null;
        notify();
        return "dismissed";
      }
    },

    onChange(listener: (action: InstallAction) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    destroy(): void {
      win?.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      win?.removeEventListener("appinstalled", onAppInstalled);
      listeners.clear();
      deferredPrompt = null;
    },
  };
}
