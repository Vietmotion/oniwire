const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const createCache = require("../scripts/color-preview-cache");
const { staticImage } = require("../scripts/package-layer-cache");

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lS8AAAAASUVORK5CYII=";
const image = () => ({ id: "image", params: { src: png, x: 0 } });
const grade = () => ({ id: "grade", params: { gain: 1 } });

test("static Grade previews reuse work and invalidate on source, effect, size and scale changes", async () => {
  const cache = createCache(staticImage);
  const source = image(), effect = grade();
  let calls = 0;
  const compute = node => ({ el: { gain: node.params.gain }, call: ++calls });
  const run = (w = 100, h = 100, scale = 1) => cache.run(effect, source, w, h, scale, compute);
  assert.equal((await run()).value.call, 1);
  assert.equal((await run()).value.call, 1);
  effect.params.gain = 2;
  assert.equal((await run()).value.call, 2);
  source.params.x = 5;
  assert.equal((await run()).value.call, 3);
  source.id = "other-image";
  assert.equal((await run()).value.call, 4);
  assert.equal((await run(200)).value.call, 5);
  assert.equal((await run(200, 100, 0.5)).value.call, 6);
  assert.equal((await run(200, 100, 0.25)).value.call, 7);
  assert.equal((await run(200, 100, 1)).value.call, 8);
});

test("concurrent renders share work and retain the original parameter snapshot", async () => {
  const cache = createCache(staticImage);
  const source = image(), effect = grade();
  const pending = [];
  let calls = 0;
  const compute = node => new Promise(resolve => {
    calls++;
    pending.push(() => resolve({ el: { gain: node.params.gain } }));
  });
  const first = cache.run(effect, source, 100, 100, 1, compute);
  const same = cache.run(effect, source, 100, 100, 1, compute);
  effect.params.gain = 2;
  const changed = cache.run(effect, source, 100, 100, 1, compute);
  await Promise.resolve();
  assert.equal(calls, 2);
  pending[1]();
  assert.equal((await changed).value.el.gain, 2);
  pending[0]();
  assert.equal((await first).value.el.gain, 1);
  assert.equal((await same).value.el.gain, 1);
  assert.equal((await cache.run(effect, source, 100, 100, 1, compute)).value.el.gain, 2);
});

test("chained color cache invalidates when upstream effects or their order change", async () => {
  const cache = createCache(staticImage);
  const source = image(), effect = { id: "hue", type: "Hue", params: {} };
  const curve = { id: "curve", type: "Curves", params: { rgbMidtones: 0 } };
  const gradeNode = { id: "grade", type: "Grade", params: { gain: 1 } };
  let calls = 0;
  const run = dependencies => cache.run(effect, source, 100, 100, 1,
    () => ({ el: {}, call: ++calls }), () => true, dependencies);
  assert.equal((await run([curve, gradeNode])).value.call, 1);
  assert.equal((await run([curve, gradeNode])).value.call, 1);
  curve.params.rgbMidtones = 20;
  assert.equal((await run([curve, gradeNode])).value.call, 2);
  assert.equal((await run([gradeNode, curve])).value.call, 3);
  curve.params.points = [1, 2];
  assert.equal((await run([curve, gradeNode])).cached, false);
  assert.equal((await run([curve, gradeNode])).cached, false);
  assert.equal(calls, 5);
});

test("reusing a node id for a different color effect cannot reuse the old cache entry", async () => {
  const cache = createCache(staticImage);
  const source = image();
  let calls = 0;
  const compute = node => ({ el: { type: node.type }, call: ++calls });
  const gradeNode = { id: "color", type: "Grade", params: {} };
  const hueNode = { id: "color", type: "Hue", params: {} };
  assert.equal((await cache.run(gradeNode, source, 100, 100, 1, compute)).value.el.type, "Grade");
  assert.equal((await cache.run(hueNode, source, 100, 100, 1, compute)).value.el.type, "Hue");
  assert.equal(calls, 2);
});

