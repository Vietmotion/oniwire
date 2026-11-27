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
