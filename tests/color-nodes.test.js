const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const nodeFiles = ["color_correct.js", "grade.js", "hue.js", "curves.js"];

test("color node definitions forward their shared effect and mask inputs", async () => {
  const context = vm.createContext({ window: {} });
  for(const file of nodeFiles){
    const source = fs.readFileSync(path.join(__dirname, "../scripts/nodes", file), "utf8");
    vm.runInContext(source, context);
  }

  const calls = [];
  const renderColorNodeLayer = (source, effect, mask) => {
    calls.push({ source, effect, mask });
    return Promise.resolve({ el: {} });
  };
  const factories = {
    ColorCorrect: context.window.createOniwireColorCorrectNodeDef,
    Grade: context.window.createOniwireGradeNodeDef,
    Hue: context.window.createOniwireHueNodeDef,
    Curves: context.window.createOniwireCurvesNodeDef
  };
  const source = {};
  const mask = { dataUrl: "data:image/png;base64,mask" };

  for(const [type, factory] of Object.entries(factories)){
    const definition = factory({ renderColorNodeLayer });
    const output = await definition.run({ params: definition.defaults }, { in: { el: source }, mask });
    assert.ok(output.el);
    assert.ok(definition.inputs.includes("mask"));
  }

  assert.deepEqual(calls.map(call => call.effect.type), ["ColorCorrect", "Grade", "Hue", "Curves"]);
  assert.ok(calls.every(call => call.source === source && call.mask === mask));

  const hueDefinition = factories.Hue({ renderColorNodeLayer });
  assert.equal(hueDefinition.defaults.range, "Master");
  assert.equal(hueDefinition.defaults.saturationMaster, 100);
  assert.equal(hueDefinition.defaults.rangeBlendMode, "smooth");
  assert.equal(hueDefinition.inspector()[0].type, "select");
  assert.equal(hueDefinition.inspector()[0].options[0], "Master");
});