test("dynamic or uncertain images, complex parameters and oversized results are not cached", async () => {
  const cache = createCache(staticImage);
  const source = image(), effect = grade();
  let calls = 0;
  const compute = () => ({ el: {}, call: ++calls });
  const run = (w = 100, h = 100) => cache.run(effect, source, w, h, 1, compute);
  const animatedPng = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), Buffer.from([0,0,0,8]), Buffer.from("acTL"), Buffer.alloc(12)]).toString("base64");
  for(const src of ["https://example.invalid/a.png", "data:image/gif;base64,R0lGODlh", `data:image/png;base64,${animatedPng}`]){
    source.params.src = src;
    assert.equal((await run()).cached, false);
    assert.equal((await run()).cached, false);
  }
  source.params.src = png;
  effect.params.curves = [1, 2];
  assert.equal((await run()).cached, false);
  delete effect.params.curves;
  assert.equal((await run(5000, 5000)).cached, false);
  assert.equal(calls, 8);
});

test("failed and empty renders are not retained", async () => {
  const cache = createCache(staticImage);
  const source = image(), effect = grade();
  let calls = 0;
  const run = fn => cache.run(effect, source, 100, 100, 1, fn);
  await assert.rejects(run(() => { calls++; throw new Error("capture failed"); }), /capture failed/);
  assert.equal((await run(() => { calls++; return null; })).value, null);
  await run(() => { calls++; return { el: {} }; });
  assert.equal(calls, 3);
});

test("unfinished image renders are not retained after their source becomes ready", async () => {
  const cache = createCache(staticImage);
  const source = image(), effect = { ...grade(), type: "Hue" };
  let calls = 0, ready = false;
  const compute = () => ({ el: { call: ++calls } });
  const run = () => cache.run(effect, source, 100, 100, 1, compute, () => ready);
  assert.equal((await run()).value.el.call, 1);
  ready = true;
  assert.equal((await run()).value.el.call, 2);
  ready = false;
  assert.equal((await run()).value.el.call, 2);
});

test("cache evicts older entries and an outdated failure cannot discard a newer render", async () => {
  const cache = createCache(staticImage);
  const source = image(), effect = grade();
  let calls = 0;
  const compute = () => ({ el: {}, call: ++calls });
  for(let i = 0; i < 5; i++){
    await cache.run({ ...effect, id: String(i) }, source, 100, 100, 1, compute);
  }
  assert.equal((await cache.run({ ...effect, id: "0" }, source, 100, 100, 1, compute)).value.call, 6);

  let rejectOld;
  const old = cache.run(effect, source, 100, 100, 1, () => new Promise((_resolve, reject) => { rejectOld = reject; }));
  await Promise.resolve();
  effect.params.gain = 2;
  const current = await cache.run(effect, source, 100, 100, 1, compute);
  rejectOld(new Error("old render failed"));
  await assert.rejects(old, /old render failed/);
  assert.equal((await cache.run(effect, source, 100, 100, 1, compute)).value.call, current.value.call);
});

