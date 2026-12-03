const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const graphApi = require("../scripts/package-graph");
const evaluator = require("../scripts/package-evaluate");
const cacheApi = require("../scripts/package-cache");
const layerCache = require("../scripts/package-layer-cache");

function harness(nodes, wires){
  const buttons = new Map();
  function element(tag = "div"){
    return {
      nodeType: 1, tagName: tag.toUpperCase(), attributes: [], childNodes: [], style: {}, dataset: {},
      setAttribute(name, value){ this.attributes.push({ name, value }); },
      appendChild(child){ this.childNodes.push(child); }
    };
  }
  const div = () => element();
  function cloneLayer(source){
    const clone = element(source.tagName);
    clone.attributes = source.attributes.map(attribute => ({ ...attribute }));
    clone.style = { ...source.style };
    clone.dataset = { ...source.dataset };
    clone.childNodes = source.childNodes.map(cloneLayer);
    return clone;
  }
  const document = { getElementById(id){
    if(!buttons.has(id)) buttons.set(id, { addEventListener(_type, fn){ this.click = fn; } });
    return buttons.get(id);
  }, createElement: tag => element(tag) };
  const entries = new Map();
  const browserStore = {
    async get(key){ return entries.get(key) || null; },
    async put(key, value){ entries.set(key, value); }
  };
  const window = {
    oniwirePackageGraph: graphApi,
    oniwirePackageEvaluate: evaluator,
    oniwirePackageLayerCache: layerCache,
    createOniwireInsideEditor: () => () => {},
    oniwirePackageCache: {
      hash: value => cacheApi.hash(value, webcrypto),
      createBrowserStore: () => browserStore,
      createStore: directory => directory.store
    }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve("../scripts/package-ui.js"), "utf8"),
    { window, document, console: { error(){}, warn(){} }, Blob, Set, Map, structuredClone });
  const state = {
    nodes: new Map(nodes.map(node => [node.id, node])), wires, groups: new Map(),
    selectedNodes: new Set(), selected: null, nextId: 10
  };
  let history = 0, executions = 0;
  const canvases = [];
  const defs = {
    Ramp: { inputs: [], outputs: ["ramp"], run: node => { executions++; return { stops: node.params.stops }; } },
    Color: { inputs: [], outputs: ["layer"], run: node => {
      executions++; node._transient = true;
      const el = div(); el.setAttribute("style", `background:${node.params.color}`); return { el };
    } },
    Image: { inputs: [], outputs: ["layer"], run: node => {
      executions++; const el = div(), img = element("img");
      img.setAttribute("src", node.params.imageUrl || node.params.src);
      img.setAttribute("alt", "Embedded image");
      el.appendChild(img); return { el };
    } },
    Glow: { inputs: ["in"], outputs: ["layer"], run: (_node, inputs) => {
      executions++; const el = div(); el.setAttribute("style", "filter:blur(4px)"); el.appendChild(inputs.in.el); return { el };
    } },
    Curves: { inputs: ["in", "mask"], outputs: ["layer"], run: (node, inputs) => {
      executions++; const el = div(); el.setAttribute("style", `curves:${node.params.value || 0}`); el.appendChild(inputs.in.el); return { el };
    } },
    Motion: { inputs: ["in"], outputs: ["layer"], run: (_node, inputs) => { executions++; return inputs.in; } },
    Gradient: { inputs: ["ramp"], outputs: ["layer"], run: (_node, inputs) => inputs.ramp },
    Output: { inputs: ["in"], outputs: [] }
  };
  const messages = [];
  let layerBytes = 1024;
  const size = { width: 1280, height: 720 };
  const api = window.createOniwirePackageIntegration({
    state, defs,
    getInputs: (_node, def) => def.inputs,
    getOutputs: (_node, def) => def.outputs,
    serializeGraph: () => ({ nodes: [...state.nodes.values()], wires: state.wires, groups: [...state.groups.values()] }),
    pushHistory: () => history++,
    render(){}, renderInspector(){}, evaluateAndRender(){}, markNodeOutput: (_node, result) => result,
    toast: message => messages.push(message), canvasSize: () => ({ ...size }),
    cloneCachedLayer: cloneLayer, cachedLayerBytes: () => layerBytes,
    encodeColorStage: async el => ({ png: new Blob([JSON.stringify(el.attributes)]), width: 10, height: 10 }),
    decodeColorStage: async png => { const el = div(); el.attributes = JSON.parse(await png.text()); return { el }; },
    runWithCanvas: (size, run) => { canvases.push(size); return run(); }
  });
  return { state, buttons, api, entries, messages, canvases, defs, size, window,
    setLayerBytes: value => { layerBytes = value; }, get history(){ return history; }, get executions(){ return executions; } };
}

