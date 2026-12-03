const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluate } = require("../scripts/package-evaluate");
const { pack } = require("../scripts/package-graph");

const node = (id, type) => ({ id, type, pos: { x: 0, y: 0 }, params: {} });
const wire = (from, fromPort, to, toPort) => ({
  from: { nodeId: from, port: fromPort }, to: { nodeId: to, port: toPort }
});
const options = {
  getInputPorts: n => n.type === "Package" ? n.params.inputs.map(x => x.port) : n.type === "Source" ? [] : ["in"],
  getOutputPorts: n => n.type === "Package" ? n.params.outputs.map(x => x.port) : ["out"],
  runNode: (n, inputs) => n.type === "Source" ? n.id : `${n.id}(${inputs.in})`
};

test("nested Package preserves distinct inputs and outputs", async () => {
  const graph = {
    nodes: [node("1", "Source"), node("2", "Op"), node("3", "Op"), node("4", "Op"), node("5", "Op")],
    wires: [wire("1", "out", "2", "in"), wire("2", "out", "3", "in"),
      wire("2", "out", "4", "in"), wire("3", "out", "5", "in")]
  };
  const original = await evaluate(graph, options);
  const packed = pack(graph, ["2", "3"], "6");
  const result = await evaluate(packed, options);
  assert.equal(result.get("4").out, original.get("4").out);
  assert.equal(result.get("5").out, original.get("5").out);
  const nested = pack(packed, ["6", "4"], "7");
  const again = await evaluate(nested, options);
  assert.equal(again.get("5").out, original.get("5").out);
});

test("valid cache hit skips execution inside the Package", async () => {
  const graph = { nodes: [node("1", "Source"), node("2", "Op")], wires: [wire("1", "out", "2", "in")] };
  const packed = pack(graph, ["1"], "3");
  let executed = false;
  const result = await evaluate(packed, {
    ...options,
    runNode: (n, inputs) => {
      if(n.id === "1") executed = true;
      return options.runNode(n, inputs);
    },
    readPackage: () => ({ out1: "cached" })
  });
  assert.equal(executed, false);
  assert.equal(result.get("2").out, "2(cached)");
});

test("cache miss evaluates the Package and provides its input and result to the writer", async () => {
  const graph = { nodes: [node("1", "Source"), node("2", "Op"), node("3", "Op")],
    wires: [wire("1", "out", "2", "in"), wire("2", "out", "3", "in")] };
  const packed = pack(graph, ["2"], "4");
  let written;
  const result = await evaluate(packed, {
    ...options,
    readPackage: () => null,
    writePackage: (pkg, inputs, _graph, outputs) => { written = { id: pkg.id, inputs, outputs }; }
  });
  assert.equal(result.get("3").out, "3(2(1))");
  assert.deepEqual(written, { id: "4", inputs: { in1: "1" }, outputs: { out1: "2(1)" } });
});

test("cached nodes skip upstream work unless another output needs it", async () => {
  const graph = { nodes: [node("1", "Source"), node("2", "Op"), node("3", "Op"), node("4", "Op")],
    wires: [wire("1", "out", "2", "in"), wire("1", "out", "3", "in"), wire("3", "out", "4", "in")] };
  const executed = [];
  const result = await evaluate(graph, {
    ...options,
    targetIds: ["2", "4"],
    readNode: n => n.id === "2" ? "cached" : null,
    runNode: (n, inputs) => { executed.push(n.id); return options.runNode(n, inputs); }
  });
  assert.equal(result.get("2").out, "cached");
  assert.equal(result.get("4").out, "4(3(1))");
  assert.deepEqual(executed, ["1", "3", "4"]);
});

test("node cache cannot hide a cycle", async () => {
  const graph = { nodes: [node("1", "Op"), node("2", "Op")],
    wires: [wire("1", "out", "2", "in"), wire("2", "out", "1", "in")] };
  await assert.rejects(evaluate(graph, { ...options, targetIds: ["2"], readNode: () => "cached" }), /Cycle/);
});

test("rejects invalid graph inputs and cycles", async () => {
  const graph = { nodes: [node("1", "Op"), node("2", "Op")],
    wires: [wire("1", "out", "2", "in"), wire("2", "out", "1", "in")] };
  await assert.rejects(evaluate(graph, options), /Cycle/);
  graph.wires.pop();
  await assert.rejects(evaluate(graph, { ...options, bindings: [{ port: "in1", to: { nodeId: "2", port: "in" } }] }), /Conflicting/);
});

test("rejects wires and bindings referencing nonexistent ports", async () => {
  const graph = { nodes: [node("1", "Source"), node("2", "Op")],
    wires: [wire("1", "missing", "2", "in")] };
  await assert.rejects(evaluate(graph, options), /Invalid wire/);
  graph.wires = [];
  await assert.rejects(evaluate(graph, { ...options,
    bindings: [{ port: "in1", to: { nodeId: "2", port: "missing" } }] }), /Invalid Package input/);
  await assert.rejects(evaluate(graph, { ...options,
    bindings: [{ port: "in1", to: { nodeId: "2", port: "in" } },
      { port: "in1", to: { nodeId: "2", port: "in" } }] }), /Conflicting Package input/);
});