test("graph evaluation avoids reuse for masks, bypassed sources and unsupported downstream nodes", async () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const start = html.indexOf("async function evaluate(previewImageId = null){");
  const end = html.indexOf("  let evaluationRevision", start);
  assert.ok(start >= 0 && end > start);
  const nodes = [
    { ...image(), type: "Image" },
    { ...grade(), type: "Grade" },
    { id: "comp", type: "Composite", params: {} },
    { id: "mask", type: "Mask", params: {} }
  ];
  const wire = (from, to, port) => ({ from: { nodeId: from, port: "layer" }, to: { nodeId: to, port } });
  const state = { nodes: new Map(nodes.map(node => [node.id, node])), wires: [wire("image", "grade", "in"), wire("grade", "comp", "a")] };
  let calls = 0;
  const defs = {
    Image: { inputs: [], outputs: ["layer"], run: () => ({ el: {
      cloneNode: () => ({ source: true }),
      querySelector: () => ({ complete: true, naturalWidth: 100 })
    } }) },
    Grade: { inputs: ["in", "mask"], outputs: ["layer"], run: node => { calls++; return { el: { gain: node.params.gain } }; } },
    Hue: { inputs: ["in", "mask"], outputs: ["layer"], run: node => { calls++; return { el: { hue: node.params.hueRed } }; } },
    Composite: { inputs: ["a"], outputs: ["layer"], run: (_node, inputs) => inputs.a },
    Transform: { inputs: ["in"], outputs: ["layer"], run: (_node, inputs) => inputs.in },
    Mask: { inputs: [], outputs: ["layer"], run: () => ({ el: {} }) }
  };
  let groupBypassed = false;
  const context = vm.createContext({
    state, NODE_DEFS: defs, staticColorPreviewCache: createCache(staticImage),
    COLOR_PREVIEW_NODE_TYPES: new Set(["ColorCorrect", "Grade", "Hue", "Curves"]),
    packageEvaluationCanvas: null, previewBase: { w: 100, h: 100 },
    getColorPreviewScale: () => 1,
    topoSortNodeIds: () => ({ order: ["image", "mask", "grade", "comp"], hasCycle: false }),
    findWireToInput: (id, port) => state.wires.find(w => w.to.nodeId === id && w.to.port === port),
    getNodeInputPorts: (_node, def) => def.inputs,
    getNodeOutputPorts: (_node, def) => def.outputs,
    isNodeBypassedByGroup: id => id === "image" && groupBypassed,
    markNodeOutput() {}, cloneLayerForColorCapture: el => ({ ...el }), console
  });
  vm.runInContext(html.slice(start, end), context);
  await context.evaluate();
  await context.evaluate();
  assert.equal(calls, 1);
  const preview = await context.evaluate("image");
  assert.equal(calls, 1);
  assert.equal(preview.get("grade").layer.el.source, true);
  await context.evaluate("other-image");
  assert.equal(calls, 1);
  nodes[2].type = "Transform";
  state.wires[1].to.port = "in";
  await context.evaluate();
  await context.evaluate();
  assert.equal(calls, 1);
  nodes[2].type = "Composite";
  state.wires[1].to.port = "a";
  state.wires.push(wire("mask", "grade", "mask"));
  await context.evaluate("image");
  assert.equal(calls, 1);
  await context.evaluate();
  await context.evaluate();
  assert.equal(calls, 3);
  state.wires.pop();
  nodes[0].bypassed = true;
  await context.evaluate();
  await context.evaluate();
  assert.equal(calls, 5);
  nodes[0].bypassed = false;
  groupBypassed = true;
  await context.evaluate();
  await context.evaluate();
  assert.equal(calls, 7);
  groupBypassed = false;
  nodes[2].type = "Mask";
  await context.evaluate();
  await context.evaluate();
  assert.equal(calls, 9);

  nodes[1].type = "Hue";
  nodes[1].params = { hueRed: 35, rangeRedCenter: 0 };
  nodes[2].type = "Transform";
  state.wires[1].to.port = "in";
  await context.evaluate();
  await context.evaluate();
  assert.equal(calls, 10);
  const imagePreview = await context.evaluate("image");
  assert.equal(imagePreview.get("grade").layer.el.source, true);
  assert.equal(calls, 10);
  nodes[1].params.rangeRedCenter = 20;
  const changedHue = await context.evaluate();
  assert.equal(changedHue.get("grade").layer.el.hue, 35);
  assert.equal(calls, 11);
  nodes[0].params.x = 50;
  await context.evaluate();
  assert.equal(calls, 12);
  state.wires.push(wire("mask", "grade", "mask"));
  await context.evaluate();
  await context.evaluate();
  assert.equal(calls, 14);
  state.wires.pop();
  nodes[0].params.src = "data:image/gif;base64,R0lGODlh";
  await context.evaluate();
  await context.evaluate();
  assert.equal(calls, 16);
  nodes[0].params.src = png;
  nodes[2].type = "Composite";
  state.wires[1].to.port = "mask";
  await context.evaluate();
  await context.evaluate();
  assert.equal(calls, 18);
});