const node = (id, type, params = {}) => ({ id, type, pos: { x: 0, y: 0 }, params });
const wire = (from, fromPort, to, toPort) => ({
  from: { nodeId: from, port: fromPort }, to: { nodeId: to, port: toPort }
});

test("app packs, evaluates and restores connections on unpack", async () => {
  const input = { stops: [{ pos: 0, color: "#000000" }, { pos: 100, color: "#ffffff" }] };
  const h = harness([node("1", "Ramp", input), node("2", "Gradient"), node("3", "Output")],
    [wire("1", "ramp", "2", "ramp"), wire("2", "layer", "3", "in")]);
  h.state.selected = "2";
  h.state.selectedNodes = new Set(["1", "2"]);
  h.buttons.get("btnPack").click();
  const pkg = h.state.nodes.get("10");
  const output = await h.api.evaluatePackage(pkg, {});
  assert.deepEqual(output.out1, input);
  assert.equal(h.history, 1);
  assert.deepEqual(h.api.flattenGraph(h.api.flattenGraph({
    nodes: [...h.state.nodes.values()], wires: h.state.wires, groups: []
  })).wires, [wire("2", "layer", "3", "in"), wire("1", "ramp", "2", "ramp")]);
  h.buttons.get("btnUnpack").click();
  assert.equal(h.state.nodes.has("2"), true);
  assert.equal(h.state.nodes.has("10"), false);
  assert.equal(h.history, 2);
});

test("browser cache avoids rerunning Ramp and repairs corrupt entries", async () => {
  const stops = [{ pos: 0, color: "#000000" }, { pos: 100, color: "#ffffff" }];
  const h = harness([node("1", "Ramp", { stops })], []);
  h.state.selected = "1";
  h.state.selectedNodes.add("1");
  h.buttons.get("btnPack").click();
  const pkg = h.state.nodes.get("10");
  pkg.params.cacheMode = "browser";
  await h.api.evaluatePackage(pkg, {});
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 1);
  const [key] = h.entries.keys();
  h.entries.set(key, new Blob(["corrupt"]));
  await h.api.evaluatePackage(pkg, {});
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 2);
  assert.match(h.messages.at(-1), /cache unavailable.*Recomputing/);
});

test("app refuses unsupported nodes without changing the graph or history", () => {
  const h = harness([node("1", "Output")], []);
  h.state.selected = "1";
  h.state.selectedNodes.add("1");
  h.buttons.get("btnPack").click();
  assert.equal(h.state.nodes.has("1"), true);
  assert.equal(h.history, 0);
  assert.match(h.messages.at(-1), /Unsupported Package nodes: Output/);
});

test("dropping a node into an existing Package preserves its wires and can be unpacked", () => {
  const h = harness([node("1", "Ramp"), node("2", "Gradient"), node("3", "Output")],
    [wire("1", "ramp", "2", "ramp"), wire("2", "layer", "3", "in")]);
  h.state.nodes.set("10", { ...node("10", "Package"), name: "Package",
    params: { graph: { nodes: [], wires: [], groups: [] }, inputs: [], outputs: [], origin: { x: 0, y: 0 } } });
  assert.equal(h.api.addToPackage("10", ["1", "2"]), true);
  assert.equal(h.state.nodes.has("2"), false);
  assert.equal(h.state.nodes.get("10").params.graph.nodes.length, 2);
  assert.equal(h.history, 1);
  h.api.unpack();
  assert.deepEqual(h.state.wires, [wire("2", "layer", "3", "in"), wire("1", "ramp", "2", "ramp")]);
  assert.equal(h.state.nodes.has("2"), true);
});

