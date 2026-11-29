const test = require("node:test");
const assert = require("node:assert/strict");
const { pack, unpack, flatten, addToPackage } = require("../scripts/package-graph");

const node = (id, type = "Shape") => ({ id, type, pos: { x: Number(id) * 10, y: 0 }, params: {} });
const wire = (from, fromPort, to, toPort) => ({
  from: { nodeId: from, port: fromPort }, to: { nodeId: to, port: toPort }
});
const normalize = graph => ({
  nodes: [...graph.nodes].sort((a, b) => a.id.localeCompare(b.id)),
  wires: [...graph.wires].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  groups: [...(graph.groups || [])].sort((a, b) => a.id.localeCompare(b.id))
});

test("pack and unpack preserve crossing wires, fan-out and groups", () => {
  const graph = {
    nodes: [node("1"), node("2"), node("3"), node("4"), node("5", "Output")],
    wires: [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in"),
      wire("3", "layer", "4", "in"), wire("3", "layer", "5", "in")],
    groups: [{ id: "g1", memberIds: ["2", "3"] }]
  };
  const before = structuredClone(graph);
  const packed = pack(graph, ["2", "3"], "6");
  assert.deepEqual(graph, before);
  const pkg = packed.nodes.find(item => item.type === "Package");
  assert.equal(pkg.params.inputs.length, 1);
  assert.equal(pkg.params.outputs.length, 1);
  assert.equal(packed.wires.filter(item => item.from.nodeId === "6").length, 2);
  assert.deepEqual(normalize(unpack(packed, "6")), normalize(graph));
});

