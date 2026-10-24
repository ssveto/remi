// client/__tests__/menu-shell-button.test.ts
//
// The menu buttons carry a busy marker (`data-pending`) that dims them and
// switches the cursor to a progress spinner. It used to be set on *every*
// click, but only ever cleared when Phaser finished booting — once per page
// load. So pressing Solo and coming back to the menu left the button greyed out
// with a spinner, and from the second press onward nothing cleared it.
//
// Only actions that genuinely wait (the auth round trips) may set the marker.
// These pin that, using a minimal element stub: the client tests run without
// jsdom.
import { beforeAll, describe, expect, it, jest } from "@jest/globals";

// The shell imports its stylesheet; jest has no CSS loader.
jest.unstable_mockModule("../menu-shell.css", () => ({}));

let createShellButton: typeof import("../menu-shell").createShellButton;

beforeAll(async () => {
  ({ createShellButton } = await import("../menu-shell"));
});

interface StubButton {
  className: string;
  textContent: string;
  type: string;
  dataset: Record<string, string>;
  addEventListener: (type: string, fn: () => void) => void;
  click: () => void;
}

/** The smallest element that `createShellButton` touches. */
function installDocumentStub(): void {
  (globalThis as any).document = {
    createElement: (): StubButton => {
      const listeners: Array<() => void> = [];
      const element: StubButton = {
        className: "",
        textContent: "",
        type: "",
        dataset: {},
        addEventListener: (type, fn) => {
          if (type === "click") listeners.push(fn);
        },
        click: () => listeners.forEach((fn) => fn()),
      };
      return element;
    },
  };
}

describe("createShellButton", () => {
  it("does not mark a synchronous action as waiting", () => {
    installDocumentStub();
    const onActivate = jest.fn();

    // Solo/Online/Nalog all open a screen synchronously, so there is nothing to
    // wait for and the button must stay looking enabled.
    const btn = createShellButton("Solo", "shell-btn--solo", onActivate);
    btn.click();

    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(btn.dataset.pending).toBeUndefined();
  });

  it("marks an action that waits on the network", () => {
    installDocumentStub();
    const onActivate = jest.fn();

    const btn = createShellButton("Google", "shell-btn--google", onActivate, {
      waits: true,
    });
    btn.click();

    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(btn.dataset.pending).toBe("1");
  });

  it("still fires the action when it does not wait", () => {
    installDocumentStub();
    const calls: string[] = [];

    const btn = createShellButton("Tema", "shell-theme", () =>
      calls.push("theme"),
    );
    btn.click();
    btn.click();

    // The marker must not gate activation, and repeated clicks still work.
    expect(calls).toEqual(["theme", "theme"]);
    expect(btn.dataset.pending).toBeUndefined();
  });
});