test("static layer cache skips evaluation, invalidates on edits, and repairs corruption", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Glow"), node("3", "Output")],
    [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in")]);
  h.state.selected = "2";
  h.state.selectedNodes = new Set(["1", "2"]);
  h.buttons.get("btnPack").click();
  const pkg = h.state.nodes.get("10");
  pkg.params.cacheMode = "browser";
  const first = await h.api.evaluatePackage(pkg, {});
  const second = await h.api.evaluatePackage(pkg, {});
  assert.equal(pkg.params.graph.nodes.find(n => n.id === "1")._transient, undefined);
  const port = h.state.wires.find(item => item.to.nodeId === "3").from.port;
  assert.equal(h.executions, 2);
  assert.deepEqual(layerCache.encode(first[port].el), layerCache.encode(second[port].el));
  pkg.params.graph.nodes.find(n => n.id === "1").params.color = "blue";
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 4);
  for(const key of h.entries.keys()) h.entries.set(key, new Blob(["broken"]));
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 6);
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 6);
});

test("embedded image effects cache through a downstream node and invalidate changed image data", async () => {
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lS8AAAAASUVORK5CYII=";
  const otherPng = png.replace("42mP8", "42mP9");
  const h = harness([node("1", "Image", { src: png }), node("2", "Glow"), node("3", "Glow"), node("4", "Output")],
    [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in"), wire("3", "layer", "4", "in")]);
  h.state.selected = "2";
  h.state.selectedNodes = new Set(["1", "2"]);
  h.buttons.get("btnPack").click();
  const pkg = h.state.nodes.get("10");
  pkg.params.cacheMode = "browser";
  const port = h.state.wires.find(item => item.to.nodeId === "3").from.port;
  const miss = await h.api.evaluatePackage(pkg, {});
  const hit = await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 2);
  assert.deepEqual(layerCache.encode(miss[port].el, [png]), layerCache.encode(hit[port].el, [png]));
  assert.equal((await [...h.entries.values()][0].text()).includes(png), false);
  pkg.params.graph.nodes.find(n => n.id === "1").params.src = otherPng;
  const changed = await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 4);
  assert.equal(changed[port].el.childNodes[0].childNodes[0].attributes.find(a => a.name === "src").value, otherPng);
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 4);
  h.state.wires.find(item => item.from.nodeId === "10").to.port = "mask";
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 6);
});

test("custom Package resolution evaluates in its own canvas and clips the layer", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Output")],
    [wire("1", "layer", "2", "in")]);
  h.state.selected = "1";
  h.state.selectedNodes.add("1");
  h.api.packSelection();
  const pkg = h.state.nodes.get("10");
  pkg.params.outputSize = { width: 500, height: 300 };
  const result = await h.api.evaluatePackage(pkg, {});
  assert.deepEqual(h.canvases.at(-1), { width: 500, height: 300 });
  assert.equal(result.out1.el.style.width, "500px");
  assert.equal(result.out1.el.style.height, "300px");
  assert.equal(result.out1.el.style.overflow, "hidden");
  assert.equal(result.out1.el.childNodes.length, 1);
  pkg.params.outputSize.width = 0;
  await assert.rejects(h.api.evaluatePackage(pkg, {}), /Invalid Package output size/);
});

test("changing a custom Package resolution invalidates the layer cache", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Output")],
    [wire("1", "layer", "2", "in")]);
  h.state.selected = "1";
  h.state.selectedNodes.add("1");
  h.api.packSelection();
  const pkg = h.state.nodes.get("10");
  pkg.params.cacheMode = "browser";
  pkg.params.outputSize = { width: 500, height: 300 };
  await h.api.evaluatePackage(pkg, {});
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 1);
  pkg.params.outputSize.width = 600;
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 2);
});

test("automatic RAM cache reuses static color output and invalidates actual dependencies", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Curves", { value: 10 }), node("3", "Output")],
    [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in")]);
  h.state.selectedNodes = new Set(["1", "2"]);
  h.api.packSelection();
  const pkg = h.state.nodes.get("10");
  const first = await h.api.evaluatePackage(pkg, {});
  const hit = await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 2);
  assert.notEqual(first.out1.el, hit.out1.el);
  first.out1.el.style.changed = "yes";
  assert.equal(hit.out1.el.style.changed, undefined);
  pkg.params.graph.nodes[0].pos.x = 100;
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 2);
  pkg.params.graph.nodes[1].params.value = 20;
  const changed = await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 4);
  assert.equal(changed.out1.el.attributes[0].value, "curves:20");
  h.size.width = 1920;
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 6);
});