test("Hue range handles move, resize and feather with one undo snapshot per drag", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const start = html.indexOf("    inspectorBody.querySelectorAll('.hueRangeEditor')");
  const end = html.indexOf("    inspectorBody.querySelectorAll('.curvesEditor')", start);
  assert.ok(start >= 0 && end > start);
  const createElement = dataset => ({
    dataset, style: {}, handlers: {},
    addEventListener(type, fn){ this.handlers[type] = fn; },
    setAttribute() {}, setPointerCapture() {}, hasPointerCapture(){ return true; }, releasePointerCapture() {}
  });
  const bands = [-1, 0, 1].map(copy => createElement({ huePart: "move", copy: String(copy) }));
  const parts = ["move", "outerLeft", "innerLeft", "innerRight", "outerRight"];
  const buttons = parts.map(huePart => createElement({ huePart }));
  const track = { querySelectorAll: () => [...bands, ...buttons], getBoundingClientRect: () => ({ width: 360 }) };
  const label = { textContent: "" }, reset = createElement({});
  const editor = {
    querySelector(selector){
      return { ".hueRangeTrack": track, ".hueRangeValue": label, "[data-hue-reset]": reset }[selector];
    },
    querySelectorAll(selector){ return selector === ".hueRangeBand" ? bands : buttons; }
  };
  const inputs = {
    rangeRedWidth: [createElement({}), createElement({})],
    rangeRedFalloff: [createElement({}), createElement({})]
  };
  const inspectorBody = {
    querySelectorAll(selector){
      if(selector === ".hueRangeEditor") return [editor];
      const match = /^\[data-k="([^"]+)"\]$/.exec(selector);
      return inputs[match?.[1]] || [];
    }
  };
  const node = { type: "Hue", params: { range: "Red", rangeRedWidth: 60, rangeRedFalloff: 12, rangeGreenCenter: 140 } };
  const history = [], scheduled = [], listeners = {};
  const context = vm.createContext({
    node, inspectorBody,
    window: {
      oniwireColorEngine: require("../scripts/color-engine"),
      addEventListener: (type, fn) => { listeners[type] = fn; },
      removeEventListener: type => { delete listeners[type]; }
    },
    clamp: (value, min, max) => Math.min(max, Math.max(min, value)),
    pushHistory: () => history.push({ ...node.params }),
    scheduleColorPreviewInteraction: type => scheduled.push(type),
    requestColorPreviewRender() {},
    finishColorPreviewInteraction() {},
    evaluateAndRender() {}
  });
  vm.runInContext(`let colorPreviewPointerActive = false;\n${html.slice(start, end)}`, context);
  const pointer = (button, from, to) => {
    button.handlers.pointerdown({ button: 0, pointerId: 1, clientX: from, preventDefault() {} });
    listeners.pointermove({ pointerId: 1, clientX: to });
    listeners.pointerup({ pointerId: 1 });
  };
  buttons[0].handlers.pointerdown({ button: 0, pointerId: 1, clientX: 0, preventDefault() {} });
  listeners.pointermove({ pointerId: 1, clientX: 60 });
  assert.equal(node.params.rangeRedCenter, 60);
  listeners.pointermove({ pointerId: 1, clientX: 0 });
  assert.equal(node.params.rangeRedCenter, 0);
  listeners.pointermove({ pointerId: 1, clientX: 30 });
  listeners.pointerup({ pointerId: 1 });
  assert.equal(node.params.rangeRedCenter, 30);
  assert.equal(history.length, 1);
  assert.equal(history[0].rangeRedCenter, undefined);
  assert.equal(node.params.rangeGreenCenter, 140);
  pointer(buttons[4], 0, 10);
  assert.equal(node.params.rangeRedWidth, 80);
  assert.equal(inputs.rangeRedWidth[0].value, 80);
  pointer(buttons[2], 0, 5);
  assert.equal(node.params.rangeRedFalloff, 17);
  assert.equal(inputs.rangeRedFalloff[1].value, 17);
  reset.handlers.click();
  assert.equal(label.textContent, "Red · 0°");
  buttons[0].handlers.keydown({ key: "ArrowLeft", shiftKey: false, preventDefault() {} });
  assert.equal(node.params.rangeRedCenter, 359);
  buttons[0].handlers.pointerdown({ button: 0, pointerId: 1, clientX: 0, preventDefault() {} });
  listeners.pointermove({ pointerId: 2, clientX: 60 });
  assert.equal(node.params.rangeRedCenter, 359);
  listeners.blur({ type: "blur" });
  assert.equal(listeners.pointermove, undefined);
  assert.ok(scheduled.every(type => type === "Hue"));
});

