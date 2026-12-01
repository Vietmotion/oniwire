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
      createBrowserStore: () => browserStore
    }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve("../scripts/package-ui.js"), "utf8"),
    { window, document, console: { error(){}, warn(){} }, Blob, Set, Map });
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
    Gradient: { inputs: ["ramp"], outputs: ["layer"], run: (_node, inputs) => inputs.ramp },
    Output: { inputs: ["in"], outputs: [] }
  };
  const messages = [];
  const api = window.createOniwirePackageIntegration({
    state, defs,
    getInputs: (_node, def) => def.inputs,
    getOutputs: (_node, def) => def.outputs,
    serializeGraph: () => ({ nodes: [...state.nodes.values()], wires: state.wires, groups: [...state.groups.values()] }),
    pushHistory: () => history++,
    render(){}, renderInspector(){}, evaluateAndRender(){}, markNodeOutput: (_node, result) => result,
    toast: message => messages.push(message), canvasSize: () => ({ width: 1280, height: 720 }),
    runWithCanvas: (size, run) => { canvases.push(size); return run(); }
  });
  return { state, buttons, api, entries, messages, canvases, get history(){ return history; }, get executions(){ return executions; } };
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
