import { describe, expect, it } from "vitest";
import { feedbackPlatform, isNativeShell } from "./feedback-platform.js";

const UA = {
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  android: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
  linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)",
};

describe("appareil d'un retour pilote", () => {
  it("application installée : le système", () => {
    expect(feedbackPlatform(UA.windows, true)).toBe("Windows");
    expect(feedbackPlatform(UA.mac, true)).toBe("Mac");
    expect(feedbackPlatform(UA.iphone, true)).toBe("iOS");
    expect(feedbackPlatform(UA.android, true)).toBe("Android");
    expect(feedbackPlatform(UA.linux, true)).toBe("Linux");
  });
  it("iPad récent (se présente comme un Mac, mais tactile) : iOS", () => {
    expect(feedbackPlatform(UA.mac, true, true)).toBe("iOS");
  });
  it("navigateur ordinaire : Web", () => {
    expect(feedbackPlatform(UA.windows, false)).toBe("Web");
  });
  it("détecte Tauri et Capacitor natif, pas Capacitor dans un navigateur", () => {
    expect(isNativeShell({ __TAURI_INTERNALS__: {} })).toBe(true);
    expect(isNativeShell({ Capacitor: { isNativePlatform: () => true } })).toBe(true);
    expect(isNativeShell({ Capacitor: { isNativePlatform: () => false } })).toBe(false);
    expect(isNativeShell({})).toBe(false);
  });
});