test("Image to Curves to Hue caches each static stage and invalidates downstream changes", async () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const start = html.indexOf("async function evaluate(previewImageId = null){");
  const end = html.indexOf("  let evaluationRevision", start);
  const source = { ...image(), type: "Image" };
  const curve = { id: "curve", type: "Curves", params: { rgbMidtones: 0 } };
  const hue = { id: "hue", type: "Hue", params: { hueRed: 0 } };
  const transform = { id: "transform", type: "Transform", params: {} };
  const wire = (from, to) => ({ from: { nodeId: from, port: "layer" }, to: { nodeId: to, port: "in" } });
  const state = { nodes: new Map([source, curve, hue, transform].map(node => [node.id, node])),
    wires: [wire("image", "curve"), wire("curve", "hue"), wire("hue", "transform")] };
  const calls = { Curves: 0, Hue: 0 };
  const color = type => ({ inputs: ["in", "mask"], outputs: ["layer"], run: node => {
    calls[type]++;
    return { el: { type, value: { ...node.params } } };
  } });
  const context = vm.createContext({
    state, NODE_DEFS: {
      Image: { inputs: [], outputs: ["layer"], run: () => ({ el: { querySelector: () => ({ complete: true, naturalWidth: 100 }) } }) },
      Curves: color("Curves"), Hue: color("Hue"),
      Transform: { inputs: ["in"], outputs: ["layer"], run: (_node, inputs) => inputs.in }
    },
    staticColorPreviewCache: createCache(staticImage), packageEvaluationCanvas: null,
    COLOR_PREVIEW_NODE_TYPES: new Set(["ColorCorrect", "Grade", "Hue", "Curves"]),
    previewBase: { w: 100, h: 100 }, getColorPreviewScale: () => 1,
    topoSortNodeIds: () => ({ order: ["image", "curve", "hue", "transform"], hasCycle: false }),
    findWireToInput: (id, port) => state.wires.find(w => w.to.nodeId === id && w.to.port === port),
    getNodeInputPorts: (_node, def) => def.inputs, getNodeOutputPorts: (_node, def) => def.outputs,
    isNodeBypassedByGroup: () => false, markNodeOutput() {},
    cloneLayerForColorCapture: el => ({ ...el }), console
  });
  vm.runInContext(html.slice(start, end), context);
  await context.evaluate();
  await context.evaluate();
  assert.deepEqual(calls, { Curves: 1, Hue: 1 });
  hue.params.hueRed = 20;
  await context.evaluate();
  assert.deepEqual(calls, { Curves: 1, Hue: 2 });
  curve.params.rgbMidtones = 10;
  await context.evaluate();
  assert.deepEqual(calls, { Curves: 2, Hue: 3 });
  source.params.x = 5;
  await context.evaluate();
  assert.deepEqual(calls, { Curves: 3, Hue: 4 });
});

test("moving an Image pauses its color chain and reuses unaffected branches", async () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const start = html.indexOf("async function evaluate(previewImageId = null){");
  const end = html.indexOf("  let evaluationRevision", start);
  const nodes = [
    { id: "image", type: "Image", params: { src: "https://example.invalid/a.png" } },
    { id: "other", type: "Image", params: { src: "https://example.invalid/b.png" } },
    { id: "curve", type: "Curves", params: {} },
    { id: "hue", type: "Hue", params: {} },
    { id: "grade", type: "Grade", params: {} },
    { id: "otherHue", type: "Hue", params: {} },
    { id: "transform", type: "Transform", params: {} }
  ];
  const wire = (from, to, port = "in") => ({ from: { nodeId: from, port: "layer" }, to: { nodeId: to, port } });
  const state = { nodes: new Map(nodes.map(node => [node.id, node])),
    wires: [wire("image", "curve"), wire("curve", "hue"), wire("other", "hue", "mask"),
      wire("hue", "grade"), wire("other", "otherHue"), wire("grade", "transform")] };
  const calls = { curve: 0, hue: 0, grade: 0, otherHue: 0 };
  const element = source => ({ source, cloneNode: () => element(source), querySelector: () => null });
  const effect = { inputs: ["in", "mask"], outputs: ["layer"], run: (node, inputs) => {
    calls[node.id]++;
    return { el: element(`${inputs.in.el.source}:${node.id}`) };
  } };
  const context = vm.createContext({
    state, NODE_DEFS: {
      Image: { inputs: [], outputs: ["layer"], run: node => ({ el: element(node.id) }) },
      Curves: effect, Hue: effect, Grade: effect,
      Transform: { inputs: ["in"], outputs: ["layer"], run: (_node, inputs) => inputs.in }
    },
    COLOR_PREVIEW_NODE_TYPES: new Set(["ColorCorrect", "Grade", "Hue", "Curves"]),
    staticColorPreviewCache: createCache(staticImage), packageEvaluationCanvas: null,
    previewBase: { w: 100, h: 100 }, getColorPreviewScale: () => 1,
    topoSortNodeIds: () => ({ order: nodes.map(node => node.id), hasCycle: false }),
    findWireToInput: (id, port) => state.wires.find(w => w.to.nodeId === id && w.to.port === port),
    getNodeInputPorts: (_node, def) => def.inputs, getNodeOutputPorts: (_node, def) => def.outputs,
    isNodeBypassedByGroup: () => false, markNodeOutput() {}, cloneLayerForColorCapture: el => el.cloneNode(true), console
  });
  vm.runInContext(html.slice(start, end), context);
  for(let i = 0; i < 5; i++){
    const preview = await context.evaluate("image");
    assert.equal(preview.get("transform").layer.el.source, "image");
  }
  assert.deepEqual(calls, { curve: 0, hue: 0, grade: 0, otherHue: 5 });
  const final = await context.evaluate();
  assert.equal(final.get("transform").layer.el.source, "image:curve:hue:grade");
  assert.deepEqual(calls, { curve: 1, hue: 1, grade: 1, otherHue: 6 });
  nodes[2].bypassed = true;
  const bypassed = await context.evaluate("image");
  assert.equal(bypassed.get("transform").layer.el.source, "image");
  // After a full evaluation, interactive previews reuse branches that are not
  // downstream of the edited node instead of re-running them.
  assert.equal(bypassed.get("otherHue"), final.get("otherHue"));
  assert.deepEqual(calls, { curve: 1, hue: 1, grade: 1, otherHue: 6 });
});