test("RAM cache rejects animation, masks and oversized results", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Curves"), node("3", "Output")],
    [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in")]);
  h.state.selectedNodes = new Set(["1", "2"]);
  h.api.packSelection();
  const pkg = h.state.nodes.get("10");
  h.setLayerBytes(33 * 1024 * 1024);
  await h.api.evaluatePackage(pkg, {});
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 4);
  h.setLayerBytes(1024);
  pkg.params.graph.nodes[1].type = "Motion";
  await h.api.evaluatePackage(pkg, {});
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 8);
  pkg.params.graph.nodes[1].type = "Curves";
  pkg.params.graph.wires.push(wire("1", "layer", "2", "mask"));
  await h.api.evaluatePackage(pkg, {});
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 12);
});

test("concurrent RAM requests share work and return independent layers", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Curves"), node("3", "Output")],
    [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in")]);
  h.state.selectedNodes = new Set(["1", "2"]);
  h.api.packSelection();
  const pkg = h.state.nodes.get("10");
  const originalRun = h.defs.Curves.run;
  let release, started;
  const blocked = new Promise(resolve => { release = resolve; });
  const running = new Promise(resolve => { started = resolve; });
  h.defs.Curves.run = async (...args) => { started(); await blocked; return originalRun(...args); };
  const first = h.api.evaluatePackage(pkg, {});
  const second = h.api.evaluatePackage(pkg, {});
  await running;
  await new Promise(resolve => setImmediate(resolve));
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(h.executions, 2);
  assert.notEqual(a.out1.el, b.out1.el);
});

test("stale in-flight results are not retained", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Curves", { value: 1 }), node("3", "Output")],
    [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in")]);
  h.state.selectedNodes = new Set(["1", "2"]);
  h.api.packSelection();
  const pkg = h.state.nodes.get("10");
  const originalRun = h.defs.Curves.run;
  let release, started;
  const blocked = new Promise(resolve => { release = resolve; });
  const running = new Promise(resolve => { started = resolve; });
  h.defs.Curves.run = async (...args) => { started(); await blocked; return originalRun(...args); };
  const first = h.api.evaluatePackage(pkg, {});
  const second = h.api.evaluatePackage(pkg, {});
  await running;
  pkg.params.graph.nodes[1].params.value = 2;
  release();
  await Promise.all([first, second]);
  h.defs.Curves.run = originalRun;
  const updated = await h.api.evaluatePackage(pkg, {});
  assert.equal(updated.out1.el.attributes[0].value, "curves:2");
  const count = h.executions;
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, count);
});

test("RAM cache evicts old entries to stay within its budget", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Curves"), node("3", "Output")],
    [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in")]);
  h.state.selectedNodes = new Set(["1", "2"]);
  h.api.packSelection();
  h.setLayerBytes(16 * 1024 * 1024);
  const pkg = h.state.nodes.get("10");
  const other = { ...pkg, id: "11" }, third = { ...pkg, id: "12" };
  await h.api.evaluatePackage(pkg, {});
  await h.api.evaluatePackage(other, {});
  await h.api.evaluatePackage(third, {});
  await h.api.evaluatePackage(other, {});
  assert.equal(h.executions, 6);
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 8);
});

test("RAM cache errors are reported and fall back to evaluation", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Curves"), node("3", "Output")],
    [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in")]);
  h.state.selectedNodes = new Set(["1", "2"]);
  h.api.packSelection();
  const pkg = h.state.nodes.get("10");
  h.window.oniwirePackageCache.hash = async () => { throw new Error("hash unavailable"); };
  const result = await h.api.evaluatePackage(pkg, {});
  assert.ok(result.out1.el);
  assert.equal(h.executions, 2);
  assert.match(h.messages.at(-1), /RAM cache unavailable: hash unavailable.*Recomputing/);
});

