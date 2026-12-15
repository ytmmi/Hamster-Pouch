import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createEventChannel, createStore } from "./createStore.ts";

describe("createStore", () => {
  it("returns stable reference and notifies only when value changes", () => {
    const store = createStore(1);
    let calls = 0;
    const unsub = store.subscribe(() => {
      calls += 1;
    });

    assert.equal(store.get(), 1);
    store.set(1);
    assert.equal(calls, 0);

    store.set(2);
    assert.equal(store.get(), 2);
    assert.equal(calls, 1);

    unsub();
    unsub(); // idempotent
    store.set(3);
    assert.equal(calls, 1);
  });

  it("respects custom equals function", () => {
    const initial = { a: 1, b: "x" };
    const store = createStore(initial, (p, n) => p.a === n.a && p.b === n.b);
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });

    store.set({ a: 1, b: "x" });
    assert.equal(calls, 0);
    assert.equal(store.get(), initial);

    const next = { a: 2, b: "x" };
    store.set(next);
    assert.equal(calls, 1);
    assert.equal(store.get(), next);
  });

  it("iterates listener snapshot safely when a listener unsubscribes itself", () => {
    const store = createStore(0);
    const seen: string[] = [];
    let unsubA: () => void = () => {};
    unsubA = store.subscribe(() => {
      seen.push("A");
      unsubA();
    });
    store.subscribe(() => {
      seen.push("B");
    });

    store.set(1);
    assert.deepEqual(seen, ["A", "B"]);

    store.set(2);
    assert.deepEqual(seen, ["A", "B", "B"]);
  });
});

describe("createEventChannel", () => {
  it("delivers payload to active subscribers without retaining history", () => {
    const channel = createEventChannel<[string, number]>();
    const received: Array<[string, number]> = [];
    const unsub = channel.subscribe((name, count) => {
      received.push([name, count]);
    });

    channel.emit("scan", 3);
    unsub();
    channel.emit("scan", 4);

    assert.deepEqual(received, [["scan", 3]]);
  });
});