test("image interaction detects connected, enabled color effects", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const start = html.indexOf("  function hasActiveImageColorEffect(node){");
  const end = html.indexOf("  function queueImageGeometryPreview()", start);
  assert.ok(start >= 0 && end > start);
  const source = { id: "image", type: "Image" };
  const effect = { id: "effect", type: "Hue" };
  const wire = { from: { nodeId: "image", port: "layer" }, to: { nodeId: "effect", port: "in" } };
  let bypassedGroup = false;
  const context = vm.createContext({
    state: { nodes: new Map([[effect.id, effect]]), wires: [wire] },
    isNodeBypassedByGroup: () => bypassedGroup,
    COLOR_PREVIEW_NODE_TYPES: new Set(["ColorCorrect", "Grade", "Hue", "Curves"])
  });
  vm.runInContext(html.slice(start, end), context);
  assert.equal(context.hasActiveImageColorEffect(source), true);
  effect.type = "Grade";
  assert.equal(context.hasActiveImageColorEffect(source), true);
  effect.type = "Curves";
  assert.equal(context.hasActiveImageColorEffect(source), true);
  effect.type = "ColorCorrect";
  assert.equal(context.hasActiveImageColorEffect(source), true);
  effect.type = "Hue";
  wire.to.port = "mask";
  assert.equal(context.hasActiveImageColorEffect(source), false);
  wire.to.port = "in";
  effect.bypassed = true;
  assert.equal(context.hasActiveImageColorEffect(source), false);
  const downstream = { id: "next", type: "Curves" };
  context.state.nodes.set(downstream.id, downstream);
  context.state.wires.push({ from: { nodeId: "effect", port: "layer" }, to: { nodeId: "next", port: "in" } });
  assert.equal(context.hasActiveImageColorEffect(source), true);
  downstream.bypassed = true;
  assert.equal(context.hasActiveImageColorEffect(source), false);
  context.state.wires.pop();
  effect.bypassed = false;
  bypassedGroup = true;
  assert.equal(context.hasActiveImageColorEffect(source), false);
});