test("folder cache restores static color before live Motion and invalidates only its dependencies", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Curves", { value: 10 }),
    node("3", "Motion", { speed: 1 }), node("4", "Output")],
    [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in"), wire("3", "layer", "4", "in")]);
  h.state.selectedNodes = new Set(["1", "2", "3"]);
  h.api.packSelection();
  const pkg = h.state.nodes.get("10");
  const files = new Map();
  const store = { async get(key){ return files.get(key) || null; }, async put(key, blob){ files.set(key, blob); } };
  h.window.showDirectoryPicker = async () => ({ name: "cache", store });
  await h.api.chooseCacheFolder(pkg);
  pkg.params.cacheMode = "folder";
  const first = await h.api.evaluatePackage(pkg, {});
  assert.equal(first.out1.el.attributes[0].value, "curves:10");
  assert.equal(h.executions, 3);
  assert.equal(files.size, 1);
  assert.match(h.api.getCacheStatus(pkg), /Saved static color cache/);
  pkg.params.graph.nodes.find(n => n.id === "3").params.speed = 2;
  const hit = await h.api.evaluatePackage(pkg, {});
  assert.equal(hit.out1.el.attributes[0].value, "curves:10");
  assert.equal(h.executions, 4);
  assert.match(h.api.getCacheStatus(pkg), /Loaded static color cache/);
  pkg.params.graph.nodes.find(n => n.id === "2").params.value = 20;
  const changed = await h.api.evaluatePackage(pkg, {});
  assert.equal(changed.out1.el.attributes[0].value, "curves:20");
  assert.equal(h.executions, 7);
  assert.equal(files.size, 2);
  await h.api.chooseCacheFolder(pkg);
  await h.api.evaluatePackage(pkg, {});
  assert.equal(h.executions, 8);
});

test("folder cache reports corruption and recomputes without claiming to replace the file", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Curves"), node("3", "Motion"), node("4", "Output")],
    [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in"), wire("3", "layer", "4", "in")]);
  h.state.selectedNodes = new Set(["1", "2", "3"]);
  h.api.packSelection();
  const pkg = h.state.nodes.get("10");
  const files = new Map();
  const store = { async get(key){ return files.get(key) || null; }, async put(key, blob){ files.set(key, blob); } };
  h.window.showDirectoryPicker = async () => ({ name: "cache", store });
  await h.api.chooseCacheFolder(pkg);
  pkg.params.cacheMode = "folder";
  await h.api.evaluatePackage(pkg, {});
  const key = [...files.keys()][0];
  files.set(key, new Blob(["broken"]));
  const result = await h.api.evaluatePackage(pkg, {});
  assert.ok(result.out1.el);
  assert.equal(h.executions, 6);
  assert.equal(await files.get(key).text(), "broken");
  assert.match(h.api.getCacheStatus(pkg), /Could not load static color cache/);
});

test("concurrent Packages write identical static stages to their own folders", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Curves"), node("3", "Motion"), node("4", "Output")],
    [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in"), wire("3", "layer", "4", "in")]);
  h.state.selectedNodes = new Set(["1", "2", "3"]);
  h.api.packSelection();
  const first = h.state.nodes.get("10");
  const second = structuredClone(first);
  second.id = "11";
  h.state.nodes.set(second.id, second);
  first.params.cacheMode = second.params.cacheMode = "folder";
  const files1 = new Map(), files2 = new Map();
  let release, started;
  const wait = new Promise(resolve => { release = resolve; });
  const writing = new Promise(resolve => { started = resolve; });
  const store1 = { async get(key){ return files1.get(key) || null; },
    async put(key, blob){ started(); await wait; files1.set(key, blob); } };
  const store2 = { async get(key){ return files2.get(key) || null; },
    async put(key, blob){ files2.set(key, blob); } };
  h.window.showDirectoryPicker = async () => ({ name: "first", store: store1 });
  await h.api.chooseCacheFolder(first);
  h.window.showDirectoryPicker = async () => ({ name: "second", store: store2 });
  await h.api.chooseCacheFolder(second);
  const firstEvaluation = h.api.evaluatePackage(first, {});
  await writing;
  try{
    await h.api.evaluatePackage(second, {});
    assert.equal(files2.size, 1);
  }finally{
    release();
    await firstEvaluation;
  }
  assert.equal(files1.size, 1);
  assert.deepEqual([...files1.keys()], [...files2.keys()]);
});

function manualStore(files){
  return {
    async get(key){ return files.get(key) || null; },
    async put(key, blob){ if(!files.has(key)) files.set(key, blob); },
    async remove(key){ files.delete(key); },
    async clear(){ const count = files.size; files.clear(); return count; }
  };
}