test("color preview displays completed frames during a continuous drag and finishes at full quality", async () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const start = html.indexOf("  function getColorPreviewScale(){");
  const end = html.indexOf("  function resolveColorMaskSource(", start);
  assert.ok(start >= 0 && end > start);
  const frames = [];
  const timers = new Map();
  const finishes = [];
  const displayed = [];
  let nextTimer = 0;
  const context = vm.createContext({
    frames, finishes, displayed,
    requestAnimationFrame: callback => { frames.push(callback); return frames.length; },
    setTimeout: callback => { const id = ++nextTimer; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id),
    console
  });
  vm.runInContext(`
    let colorPreviewInteractionActive = false, colorPreviewInteractionTimer = null;
    let colorPreviewInteractionType = null, colorPreviewPointerActive = false;
    let colorPreviewRenderRaf = null, colorPreviewRenderRunning = false, colorPreviewRenderPending = false;
    let evaluationRevision = 0, value = 0;
    const COLOR_PREVIEW_IDLE_DELAY_MS = 150;
    const INTERACTIVE_COLOR_PREVIEW_SCALE = 0.5, FAST_COLOR_PREVIEW_SCALE = 0.25;
    const FAST_COLOR_PREVIEW_NODE_TYPES = new Set(["Grade", "Hue", "Curves"]);
    async function evaluateAndRender(){
      const revision = ++evaluationRevision;
      const frame = { value, scale: getColorPreviewScale() };
      await new Promise(resolve => finishes.push(resolve));
      if(revision === evaluationRevision) displayed.push(frame);
    }
    ${html.slice(start, end)}
    globalThis.begin = () => { colorPreviewPointerActive = true; };
    globalThis.drag = (next, type) => { value = next; scheduleColorPreviewInteraction(type); requestColorPreviewRender(); };
    globalThis.release = finishColorPreviewInteraction;
  `, context);

  context.begin();
  context.drag(1, "Grade");
  const firstRender = frames.shift()();
  context.drag(2, "Grade");
  finishes.shift()();
  await firstRender;
  assert.deepEqual({ ...displayed[0] }, { value: 1, scale: 0.25 });

  const secondRender = frames.shift()();
  finishes.shift()();
  await secondRender;
  assert.deepEqual({ ...displayed[1] }, { value: 2, scale: 0.25 });

  assert.equal(timers.size, 0);
  context.release();
  const finalRender = frames.shift()();
  finishes.shift()();
  await finalRender;
  assert.deepEqual({ ...displayed[2] }, { value: 2, scale: 1 });

  for(const [type, scale] of [["Curves", 0.25], ["Hue", 0.25], ["ColorCorrect", 0.5]]){
    context.drag(3, type);
    const interactive = frames.shift()();
    finishes.shift()();
    await interactive;
    assert.equal(displayed.at(-1).scale, scale);
    const [id, callback] = [...timers.entries()][0];
    timers.delete(id);
    callback();
    const final = frames.shift()();
    finishes.shift()();
    await final;
    assert.equal(displayed.at(-1).scale, 1);
  }

  context.begin();
  context.drag(4, "Hue");
  const inFlight = frames.shift()();
  context.drag(5, "Hue");
  const exportPreparation = context.prepareFullQualityColorPreview();
  finishes.shift()();
  await inFlight;
  finishes.shift()();
  await exportPreparation;
  assert.deepEqual({ ...displayed.at(-1) }, { value: 5, scale: 1 });
  assert.equal(frames.length, 0);
});

test("Image hides opacity while preserving saved opacity and generated-image controls", () => {
  const document = { createElement: () => ({ style: {}, dataset: {}, children: [], appendChild(el){ this.children.push(el); } }) };
  const context = vm.createContext({ window: {}, document });
  for(const file of ["image.js", "generate-image.js"]){
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../scripts/nodes", file), "utf8"), context);
  }
  const image = context.window.createOniwireImageNodeDef();
  const node = { id: "image", params: { ...image.defaults, src: "data:image/png;base64,test", opacity: 35 } };
  assert.equal(image.inspector(node).some(field => field.k === "opacity"), false);
  assert.equal(image.run(node).el.children[0].style.opacity, "0.35");
  const generated = context.window.createOniwireGenerateImageNodeDef();
  assert.equal(generated.inspector({ params: generated.defaults }).some(field => field.k === "opacity"), true);
});

test("low-resolution color rendering preserves scene dimensions for live sources and masks", async () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const start = html.indexOf("  async function renderColorNodeLayer(");
  const end = html.indexOf("  const nodeDefsApi", start);
  assert.ok(start >= 0 && end > start);
  const drivers = [], captures = [];
  const createElement = () => ({
    style: {}, dataset: {}, children: [],
    appendChild(child){ this.children.push(child); },
    getContext(){ return { drawImage() {} }; }
  });
  const context = vm.createContext({
    packageEvaluationCanvas: null, previewBase: { w: 1280, h: 720 },
    scale: 0.25, getColorPreviewScale: () => context.scale,
    document: { createElement },
    resolveColorMaskSource: mask => mask,
    colorLayerNeedsLiveUpdate: source => Boolean(source?.live),
    propagateMotionFlag() {},
    cloneColorDriver: (source, width, height) => {
      drivers.push({ source, width, height });
      const host = createElement();
      return { host, element: { __oniwireColorDriverHost: host } };
    },
    renderColorPipeline: async (_source, _effects, _masks, width, height, layoutWidth, layoutHeight) => {
      captures.push({ width, height, layoutWidth, layoutHeight });
      return {};
    },
    startLiveColorUpdate() {}
  });
  vm.runInContext(html.slice(start, end), context);
  const low = await context.renderColorNodeLayer({ live: true }, { type: "Grade" }, { live: true });
  assert.deepEqual(captures[0], { width: 320, height: 180, layoutWidth: 1280, layoutHeight: 720 });
  assert.ok(drivers.every(driver => driver.width === 1280 && driver.height === 720));
  assert.equal(drivers.length, 2);
  assert.equal(low.el.children.at(-1).dataset.oniwireColorPreviewScale, "0.25");
  context.scale = 1;
  const full = await context.renderColorNodeLayer({}, { type: "Grade" });
  assert.deepEqual(captures[1], { width: 1280, height: 720, layoutWidth: 1280, layoutHeight: 720 });
  assert.equal(full.el.children.at(-1).dataset.oniwireColorPreviewScale, "1");
});

