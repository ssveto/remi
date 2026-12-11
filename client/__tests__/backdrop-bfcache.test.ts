// client/__tests__/backdrop-bfcache.test.ts
//
// Regression: a back/forward-cache restore (visit /health, press Back) must
// keep or rebuild the menu's Canvas 2D backdrop. It used to be destroyed on
// every `pagehide`, and since a cached restore does not re-run the boot module
// the page came back on the bare green body background with no theme layer.
import { describe, expect, it, jest } from "@jest/globals";
import type { Backdrop2D } from "../lib/backdrop-2d";

const { installBackdropBfcache } = await import("../lib/backdrop-bfcache");

function makeBackdrop() {
  return {
    setRunning: jest.fn(),
    destroy: jest.fn(),
    resize: jest.fn(),
    refresh: jest.fn(),
    setVisible: jest.fn(),
    setOverlay: jest.fn(),
    pointer: jest.fn(),
  };
}

function setup(existing = makeBackdrop()) {
  const handlers: Record<string, (event: PageTransitionEvent) => void> = {};
  const state: { backdrop: ReturnType<typeof makeBackdrop> | null } = {
    backdrop: existing,
  };
  const created = makeBackdrop();
  const onRestore = jest.fn();
  const setVisible = jest.fn();
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: (
      type: string,
      handler: (event: PageTransitionEvent) => void,
    ) => {
      handlers[type] = handler;
    },
  };

  installBackdropBfcache(
    {
      getBackdrop: () => state.backdrop as unknown as Backdrop2D | null,
      setBackdrop: (next) => {
        state.backdrop = next as unknown as ReturnType<
          typeof makeBackdrop
        > | null;
      },
      createBackdrop: () => {
        state.backdrop = created;
        return created as unknown as Backdrop2D;
      },
      isVisible: () => true,
      setVisible,
      onRestore,
    },
    win as unknown as Pick<
      Window,
      "addEventListener" | "innerWidth" | "innerHeight"
    >,
  );

  const fire = (type: string, persisted: boolean): void => {
    handlers[type]?.({ persisted } as PageTransitionEvent);
  };

  return { existing, created, state, onRestore, setVisible, fire };
}

describe("installBackdropBfcache", () => {
  it("pauses without destroying the canvas when the page enters bfcache", () => {
    const { existing, state, fire } = setup();

    fire("pagehide", true);

    expect(existing.setRunning).toHaveBeenCalledWith(false);
    expect(existing.destroy).not.toHaveBeenCalled();
    expect(state.backdrop).toBe(existing);
  });

  it("destroys the canvas on a real unload", () => {
    const { existing, state, fire } = setup();

    fire("pagehide", false);

    expect(existing.destroy).toHaveBeenCalledTimes(1);
    expect(state.backdrop).toBeNull();
  });

  it("resumes and repaints the surviving canvas on a cached restore", () => {
    const { existing, setVisible, fire } = setup();

    fire("pageshow", true);

    expect(existing.resize).toHaveBeenCalledWith(1280, 800);
    expect(existing.refresh).toHaveBeenCalledTimes(1);
    expect(setVisible).toHaveBeenCalledWith(true);
  });

  it("ignores a normal page load", () => {
    const { existing, setVisible, fire } = setup();

    fire("pageshow", false);

    expect(existing.resize).not.toHaveBeenCalled();
    expect(setVisible).not.toHaveBeenCalled();
  });

  it("rebuilds a missing canvas on a cached restore", () => {
    const { created, state, onRestore, setVisible, fire } = setup();
    state.backdrop = null;

    fire("pageshow", true);

    expect(state.backdrop).toBe(created);
    expect(onRestore).toHaveBeenCalledWith(created);
    expect(created.resize).toHaveBeenCalledWith(1280, 800);
    expect(created.refresh).toHaveBeenCalledTimes(1);
    expect(setVisible).toHaveBeenCalledWith(true);
  });
});