test("manual cache controls save, load, update and clear color-stage entries", async () => {
  const h = harness([node("1", "Color", { color: "red" }), node("2", "Curves", { value: 10 }),
    node("3", "Motion", { speed: 1 }), node("4", "Output")],
    [wire("1", "layer", "2", "in"), wire("2", "layer", "3", "in"), wire("3", "layer", "4", "in")]);
  h.state.selectedNodes = new Set(["1", "2", "3"]);
  h.api.packSelection();
  const pkg = h.state.nodes.get("10");
  await assert.rejects(h.api.writeCache(pkg), /User folder/);
  pkg.params.cacheMode = "folder";
  await assert.rejects(h.api.writeCache(pkg), /Choose the Package cache folder/);
  const files = new Map();
  h.window.showDirectoryPicker = async () => ({ name: "cache", store: manualStore(files) });
  await h.api.chooseCacheFolder(pkg);
  await assert.rejects(h.api.loadCache(pkg), /No cache for the current Package/);
  assert.match(await h.api.writeCache(pkg), /Saved 1 of 1/);
  assert.equal(files.size, 1);
  assert.equal(h.executions, 3);
  assert.match(await h.api.loadCache(pkg), /Found 1 of 1/);
  const result = await h.api.evaluatePackage(pkg, {});
  assert.equal(result.out1.el.attributes[0].value, "curves:10");
  assert.equal(h.executions, 4);
  const [key] = files.keys();
  files.set(key, new Blob(["broken"]));
  assert.match(await h.api.updateCache(pkg), /Updated 1 of 1/);
  assert.notEqual(await files.get(key).text(), "broken");
  assert.match(await h.api.clearCache(pkg), /Removed 1 Oniwire cache file/);
  assert.equal(files.size, 0);
  pkg.params.graph.nodes.find(inner => inner.id === "2").type = "Motion";
  await assert.rejects(h.api.writeCache(pkg), /No cacheable static results/);
});

test("manual cache controls serve Ramp Packages from disk without recomputing", async () => {
  const stops = [{ pos: 0, color: "#000000" }, { pos: 100, color: "#ffffff" }];
  const h = harness([node("1", "Ramp", { stops })], []);
  h.state.selected = "1";
  h.state.selectedNodes.add("1");
  h.api.packSelection();
  const pkg = h.state.nodes.get("10");
  pkg.params.cacheMode = "folder";
  const files = new Map();
  h.window.showDirectoryPicker = async () => ({ name: "ramps", store: manualStore(files) });
  await h.api.chooseCacheFolder(pkg);
  assert.match(await h.api.writeCache(pkg), /Saved 1 of 1/);
  assert.equal(h.executions, 1);
  assert.match(await h.api.loadCache(pkg), /Found 1 of 1/);
  const output = await h.api.evaluatePackage(pkg, {});
  // The cached value is parsed in the integration realm; compare structure, not prototypes.
  assert.equal(JSON.stringify(output.out1), JSON.stringify({ stops }));
  assert.equal(h.executions, 1);
});

test("a custom Package used as a Composite mask retains its canvas coordinates", () => {
  function element(){
    return {
      style: {}, dataset: {}, children: [],
      appendChild(child){ this.children.push(child); },
      setAttribute(){},
      querySelectorAll(){ return []; },
      cloneNode(){
        const clone = element();
        clone.style = { ...this.style };
        clone.dataset = { ...this.dataset };
        return clone;
      }
    };
  }
  const window = {};
  vm.runInNewContext(fs.readFileSync(require.resolve("../scripts/nodes/composite.js"), "utf8"),
    { window, document: { createElement: element }, performance: { now: () => 0 } });
  let driver;
  const composite = window.createOniwireCompositeNodeDef({
    normalizeRampStops: x => x,
    hasMotionFlag: () => false,
    resolveGradientMetaFromEl: () => null,
    resolveMaskMetaFromEl: () => null,
    buildRampMaskUrl: () => null,
    buildGradientMaskUrl: () => null,
    buildShapeMaskUrl: () => null,
    cloneLayerForComposite: source => source.cloneNode(true),
    getCanvasSize: () => ({ width: 1280, height: 720 }),
    startLiveMaskUpdate: (_target, source) => { driver = source; }
  });
  const mask = element();
  mask.dataset = { maskMetaMode: "raster", packageCanvas: "true" };
  mask.style = { width: "500px", height: "300px", overflow: "hidden" };
  composite.run(node("3", "Composite", { inputPorts: ["a"] }), {
    a: { el: element() }, mask: { el: mask }
  });
  assert.equal(driver.style.width, "1280px");
  assert.equal(driver.style.height, "720px");
  assert.equal(driver.children[0].style.width, "500px");
  assert.equal(driver.children[0].style.height, "300px");
  assert.equal(driver.children[0].style.overflow, "hidden");
});
