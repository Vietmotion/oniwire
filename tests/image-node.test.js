const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

function harness(){
  let imgCreated = 0;
  class Element {
    constructor(tag){ this.tagName = tag; this.style = {}; this.dataset = {}; this.children = []; }
    appendChild(child){ this.children.push(child); return child; }
    cloneNode(){
      const clone = new Element(this.tagName);
      clone.src = this.src;
      clone.crossOrigin = this.crossOrigin;
      clone.cloned = true;
      return clone;
    }
  }
  const document = { createElement(tag){ if(tag === "img") imgCreated++; return new Element(tag); } };
  const context = vm.createContext({ window: {}, document });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../scripts/nodes/image.js"), "utf8"), context);
  return { def: context.window.createOniwireImageNodeDef(), imgCreated: () => imgCreated };
}

test("Image node reuses the loaded element instead of re-assigning large sources", () => {
  const { def, imgCreated } = harness();
  const node = { id: "5", name: "Tiger", params: { src: "data:image/jpeg;base64,AAAA", width: 100, height: 50 } };
  const first = def.run(node, {});
  const second = def.run(node, {});
  assert.equal(imgCreated(), 1);
  assert.notEqual(first.el.children[0], second.el.children[0]);
  assert.equal(second.el.children[0].src, node.params.src);
  assert.equal(second.el.children[0].cloned, true);

  node.params.src = "data:image/jpeg;base64,BBBB";
  const third = def.run(node, {});
  assert.equal(imgCreated(), 2);
  assert.equal(third.el.children[0].src, node.params.src);
});

test("Image node caches per node so different nodes keep their own sources", () => {
  const { def, imgCreated } = harness();
  const tiger = { id: "5", params: { src: "data:image/jpeg;base64,AAAA" } };
  const forest = { id: "10", params: { src: "data:image/jpeg;base64,CCCC" } };
  def.run(tiger, {});
  def.run(forest, {});
  assert.equal(imgCreated(), 2);
  assert.equal(def.run(tiger, {}).el.children[0].src, tiger.params.src);
  assert.equal(def.run(forest, {}).el.children[0].src, forest.params.src);
  assert.equal(imgCreated(), 2);
});