test("packing refuses partial groups and selections that introduce cycles", () => {
  const graph = {
    nodes: [node("1"), node("2"), node("3")],
    wires: [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in")],
    groups: [{ id: "g1", memberIds: ["1", "2"] }]
  };
  assert.throws(() => pack(graph, ["1"], "4"), /every node in a group/);
  graph.groups = [];
  assert.throws(() => pack(graph, ["1", "3"], "4"), /create a cycle/);
});

test("unpack refuses collisions and missing port mappings", () => {
  const graph = { nodes: [node("1"), node("2")], wires: [wire("1", "layer", "2", "in")] };
  const packed = pack(graph, ["1"], "3");
  const collision = structuredClone(packed);
  collision.nodes.push(node("1"));
  assert.throws(() => unpack(collision, "3"), /node ID already exists/);
  packed.nodes.find(item => item.id === "3").params.outputs = [];
  assert.throws(() => unpack(packed, "3"), /missing Package output/);
});

test("pack exposes unconnected inputs and all outputs for later wiring", () => {
  const graph = { nodes: [node("1"), node("2")], wires: [wire("1", "layer", "2", "in")] };
  const packed = pack(graph, ["1", "2"], "3", {
    getInputs: item => item.id === "2" ? ["in", "mask"] : [],
    getOutputs: () => ["layer"]
  });
  const pkg = packed.nodes[0];
  assert.deepEqual(pkg.params.inputs, [{ port: "in1", to: { nodeId: "2", port: "mask" } }]);
  assert.deepEqual(pkg.params.outputs, [
    { port: "out1", from: { nodeId: "1", port: "layer" } },
    { port: "out2", from: { nodeId: "2", port: "layer" } }
  ]);
  assert.deepEqual(normalize(unpack(packed, "3")), normalize(graph));
});

test("moving a Package moves its nodes and groups and preserves crossing wire metadata", () => {
  const graph = {
    nodes: [node("1"), node("2")],
    wires: [{ ...wire("1", "layer", "2", "in"), label: "original" }],
    groups: [{ id: "g1", memberIds: ["1"], rect: { x: 5, y: 7, w: 100, h: 100 } }]
  };
  const packed = pack(graph, ["1"], "3");
  const pkg = packed.nodes.find(item => item.id === "3");
  pkg.pos.x += 30;
  pkg.pos.y -= 4;
  const unpacked = unpack(packed, "3");
  assert.deepEqual(unpacked.nodes.find(item => item.id === "1").pos, { x: 40, y: -4 });
  assert.deepEqual(unpacked.groups[0].rect, { x: 35, y: 3, w: 100, h: 100 });
  assert.equal(unpacked.wires[0].label, "original");
});

test("unpack rejects invalid mappings even when their ports are not connected", () => {
  const packed = pack({ nodes: [node("1")], wires: [] }, ["1"], "2", {
    getOutputs: () => ["layer"]
  });
  packed.nodes[0].params.outputs[0].from.nodeId = "missing";
  assert.throws(() => unpack(packed, "2"), /Invalid Package port mapping/);
});

test("unpack refuses outer group membership and conflicting input mappings", () => {
  const graph = { nodes: [node("1"), node("2")], wires: [wire("1", "layer", "2", "in")] };
  const packed = pack(graph, ["1", "2"], "3", { getInputs: item => item.id === "2" ? ["mask"] : [] });
  const grouped = structuredClone(packed);
  grouped.groups = [{ id: "g1", memberIds: ["3"] }];
  assert.throws(() => unpack(grouped, "3"), /outer group/);
  const invalid = structuredClone(packed);
  invalid.nodes[0].params.inputs[0].to.port = "in";
  assert.throws(() => unpack(invalid, "3"), /Conflicting Package input/);
});

test("flatten restores newly connected exposed ports for export without altering the project", () => {
  const graph = { nodes: [node("1"), node("2"), node("3")], wires: [] };
  const packed = pack(graph, ["2"], "4", {
    getInputs: () => ["in"], getOutputs: () => ["layer"]
  });
  packed.wires.push(wire("1", "layer", "4", "in1"), wire("4", "out1", "3", "in"));
  const snapshot = structuredClone(packed);
  const exported = flatten(packed);
  assert.deepEqual(packed, snapshot);
  assert.deepEqual(exported.wires, [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in")]);
  assert.equal(exported.nodes.some(item => item.type === "Package"), false);
});

test("flatten exports Packages inside groups without changing the editable graph", () => {
  const graph = { nodes: [node("1"), node("2")], wires: [wire("1", "layer", "2", "in")] };
  const packed = pack(graph, ["1"], "3");
  packed.groups = [{ id: "g1", memberIds: ["3", "2"], bypassed: false }];
  const before = structuredClone(packed);
  const exported = flatten(packed);
  assert.deepEqual(packed, before);
  assert.deepEqual(exported.groups[0].memberIds, ["2"]);
  assert.deepEqual(exported.wires, graph.wires);
  packed.groups[0].bypassed = true;
  assert.throws(() => flatten(packed), /bypassed group/);
});

test("an output used inside can also be connected outside and unpacked", () => {
  const graph = { nodes: [node("1"), node("2"), node("3")], wires: [wire("1", "layer", "2", "in")] };
  const packed = pack(graph, ["1", "2"], "4", {
    getOutputs: () => ["layer"]
  });

  packed.wires.push(wire("4", "out1", "3", "in"));
  const unpacked = unpack(packed, "4");
  assert.deepEqual(normalize(unpacked).wires, normalize({
    nodes: [], wires: [wire("1", "layer", "2", "in"), wire("1", "layer", "3", "in")]
  }).wires);
});

test("one Package input may fan out to multiple inner inputs", () => {
  const graph = { nodes: [node("1"), node("2"), node("3")], wires: [wire("1", "layer", "2", "in")] };
  const packed = pack(graph, ["2", "3"], "4");
  packed.nodes.find(n => n.id === "4").params.inputs.push({ port: "in1", to: { nodeId: "3", port: "in" } });
  const unpacked = unpack(packed, "4");
  assert.deepEqual(normalize(unpacked).wires, normalize({
    nodes: [], wires: [wire("1", "layer", "2", "in"), wire("1", "layer", "3", "in")]
  }).wires);
});

test("adding nodes to an existing Package preserves connections, port names and Package settings", () => {
  const graph = {
    nodes: [node("1"), node("2"), node("3"), node("4")],
    wires: [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in"), wire("3", "layer", "4", "in")],
    groups: []
  };
  const options = { getInputs: () => ["in"], getOutputs: () => ["layer"] };
  const packed = pack(graph, ["2"], "5", options);
  const original = packed.nodes.find(n => n.id === "5");
  original.name = "My package";
  original.params.cacheMode = "browser";
  const before = structuredClone(packed);
  const result = addToPackage(packed, "5", ["3"], options);
  const pkg = result.nodes.find(n => n.id === "5");
  assert.deepEqual(packed, before);
  assert.equal(pkg.name, "My package");
  assert.equal(pkg.params.cacheMode, "browser");
  assert.equal(pkg.params.inputs.find(b => b.to.nodeId === "2").port, "in1");
  assert.equal(pkg.params.outputs.find(b => b.from.nodeId === "2").port, "out1");
  assert.deepEqual(normalize(unpack(result, "5")), normalize(graph));
});

test("adding to an empty Package and rejecting invalid selections", () => {
  const graph = {
    nodes: [node("1"), { id: "2", type: "Package", name: "Package", pos: { x: 30, y: 0 },
      params: { graph: { nodes: [], wires: [], groups: [] }, inputs: [], outputs: [], origin: { x: 30, y: 0 } } }],
    wires: [], groups: []
  };
  const result = addToPackage(graph, "2", ["1"], { getOutputs: () => ["layer"] });
  assert.equal(result.nodes.find(n => n.id === "2").params.graph.nodes[0].id, "1");
  assert.throws(() => addToPackage(graph, "2", ["2"]), /outside the Package/);
});

test("adding nodes preserves a shared Package input without duplicate external wires", () => {
  const graph = { nodes: [node("1"), node("2"), node("3"), node("4")],
    wires: [wire("1", "layer", "2", "in"), wire("1", "layer", "3", "in")], groups: [] };
  const packed = pack(graph, ["2", "3"], "5", { getOutputs: () => ["layer"] });
  const pkg = packed.nodes.find(n => n.id === "5");
  pkg.params.inputs[1].port = "in1";
  packed.wires = packed.wires.filter(w => w.to.port !== "in2");
  const result = addToPackage(packed, "5", ["4"], { getOutputs: () => ["layer"] });
  assert.equal(result.wires.filter(w => w.to.nodeId === "5" && w.to.port === "in1").length, 1);
  assert.deepEqual(normalize(unpack(result, "5")), normalize(graph));
});

test("single-output packing rejects incoming and distinct outgoing sources without mutation", () => {
  const graph = { nodes: [node("1"), node("2"), node("3"), node("4")],
    wires: [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in"),
      wire("1", "layer", "4", "in")], groups: [] };
  const before = structuredClone(graph);
  const options = { singleOutput: true, getOutputs: () => ["layer"] };
  assert.throws(() => pack(graph, ["2"], "5", options), /wire enters/);
  assert.throws(() => pack(graph, ["1", "2"], "5", options), /Multiple different outputs/);
  assert.deepEqual(graph, before);
  graph.wires = [wire("1", "layer", "3", "in"), wire("1", "layer", "4", "in")];
  const packed = pack(graph, ["1"], "5", options);
  assert.deepEqual(packed.nodes.find(n => n.id === "5").params.inputs, []);
  assert.deepEqual(normalize(unpack(packed, "5")), normalize(graph));
});

test("single-output packages choose an unambiguous terminal and retain it when adding nodes", () => {
  const options = { singleOutput: true, getOutputs: () => ["layer"] };
  const graph = { nodes: [node("1"), node("2"), node("3")],
    wires: [wire("1", "layer", "2", "in")], groups: [] };
  const packed = pack(graph, ["1", "2"], "4", options);
  assert.deepEqual(packed.nodes.find(n => n.id === "4").params.outputs,
    [{ port: "out1", from: { nodeId: "2", port: "layer" } }]);
  const added = addToPackage(packed, "4", ["3"], options);
  assert.deepEqual(added.nodes.find(n => n.id === "4").params.outputs,
    [{ port: "out1", from: { nodeId: "2", port: "layer" } }]);
  assert.deepEqual(normalize(unpack(added, "4")), normalize(graph));
  assert.deepEqual(pack({ ...graph, wires: [] }, ["1", "2"], "4", options)
    .nodes.find(n => n.id === "4").params.outputs, []);
});

test("custom resolution is not silently discarded by unpack or graph export", () => {
  const options = { singleOutput: true, getOutputs: () => ["layer"] };
  const graph = { nodes: [node("1"), node("2")], wires: [], groups: [] };
  const packed = pack(graph, ["1"], "3", options);
  packed.nodes.find(n => n.id === "3").params.outputSize = { width: 500, height: 500 };
  assert.throws(() => unpack(packed, "3"), /cannot be preserved/);
  assert.throws(() => flatten(packed), /cannot be preserved/);
  const added = addToPackage(packed, "3", ["2"], options);
  assert.deepEqual(added.nodes.find(n => n.id === "3").params.outputSize, { width: 500, height: 500 });
});
