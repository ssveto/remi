// client/lib/emitter.ts
//
// A minimal event emitter, replacing `eventemitter3`.
//
// Why: eventemitter3's `index.mjs` merely re-exports its CJS build, so Rollup
// needs a CommonJS interop helper wherever it is used. That helper ended up
// hoisted into the Phaser chunk — which made the *lobby* chunk (a pure-DOM
// screen that has nothing to do with the engine) import the 1.2 MB engine
// chunk. Opening Online therefore downloaded Phaser even though it never
// needed it.
//
// This covers exactly the API `NetworkManager` and its callers use: `on`,
// `once`, `off`, `emit`, `listeners` and `removeAllListeners`, including the
// optional listener context that eventemitter3 supports.

type Listener = (...args: unknown[]) => void;

interface Entry {
  fn: Listener;
  context?: unknown;
  once: boolean;
}

export class Emitter {
  private events = new Map<string | symbol, Entry[]>();

  on(event: string | symbol, fn: Listener, context?: unknown): this {
    const list = this.events.get(event);
    const entry: Entry = { fn, context, once: false };
    if (list) list.push(entry);
    else this.events.set(event, [entry]);
    return this;
  }

  once(event: string | symbol, fn: Listener, context?: unknown): this {
    const list = this.events.get(event);
    const entry: Entry = { fn, context, once: true };
    if (list) list.push(entry);
    else this.events.set(event, [entry]);
    return this;
  }

  off(event: string | symbol, fn?: Listener, context?: unknown): this {
    const list = this.events.get(event);
    if (!list) return this;

    // No listener given: drop the whole event, as eventemitter3 does.
    if (!fn) {
      this.events.delete(event);
      return this;
    }

    const kept = list.filter(
      (entry) =>
        entry.fn !== fn || (context !== undefined && entry.context !== context),
    );
    if (kept.length) this.events.set(event, kept);
    else this.events.delete(event);
    return this;
  }

  /** Alias, matching the EventEmitter convention some callers expect. */
  removeListener(
    event: string | symbol,
    fn?: Listener,
    context?: unknown,
  ): this {
    return this.off(event, fn, context);
  }

  emit(event: string | symbol, ...args: unknown[]): boolean {
    const list = this.events.get(event);
    if (!list || list.length === 0) return false;

    // Copy first: a listener may add or remove listeners while running.
    for (const entry of [...list]) {
      if (entry.once) {
        // Remove before invoking so a throwing listener still unsubscribes.
        const current = this.events.get(event);
        if (current) {
          const index = current.indexOf(entry);
          if (index !== -1) {
            current.splice(index, 1);
            if (current.length === 0) this.events.delete(event);
          }
        }
      }
      entry.fn.apply(entry.context, args);
    }
    return true;
  }

  /** Listeners registered for an event, in registration order. */
  listeners(event: string | symbol): Listener[] {
    return (this.events.get(event) ?? []).map((entry) => entry.fn);
  }

  listenerCount(event: string | symbol): number {
    return this.events.get(event)?.length ?? 0;
  }

  eventNames(): Array<string | symbol> {
    return [...this.events.keys()];
  }

  /** Remove listeners for one event, or every event when none is given. */
  removeAllListeners(event?: string | symbol): this {
    if (event === undefined) this.events.clear();
    else this.events.delete(event);
    return this;
  }
}
