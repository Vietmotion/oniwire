const test = require("node:test");
const assert = require("node:assert/strict");
const inside = require("../scripts/package-inside");

const node = (id, type) => ({ id, type, pos: { x: 0, y: 0 }, params: {} });
const wire = (a, ap, b, bp) => ({ from: { nodeId: a, port: ap }, to: { nodeId: b, port: bp } });
const ports = n => n.type === "Source" ? { inputs: [], outputs: ["out"] }
  : n.type === "Effect" ? { inputs: ["in"], outputs: ["out"] } : null;
const params = () => ({
  graph: { nodes: [node("1", "Effect")], wires: [], groups: [] },
  inputs: [{ port: "in1", to: { nodeId: "1", port: "in" } }],
  outputs: [{ port: "out1", from: { nodeId: "1", port: "out" } }],
  origin: { x: 0, y: 0 }
});

test("Inside adds nodes and rewires while preserving connected boundary ports", () => {
  const original = params();
  const child = inside.create(original, 10, 1, {});
  child.nodes.push(node("10", "Effect"));
  child.wires = child.wires.filter(w => w.to.nodeId !== "__package_output_out1");
  child.wires.push(wire("1", "out", "10", "in"), wire("10", "out", "__package_output_out1", "in"));
  const result = inside.extract(child, original, "2", [wire("2", "out1", "3", "in")], ports);
  assert.deepEqual(result.graph.wires, [wire("1", "out", "10", "in")]);
  assert.deepEqual(result.outputs[0].from, { nodeId: "10", port: "out" });
  assert.equal(original.graph.nodes.length, 1);
});

test("Inside rejects losing connected ports and cycles", () => {
  const original = params();
  const child = inside.create(original, 10, 1, {});
  child.wires = child.wires.filter(w => w.to.nodeId !== "__package_output_out1");
  assert.throws(() => inside.extract(child, original, "2", [wire("2", "out1", "3", "in")], ports), /connected outside/);
  child.nodes.push(node("10", "Effect"));
  child.wires = [wire("1", "out", "10", "in"), wire("10", "out", "1", "in")];
  assert.throws(() => inside.extract(child, original, "2", [], ports), /cycle/);
});

test("Inside exposes one input to several nodes", () => {
  const original = params();
  const child = inside.create(original, 10, 1, {});
  child.nodes.push(node("10", "Effect"));
  child.wires.push(wire("__package_input_in1", "out", "10", "in"));
  const result = inside.extract(child, original, "2", [], ports);
  assert.deepEqual(result.inputs, [
    { port: "in1", to: { nodeId: "1", port: "in" } },
    { port: "in1", to: { nodeId: "10", port: "in" } }
  ]);
});

test("an empty Package can be opened and newly added nodes expose their ports", () => {
  const original = { graph: { nodes: [], wires: [], groups: [] }, inputs: [], outputs: [] };
  const empty = inside.create(original, 10, 1, {});
  assert.deepEqual(inside.extract(empty, original, "2", [], ports).graph.nodes, []);
  empty.nodes.push(node("10", "Effect"));
  const result = inside.extract(empty, original, "2", [], ports);
  assert.deepEqual(result.inputs, [{ port: "in1", to: { nodeId: "10", port: "in" } }]);
  assert.deepEqual(result.outputs, [{ port: "out1", from: { nodeId: "10", port: "out" } }]);
});

test("single-output Package always has an Output node and exposes only its connection", () => {
  const original = { graph: { nodes: [], wires: [], groups: [] }, inputs: [], outputs: [], singleOutput: true };
  const child = inside.create(original, 10, 1, {});
  assert.equal(child.nodes.filter(n => n.type === "PackageOutput").length, 1);
  assert.deepEqual(inside.extract(child, original, "2", [], ports).outputs, []);
  child.nodes.push(node("10", "Effect"));
  child.wires.push(wire("10", "out", "__package_output_out1", "in"));
  const result = inside.extract(child, original, "2", [], ports);
  assert.deepEqual(result.inputs, []);
  assert.deepEqual(result.outputs, [{ port: "out1", from: { nodeId: "10", port: "out" } }]);
  child.nodes = child.nodes.filter(n => n.type !== "PackageOutput");
  assert.throws(() => inside.extract(child, original, "2", [], ports), /Output node is required/);
});

test("Package Output saves custom resolution and can return to inherited resolution", () => {
  const original = { graph: { nodes: [], wires: [], groups: [] }, inputs: [], outputs: [],
    singleOutput: true, outputSize: { width: 500, height: 300 } };
  const child = inside.create(original, 10, 1, {}, { width: 1280, height: 720 });
  const output = child.nodes.find(n => n.type === "PackageOutput");
  assert.equal(output.params.width, 500);
  output.params.height = 600;
  const custom = inside.extract(child, original, "2", [], ports);
  assert.deepEqual(custom.outputSize, { width: 500, height: 600 });
  output.params.width = 0;
  assert.throws(() => inside.extract(child, original, "2", [], ports), /positive whole numbers/);
  output.params.sizeMode = "inherit";
  assert.equal(inside.extract(child, original, "2", [], ports).outputSize, undefined);
});
