const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("new visual nodes are centered and sized relative to the active canvas", () => {
  for(const file of ["oniwire_v0_2_8.html", "index.html"]){
    const html = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    const source = html.match(/  function addNode\(type, pos\)\{[\s\S]*?\n  \}\r?\n\r?\n  function resetGraph/);
    assert.ok(source, `Missing addNode in ${file}`);
    for(const [w, h] of [[1280, 720], [720, 720], [405, 720], [3840, 2160], [8, 6]]){
      let nextId = 0;
      const existing = { id: "old", type: "Image", params: { x: 10, y: 20, width: 30, height: 40 } };
      const context = {
        packageInsideMode: false,
        previewBase: { w, h },
        state: { nodes: new Map([[existing.id, existing]]) },
        NODE_DEFS: Object.fromEntries(["Image", "GenerateImage", "GenerateVideo", "Shape", "Other"].map(type => [type, { defaults: { x: 1, y: 2, width: 3, height: 4 } }])),
        uid: () => String(++nextId),
        canAddNodeType: () => ({ ok: true }),
        getNodeDisplayName: type => type,
        selectNode(){},
        evaluateAndRender(){}
      };
      vm.runInNewContext(source[0].replace(/\n  function resetGraph$/, ""), context);
      for(const type of ["Image", "GenerateImage", "GenerateVideo", "Shape"]){
        const { params } = context.addNode(type);
        const maxW = type === "Shape" ? Math.min(w, h) : w;
        const maxH = type === "Shape" ? Math.min(w, h) : h;
        assert.equal(params.width, Math.min(maxW, Math.max(10, Math.round(maxW * 0.58))), `${file} ${type} width`);
        assert.equal(params.height, Math.min(maxH, Math.max(10, Math.round(maxH * 0.58))), `${file} ${type} height`);
        const centerX = type === "Shape" ? params.x : params.x + params.width / 2;
        const centerY = type === "Shape" ? params.y : params.y + params.height / 2;
        assert.ok(Math.abs(centerX - w / 2) <= 0.5, `${file} ${type} center x`);
        assert.ok(Math.abs(centerY - h / 2) <= 0.5, `${file} ${type} center y`);
      }
      assert.deepEqual(existing.params, { x: 10, y: 20, width: 30, height: 40 });
      assert.equal(context.addNode("Other").params.width, 3);
    }
  }
});

test("nodes added inside a Package spawn in the visible editor", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "oniwire_v0_2_8.html"), "utf8");
  const source = html.match(/  function addNode\(type, pos\)\{[\s\S]*?\n  \}\r?\n\r?\n  function resetGraph/);
  const context = {
    packageInsideMode: true,
    editorEl: { clientWidth: 600, clientHeight: 300 },
    editorToWorld: (x, y) => ({ x: x + 500, y: y + 200 }),
    state: { nodes: new Map() },
    NODE_DEFS: { Other: { defaults: {} } },
    uid: () => "1",
    canAddNodeType: () => ({ ok: true }),
    getNodeDisplayName: type => type,
    selectNode(){},
    evaluateAndRender(){}
  };
  vm.runInNewContext(source[0].replace(/\n  function resetGraph$/, ""), context);
  assert.equal(context.addNode("Other").pos.x, 830);
  assert.equal(context.state.nodes.get("1").pos.y, 380);
});

test("large default dimensions remain editable in visual node inspectors", () => {
  const window = { oniwireKlingVideoModels: require("../scripts/kling-video-models") };
  for(const file of ["image.js", "generate-image.js", "generate-video.js", "shape.js"]){
    const source = fs.readFileSync(path.join(__dirname, "..", "scripts", "nodes", file), "utf8");
    vm.runInNewContext(source, { window });
  }
  const node = { params: { width: 3000, height: 2500 } };
  const defs = [
    window.createOniwireImageNodeDef(),
    window.createOniwireGenerateImageNodeDef(),
    window.createOniwireGenerateVideoNodeDef(),
    window.createOniwireShapeNodeDef()
  ];
  for(const def of defs){
    const fields = def.inspector(node);
    const size = fields.find(field => field.type === "figma2d" && field.kx === "width");
    if(size){
      assert.ok(size.maxX >= node.params.width);
      assert.ok(size.maxY >= node.params.height);
    }else{
      assert.ok(fields.find(field => field.k === "width").max >= node.params.width);
      assert.ok(fields.find(field => field.k === "height").max >= node.params.height);
    }
  }
});

test("Tab search after Add node packs at the editor center when the mouse is outside", () => {
  const handlers = {};
  const window = {
    innerWidth: 1400, innerHeight: 900,
    addEventListener(type, fn){ (handlers[type] ||= []).push(fn); }
  };
  const row = () => ({
    classList: { toggle(){} }, style: {}, addEventListener(){}, scrollIntoView(){}
  });
  const document = { createElement: row };
  const search = { classList: { add(){}, remove(){} }, style: {}, setAttribute(){}, addEventListener(){} };
  const input = {
    value: "", focused: false, addEventListener(){},
    focus(){ this.focused = true; }, select(){}, blur(){ this.focused = false; }
  };
  const list = { innerHTML: "", rows: [], appendChild(el){ this.rows.push(el); }, querySelectorAll(){ return this.rows; } };
  const state = { mouse: { x: -200, y: -300 }, selectedNodes: new Set(["1"]), selected: "1" };
  let packed;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "scripts", "node-search.js"), "utf8"), { window, document });
  const api = window.createOniwireNodeSearchApi({
    NODE_DEFS: { Package: {} }, NODE_CATEGORIES: {}, nodeSearchEl: search, nodeSearchInput: input,
    nodeSearchList: list, clamp: (n, min, max) => Math.max(min, Math.min(max, n)),
    editorToWorld: (x, y) => ({ x, y }), packSelection: pos => { packed = pos; },
    isTypingTarget: () => false, editorEl: { getBoundingClientRect: () => ({ left: 200, top: 400, width: 600, height: 300 }) },
    state
  });
  api.bind();
  api.open(300, 150, { packSelected: false });
  api.close();
  assert.equal(input.focused, false);
  const event = { code: "Tab", target: {}, preventDefault(){} };
  handlers.keydown.forEach(fn => fn(event));
  assert.equal(input.focused, true);
  handlers.keydown.forEach(fn => fn({ key: "Enter", preventDefault(){} }));
  assert.equal(packed.x, 300);
  assert.equal(packed.y, 150);
});
