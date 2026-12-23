import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchesShortcut, normalizeShortcut, shortcutFromEvent } from "./shortcut.ts";

describe("shortcut", () => {
  it("normalizes aliases and modifier order", () => {
    assert.equal(normalizeShortcut("esc"), "Escape");
    assert.equal(normalizeShortcut("shift+ctrl+arrowleft"), "Ctrl+Shift+ArrowLeft");
    assert.equal(normalizeShortcut("alt+b"), "Alt+B");
    assert.equal(normalizeShortcut("Ctrl+Alt"), "");
    assert.equal(normalizeShortcut(""), "");
  });

  it("extracts shortcut from keyboard events and ignores lone modifiers or IME", () => {
    assert.equal(
      shortcutFromEvent({
        key: "Control",
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
      null,
    );
    assert.equal(
      shortcutFromEvent({
        key: "Escape",
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
        isComposing: true,
      }),
      null,
    );
    assert.equal(
      shortcutFromEvent({
        key: "ArrowLeft",
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
        metaKey: false,
      }),
      "Alt+ArrowLeft",
    );
  });

  it("matches exact bindings including modifiers", () => {
    assert.equal(
      matchesShortcut(
        { key: "Escape", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
        "Escape",
      ),
      true,
    );
    assert.equal(
      matchesShortcut(
        { key: "Escape", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false },
        "Escape",
      ),
      false,
    );
    assert.equal(
      matchesShortcut(
        { key: "ArrowLeft", ctrlKey: false, altKey: true, shiftKey: false, metaKey: false },
        "Alt+ArrowLeft",
      ),
      true,
    );
  });
});
