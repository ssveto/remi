/**
 * Guards the "Add to Home Screen" web-app metadata.
 *
 * Without a manifest (or the `apple-mobile-web-app-capable` meta) iOS saves a
 * plain bookmark that opens in the default browser *with browser chrome* — so
 * the game's "play fullscreen" flow silently breaks. These tests fail loudly if
 * someone removes the metadata, changes the display mode, or points the
 * manifest at icons that don't exist.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@jest/globals";

const resolve = (relative: string) =>
  fileURLToPath(new URL(relative, import.meta.url));

const read = (relative: string) => readFileSync(resolve(relative), "utf8");

const INDEX_HTML = read("../index.html");

interface ManifestIcon {
  src: string;
  sizes: string;
  type?: string;
  purpose?: string;
}

interface Manifest {
  id?: string;
  name?: string;
  short_name?: string;
  start_url?: string;
  scope?: string;
  display?: string;
  display_override?: string[];
  orientation?: string;
  icons?: ManifestIcon[];
}

const MANIFEST = JSON.parse(read("../../public/manifest.json")) as Manifest;

describe("index.html web-app metadata", () => {
  it("links the web app manifest", () => {
    expect(INDEX_HTML).toMatch(/<link[^>]+rel="manifest"[^>]*>/);
    expect(INDEX_HTML).toMatch(/href="\/manifest\.json"/);
  });

  it("marks the site as web-app capable for iOS and Android", () => {
    expect(INDEX_HTML).toMatch(
      /<meta[^>]+name="apple-mobile-web-app-capable"[^>]+content="yes"/,
    );
    expect(INDEX_HTML).toMatch(
      /<meta[^>]+name="mobile-web-app-capable"[^>]+content="yes"/,
    );
  });

  it("provides an apple-touch-icon and a theme colour", () => {
    expect(INDEX_HTML).toMatch(/<link[^>]+rel="apple-touch-icon"[^>]*>/);
    expect(INDEX_HTML).toMatch(/<meta[^>]+name="theme-color"[^>]*>/);
  });

  it("keeps the status-bar style so content can run edge to edge", () => {
    expect(INDEX_HTML).toMatch(
      /name="apple-mobile-web-app-status-bar-style"[^>]*content="black-translucent"/,
    );
  });
});

describe("public/manifest.json", () => {
  it("requests a standalone (or fullscreen) web app, not a bookmark", () => {
    expect(["standalone", "fullscreen"]).toContain(MANIFEST.display);
  });

  it("launches in standalone display mode without display_override fullscreen", () => {
    // WebAPK `display_override: ["fullscreen"]` triggers Android Chromium's
    // intermittent black status-bar inset bug at cold launch. Launching in
    // `standalone` keeps portrait navigation clean and enters true edge-to-edge
    // fullscreen via the Fullscreen API when a match starts.
    expect(MANIFEST.display).toBe("standalone");
    expect(MANIFEST.display_override).toBeUndefined();
  });

  it("leaves manifest orientation unlocked so non-game screens can stay portrait", () => {
    expect(MANIFEST.orientation).toBeUndefined();
  });

  it("has the required identity fields", () => {
    expect(MANIFEST.id).toBe("/");
    expect(MANIFEST.name?.trim().length).toBeGreaterThan(0);
    expect(MANIFEST.short_name?.trim().length).toBeGreaterThan(0);
    expect(MANIFEST.start_url).toBe("/");
  });

  it("declares 192, 512, and maskable 512 PNG icons", () => {
    const sizes = (MANIFEST.icons ?? []).map((icon) => icon.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(
      (MANIFEST.icons ?? []).some(
        (icon) => icon.sizes === "512x512" && icon.purpose === "maskable",
      ),
    ).toBe(true);
    for (const icon of MANIFEST.icons ?? []) {
      expect(icon.type).toBe("image/png");
    }
  });

  it("points at icon files that actually exist in public/", () => {
    for (const icon of MANIFEST.icons ?? []) {
      const onDisk = resolve(`../../public${icon.src}`);
      expect(existsSync(onDisk)).toBe(true);
    }
  });

  it("the referenced apple-touch-icon exists", () => {
    expect(
      existsSync(resolve("../../public/assets/icons/apple-touch-icon.png")),
    ).toBe(true);
  });
});

describe("service worker", () => {
  const SW = read("../../public/sw.js");

  it("ships as a real file at the site root", () => {
    // A worker's scope is its own path, so /sw.js can control the whole app.
    expect(existsSync(resolve("../../public/sw.js"))).toBe(true);
  });

  it("is allowed by the page's Content-Security-Policy", () => {
    // Without worker-src (or a default-src it can fall back to) the browser
    // refuses to register the worker and offline support silently disappears.
    expect(INDEX_HTML).toMatch(/worker-src 'self'/);
  });

  it("never caches live game traffic", () => {
    // A stale API response or socket handshake would desync a running match.
    expect(SW).toMatch(/startsWith\("\/api\/"\)/);
    expect(SW).toMatch(/startsWith\("\/socket\.io\/"\)/);
  });

  it("serves navigations network-first and only caches ok responses", () => {
    // Cache-first HTML would pin players to the build they first opened.
    expect(SW).toMatch(/request\.mode === "navigate"/);
    expect(SW).toMatch(/handleNavigation/);
    expect(SW).toMatch(/if\s*\(response\.ok\)\s*\{[\s\S]*cache\.put\("\/"/);
  });

  it("serves manifest.json network-first and bumps cache version to purge stale shells", () => {
    expect(SW).toMatch(/const CACHE_VERSION = "v2"/);
    expect(SW).toMatch(
      /url\.pathname === "\/manifest\.json"[\s\S]*?networkFirst\(request,\s*SHELL_CACHE\)/,
    );
  });

  it("treats content-hashed build output as immutable", () => {
    // Everything in /build/ carries a content hash, so a cached copy can never
    // be the wrong version.
    expect(SW).toMatch(/startsWith\("\/build\/"\)/);
  });

  it("clears caches from an older version on activate", () => {
    expect(SW).toMatch(/caches\.delete\(name\)/);
  });

  it("caches the engine when the page asks, after the first solo game", () => {
    // Solo needs no server, but it does need the engine chunk. Caching it at
    // install would cost every visitor 1.2 MB they may never use, so the page
    // reports what it actually loaded instead.
    expect(SW).toMatch(/remi:cache-engine/);
    expect(SW).toMatch(/addEventListener\("message"/);
    expect(SW).toMatch(/cache\.add\(url\)/);
  });

  it("only accepts same-origin build and asset URLs from that message", () => {
    // The message must not become a way to fill the cache with arbitrary hosts.
    expect(SW).toMatch(/url\.startsWith\("\/build\/"\)/);
    expect(SW).toMatch(/url\.startsWith\("\/assets\/"\)/);
  });

  it("is not left cacheable by the browser, or updates stall", () => {
    const headers = read("../../public/_headers");
    expect(headers).toMatch(/\/sw\.js\s*\n\s*Cache-Control: no-cache/);
  });
});
