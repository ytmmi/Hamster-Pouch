import assert from "node:assert/strict";
import test from "node:test";
import type { BlueprintGraph } from "@hamster-pouch/config";

import { diffGroupsIntoBlueprint, panelIdsOfGroup } from "./blueprintSyncHelper.ts";

test("panelIdsOfGroup extracts real panel ids from Dockview panel arrays", () => {
  assert.deepEqual(
    panelIdsOfGroup({ panels: [{ id: "media" }, { id: "player" }] }),
    ["media", "player"],
  );
  assert.deepEqual(panelIdsOfGroup({ panels: { media: {}, player: {} } }), [
    "media",
    "player",
  ]);
  assert.deepEqual(panelIdsOfGroup({ panels: [] }), []);
});

test("diffGroupsIntoBlueprint extracts real panel ids from Dockview panel arrays", () => {
  const doc: BlueprintGraph = {
    schema_version: 3,
    layers: [{ key: "l_main", name: "主界面", is_home: true }],
    nodes: [],
    edges: [],
  };
  const next = diffGroupsIntoBlueprint(
    [{ id: "4", panels: [{ id: "media" }, { id: "player" }] }],
    doc,
    { layerKey: "l_main" },
  );
  const panelIds = next.nodes
    .filter((node) => node.type === "control")
    .map((node) => node.panel_id);

  assert.deepEqual(panelIds, ["media", "player"]);
  assert.ok(!panelIds.includes("0"), "must not create numeric index control 0");
  assert.ok(!panelIds.includes("1"), "must not create numeric index control 1");
  assert.equal(next.edges.filter((edge) => edge.kind === "contains").length, 2);
});

test("diffGroupsIntoBlueprint reuses existing controls on the same layer", () => {
  const doc: BlueprintGraph = {
    schema_version: 3,
    layers: [{ key: "l_main", name: "主界面", is_home: true }],
    nodes: [
      {
        key: "c_media_existing",
        type: "control",
        layer: "l_main",
        panel_id: "media",
        position: { x: 40, y: 40 },
      },
    ],
    edges: [],
  };
  const next = diffGroupsIntoBlueprint(
    [{ id: "4", panels: [{ id: "media" }, { id: "musicpreview" }] }],
    doc,
    { layerKey: "l_main" },
  );
  const mediaControls = next.nodes.filter(
    (node) => node.type === "control" && node.panel_id === "media",
  );
  assert.equal(mediaControls.length, 1);
  assert.equal(mediaControls[0].key, "c_media_existing");

  const musicPreviewControls = next.nodes.filter(
    (node) => node.type === "control" && node.panel_id === "musicpreview",
  );
  assert.equal(musicPreviewControls.length, 1);
  assert.equal(musicPreviewControls[0].layer, "l_main");
});

test("diffGroupsIntoBlueprint scopes control deduplication to the target layer", () => {
  const doc: BlueprintGraph = {
    schema_version: 3,
    layers: [
      { key: "l_main", name: "主界面", is_home: true },
      { key: "l_2", name: "界面 2", is_home: false },
    ],
    nodes: [
      {
        key: "c_sources_l2",
        type: "control",
        layer: "l_2",
        panel_id: "sources",
        position: { x: 40, y: 40 },
      },
    ],
    edges: [],
  };
  const next = diffGroupsIntoBlueprint(
    [{ id: "2", panels: [{ id: "sources" }, { id: "albums" }] }],
    doc,
    { layerKey: "l_main" },
  );
  const mainSources = next.nodes.filter(
    (node) => node.type === "control" && node.layer === "l_main" && node.panel_id === "sources",
  );
  const layer2Sources = next.nodes.filter(
    (node) => node.type === "control" && node.layer === "l_2" && node.panel_id === "sources",
  );
  assert.equal(mainSources.length, 1);
  assert.equal(layer2Sources.length, 1);
  assert.notEqual(mainSources[0].key, "c_sources_l2");

  const groupEdgeToL2 = next.edges.some((edge) => edge.to === "c_sources_l2");
  assert.equal(groupEdgeToL2, false);
});
