const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

class FakeElement{
  constructor(){
    this.style = { setProperty(){} };
    this.dataset = {};
    this.children = [];
  }

  appendChild(child){
    this.children.push(child);
    return child;
  }

  cloneNode(){
    throw new Error("Motion must use the canvas-preserving clone helper.");
  }
}

test("Motion nodes use the canvas-preserving clone helper", () => {
  const context = vm.createContext({ window: {}, document: { createElement: () => new FakeElement() } });
  const source = fs.readFileSync(path.join(__dirname, "../scripts/nodes/motion.js"), "utf8");
  vm.runInContext(source, context);

  const sourceLayer = new FakeElement();
  const preservedClone = new FakeElement();
  const clones = [];
  const definition = context.window.createOniwireMotionNodeDef({
    cloneLayerForMotion(layer){
      clones.push(layer);
      return preservedClone;
    },
    ensureMotionStyles(){},
    measureLayerBounds(){ return null; },
    clamp(value, min, max){ return Math.min(max, Math.max(min, value)); },
    getOutputDuration(){ return 5; }
  });

  const result = definition.run(
    { id: "motion-test", params: { mode: "breath", amount: 0.08, speed: 1 } },
    { in: { el: sourceLayer } }
  );

  assert.deepEqual(clones, [sourceLayer]);
  assert.equal(result.el.children[0].children[0], preservedClone);
});