test("image interaction coalesces frames and a final render supersedes stale previews", async () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const start = html.indexOf("  let imageGeometryPreviewPending = null;");
  const end = html.indexOf("async function evaluate(previewImageId", start);
  assert.ok(start >= 0 && end > start);
  const frames = new Map(), timers = new Map(), pending = [], displayed = [];
  const status = { hidden: true };
  let nextId = 0, revision = 0;
  const context = vm.createContext({
    requestAnimationFrame: fn => { const id = ++nextId; frames.set(id, fn); return id; },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: fn => { const id = ++nextId; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
    COLOR_PREVIEW_IDLE_DELAY_MS: 150,
    imageGradePreviewStatus: status, imageGeometryPreviewActive: false,
    evaluateAndRender: async id => {
      const current = ++revision;
      await new Promise(resolve => pending.push(resolve));
      if(current === revision) displayed.push(id || "final");
    },
    console, toast() {}
  });
  vm.runInContext(html.slice(start, end), context);
  const runFrame = () => {
    const [id, fn] = frames.entries().next().value;
    frames.delete(id);
    return fn();
  };
  context.requestImageGeometryPreview("image");
  assert.equal(status.hidden, false);
  assert.equal(context.imageGeometryPreviewActive, true);
  const oldPreview = runFrame();
  context.requestImageGeometryPreview("image");
  const firstFinal = context.finishImageGeometryPreview();
  assert.equal(context.imageGeometryPreviewActive, false);
  context.requestImageGeometryPreview("image");
  const secondFinal = context.finishImageGeometryPreview();
  assert.equal(pending.length, 3);
  pending[2]();
  await secondFinal;
  assert.equal(status.hidden, true);
  pending[1]();
  await firstFinal;
  pending[0]();
  await oldPreview;
  assert.deepEqual(displayed, ["final"]);
  assert.equal(frames.size, 0);

  context.requestImageGeometryPreview("image", true);
  assert.equal(timers.size, 1);
  const idlePreview = runFrame();
  const timer = timers.values().next().value;
  timers.clear();
  timer();
  pending[4]();
  await Promise.resolve();
  pending[3]();
  await idlePreview;
  assert.equal(displayed.at(-1), "final");
});

test("image corner scaling pauses color effects, finalizes on release or cancellation, and records undo first", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const start = html.indexOf("  function updatePreviewSelectionBox(){");
  const end = html.indexOf("  // Editor utilities", start);
  assert.ok(start >= 0 && end > start);
  for(const endEvent of ["pointerup", "pointercancel"]){
    const node = { id: "image", type: "Image", params: { x: 20, y: 20, width: 20, height: 20 } };
    const children = [], events = new Map(), history = [], previews = [];
    let captured = null, finalized = 0, renders = 0;
    const viewport = {
      setPointerCapture: id => { captured = id; },
      hasPointerCapture: id => captured === id,
      releasePointerCapture: () => { captured = null; }
    };
    const context = vm.createContext({
      state: { selected: node.id, nodes: new Map([[node.id, node]]) },
      renderRoot: { querySelectorAll: () => [], querySelector: () => null, appendChild: el => children.push(el) },
      previewInner: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
      previewViewport: viewport, previewScale: 1,
      inspectorBody: { querySelectorAll: () => [] },
      document: { createElement: () => ({ style: {}, addEventListener(type, fn){ this[type] = fn; } }) },
      window: { addEventListener: (type, fn) => events.set(type, fn), removeEventListener: type => events.delete(type) },
      updatePreviewNodeOverflow() {}, drawPenCanvasOverlay() {},
      clamp: (v, min, max) => Math.min(max, Math.max(min, v)),
      pushHistory: () => history.push({ ...node.params }),
      hasActiveImageColorEffect: () => true,
      requestImageGeometryPreview: id => previews.push(id),
      finishImageGeometryPreview: () => { finalized++; },
      evaluateAndRender: () => { renders++; }
    });
    vm.runInContext(html.slice(start, end), context);
    context.updatePreviewSelectionBox();
    const dot = children.filter(child => child.className === "previewSelectionDot").at(-1);
    dot.pointerdown({ pointerId: 7, clientX: 40, clientY: 40, preventDefault() {}, stopPropagation() {} });
    events.get("pointermove")({ pointerId: 7, clientX: 50, clientY: 50 });
    assert.equal(node.params.width, 40);
    assert.equal(history[0].width, 20);
    assert.deepEqual(previews, ["image"]);
    assert.equal(renders, 0);
    events.get(endEvent)({ pointerId: 7 });
    assert.equal(finalized, 1);
    assert.equal(captured, null);
    assert.equal(events.size, 0);
  }
});