test("Grade reset restores only the selected channel and keeps the chosen model", () => {
  const context = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../scripts/nodes/grade.js"), "utf8"), context);
  const grade = context.window.createOniwireGradeNodeDef({ renderColorNodeLayer() {} });
  const params = { ...grade.defaults, channel: "Red", lift: 0.3, rLift: 0.4, rGamma: 2, gGain: 1.7 };
  grade.resetChannel(params);
  assert.equal(params.rLift, 0);
  assert.equal(params.rGamma, 1);
  assert.equal(params.lift, 0.3);
  assert.equal(params.gGain, 1.7);
  assert.equal(params.gradeModel, "standard");
  params.channel = "Master";
  grade.resetChannel(params);
  assert.equal(params.lift, 0);
  assert.equal(params.gGain, 1.7);
});

test("Grade Lift supports fine shadow adjustments without changing existing values", () => {
  const context = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../scripts/nodes/grade.js"), "utf8"), context);
  const grade = context.window.createOniwireGradeNodeDef({ renderColorNodeLayer() {} });
  const engine = require("../scripts/color-engine");
  const params = { ...grade.defaults, rLift: 0.5 };
  const controls = grade.inspector({ params });
  const master = controls.find(field => field.k === "lift");
  const red = controls.find(field => field.k === "rLift");
  const firstStep = engine.applyGrade([0, 0, 0], { gradeModel: "standard", lift: master.step })[0];
  const darkerStep = engine.applyGrade([0.1, 0.1, 0.1], { gradeModel: "standard", lift: -master.step })[0];
  assert.ok(firstStep > 0 && firstStep < 0.025);
  assert.ok(darkerStep > 0.09 && darkerStep < 0.1);
  assert.ok(red.sliderMax >= params.rLift);
  assert.equal(grade.inspector({ params }).find(field => field.k === "rLift").max, 1);
  assert.equal(params.rLift, 0.5);
});

function colorCloneHarness(){
  class Element {
    constructor(){ this.children = []; this.style = {}; this.dataset = {}; }
    appendChild(child){ this.children.push(child); return child; }
    querySelectorAll(selector){
      const descendants = this.children.flatMap(child => [child, ...child.querySelectorAll("*")]);
      if(selector === "canvas") return descendants.filter(child => child instanceof Canvas);
      if(selector === "video") return [];
      return descendants;
    }
    cloneNode(){
      const clone = new this.constructor();
      clone.style = { ...this.style };
      clone.dataset = { ...this.dataset };
      for(const child of this.children) clone.appendChild(child.cloneNode(true));
      return clone;
    }
    setAttribute(){}
  }
  class Canvas extends Element {
    constructor(){ super(); this.width = 2; this.height = 1; this.pixel = 0; }
    getContext(){ return { drawImage: source => { this.pixel = source.pixel; } }; }
  }
  class Video extends Element {}
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const start = html.indexOf("  function cloneLayerForColorCapture(");
  const end = html.indexOf("  async function captureColorLayerCanvas(", start);
  assert.ok(start >= 0 && end > start);
  const liveCalls = [];
  const context = vm.createContext({
    window: {}, HTMLCanvasElement: Canvas, HTMLVideoElement: Video,
    document: { createElement: () => new Element() },
    startLiveColorUpdate: (...args) => liveCalls.push(args)
  });
  vm.runInContext(html.slice(start, end), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../scripts/nodes/composite.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../scripts/nodes/transform.js"), "utf8"), context);
  const composite = context.window.createOniwireCompositeNodeDef({
    cloneLayerForComposite: source => context.cloneLayerForColorCapture(source, true),
    normalizeRampStops: stops => stops,
    hasMotionFlag: () => false,
    resolveGradientMetaFromEl: () => null,
    resolveMaskMetaFromEl: () => null,
    buildRampMaskUrl: () => null,
    buildGradientMaskUrl: () => null,
    buildShapeMaskUrl: () => null
  });
  const transform = context.window.createOniwireTransformNodeDef({
    propagateMotionFlag() {},
    state: { selected: null },
    cloneLayerForTransform: source => context.cloneLayerForColorCapture(source, true)
  });
  return { Element, Canvas, composite, transform, liveCalls, context };
}

test("Composite preserves color canvas pixels and layer order", () => {
  const { Element, Canvas, composite } = colorCloneHarness();
  const graded = new Element();
  const canvas = graded.appendChild(new Canvas());
  canvas.pixel = 123;
  const background = new Element();
  const result = composite.run({ params: { inputPorts: ["top", "bottom"] } }, {
    top: { el: graded }, bottom: { el: background }
  });
  assert.equal(result.el.children[1].children[0].pixel, 123);
  assert.notEqual(result.el.children[1].children[0], canvas);
});

test("Transform preserves graded canvas pixels and reconnects live color updates", () => {
  const { Element, Canvas, transform, liveCalls } = colorCloneHarness();
  const graded = new Element();
  const driver = graded.appendChild(new Element());
  const mask = graded.appendChild(new Element());
  const canvas = graded.appendChild(new Canvas());
  canvas.pixel = 91;
  canvas.__oniwireLiveColor = {
    sourceEl: driver, masks: [mask], effects: [{ type: "Grade" }],
    width: 2, height: 1, layoutWidth: 2, layoutHeight: 1
  };
  const result = transform.run({ id: "transform", params: { x: 10, scale: 2 } }, { in: { el: graded } });
  const layer = result.el.children[0];
  assert.equal(layer.children[2].pixel, 91);
  assert.equal(layer.style.transform, "translate(10px, 0px) scale(2, 2) rotate(0deg)");
  assert.equal(liveCalls.length, 1);
  assert.equal(liveCalls[0][0], layer.children[2]);
  assert.equal(liveCalls[0][1], layer.children[0]);
  assert.equal(liveCalls[0][3][0], layer.children[1]);
});

test("Composite rebinds live color output to the cloned source and mask", () => {
  const { Element, Canvas, composite, liveCalls, context } = colorCloneHarness();
  const graded = new Element();
  const driver = graded.appendChild(new Element());
  const mask = graded.appendChild(new Element());
  const canvas = graded.appendChild(new Canvas());
  canvas.pixel = 77;
  canvas.__oniwireLiveColor = {
    sourceEl: driver, masks: [mask, null], effects: [{ type: "Grade" }],
    width: 2, height: 1, layoutWidth: 2, layoutHeight: 1
  };
  const result = composite.run({ params: { inputPorts: ["a"] } }, { a: { el: graded } });
  const layer = result.el.children[0];
  assert.equal(layer.children[2].pixel, 77);
  assert.equal(liveCalls.length, 1);
  assert.equal(liveCalls[0][0], layer.children[2]);
  assert.equal(liveCalls[0][1], layer.children[0]);
  assert.equal(liveCalls[0][3][0], layer.children[1]);
  assert.equal(liveCalls[0][3][1], null);

  const snapshot = context.cloneLayerForColorCapture(graded, false);
  assert.equal(snapshot.children[2].pixel, 77);
  assert.equal(liveCalls.length, 1);
});
