const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "..", "oniwire_v0_2_8.html"), "utf8");
function section(pattern){
  const match = html.match(pattern);
  assert.ok(match, "Missing node clipboard code");
  return match[0];
}
const source = [
  section(/  const nodeClipboard = [\s\S]*?const NODE_CLIPBOARD_MARKER = "__ONIWIRE_NODE_CLIPBOARD__";/),
  section(/function copySelectedNodes\(\)\{[\s\S]*?\n\}\r?\n\r?\n(?=function duplicateNodesByIds)/),
  section(/window\.addEventListener\("copy", \(e\) => \{[\s\S]*?\n\}\);/),
  section(/function pasteCopiedNodes\(\)\{[\s\S]*?\n\}\r?\n\r?\n(?=function deleteSelectedNode)/),
  section(/  window\.addEventListener\("paste", async \(e\) => \{[\s\S]*?\n  \}\);/)
].join("\n");

let token = 0;
function editor(parent, inside, nodes = [], wires = []){
  const handlers = {}, messages = [];
  const state = {
    nodes: new Map(nodes.map(node => [node.id, node])), wires,
    selectedNodes: new Set(nodes.map(node => node.id)),
    selected: nodes.at(-1)?.id || null, mouse: null, nextId: 100
  };
  const window = {
    parent, crypto: { getRandomValues: values => { values[0] = ++token; return values; } },
    oniwirePackageInside: { PREVIEW: "__package_preview__" },
    addEventListener(type, handler){ handlers[type] = handler; }
  };
  if(!parent) window.parent = window;
  const context = {
    window, packageInsideMode: inside, state, Uint32Array, console,
    getSelectedNodeIds: () => [...state.selectedNodes],
    getSelectedNode: () => state.nodes.get(state.selected),
    isTypingTarget: target => target?.typing === true,
    getImageFileFromClipboardEvent: e => e.clipboardData?.image || null,
    applyImageFileToNode: async (target, key, file) => { target.params[key] = file.name; },
    isLottieRestrictionEnabled: () => false,
    canAddNodeType: type => ({ ok: !inside || !["Output", "GenerateImage", "GenerateVideo", "Package"].includes(type) }),
    editorEl: { getBoundingClientRect: () => ({ width: 600, height: 300 }) },
    editorToWorld: (x, y) => ({ x, y }),
    uid: () => String(state.nextId++),
    pushHistory(){}, render(){}, evaluateAndRender(){}, renderInspector(){}, requestWireDraw(){},
    toast: message => messages.push(message),
    addNode(type, pos){
      const node = { id: String(state.nextId++), type, pos, params: {} };
      state.nodes.set(node.id, node);
      return node;
    },
    helpVisible: false
  };
  vm.runInNewContext(source, context);
  return { window, state, handlers, messages };
}
function clipboard(initial = ""){
  let value = initial;
  return { setData(_type, text){ value = text; }, getData(){ return value; } };
}
function event(data, target = {}){
  return {
    clipboardData: data, target, prevented: false,
    preventDefault(){ this.prevented = true; }, stopPropagation(){}
  };
}
const node = (id, type, x) => ({ id, type, name: type, pos: { x, y: 0 }, params: {} });
const wire = (from, to, port) => ({ from: { nodeId: from, port: "layer" }, to: { nodeId: to, port } });

test("copies all selected nodes and internal wires between Main and Package in either direction", async () => {
  const main = editor(null, false, [node("1", "Gradient", 0), node("2", "Text", 150), node("3", "Composite", 300)],
    [wire("1", "3", "a"), wire("2", "3", "b")]);
  const child = editor(main.window, true);
  const data = clipboard();
  main.handlers.copy(event(data));
  await child.handlers.paste(event(data));
  assert.equal(child.state.nodes.size, 3);
  assert.equal(child.state.wires.length, 2);
  assert.equal(child.state.selectedNodes.size, 3);
  child.handlers.copy(event(data));
  await main.handlers.paste(event(data));
  assert.equal(main.state.nodes.size, 6);
  assert.equal(main.state.wires.length, 4);
  assert.equal(main.state.selectedNodes.size, 3);
});

test("stale node markers never become text nodes or paste a different selection", async () => {
  const main = editor(null, false, [node("1", "Text", 0)]);
  const old = clipboard();
  main.handlers.copy(event(old));
  main.handlers.copy(event(clipboard()));
  const pasted = event(old);
  await main.handlers.paste(pasted);
  assert.equal(pasted.prevented, true);
  assert.equal(main.state.nodes.size, 1);
  assert.match(main.messages.at(-1), /no longer available/);
});

test("ordinary text paste still works after copying nodes", async () => {
  const main = editor(null, false, [node("1", "Text", 0)]);
  main.handlers.copy(event(clipboard()));
  await main.handlers.paste(event(clipboard("Hello")));
  assert.equal(main.state.nodes.get("1").params.text, "Hello");
});

test("image paste still works after copying nodes", async () => {
  const main = editor(null, false, [node("1", "Image", 0)]);
  main.handlers.copy(event(clipboard()));
  const data = clipboard();
  data.image = { name: "test.png" };
  await main.handlers.paste(event(data));
  assert.equal(main.state.nodes.get("1").params.src, "test.png");
});

test("pasting unsupported nodes into a Package leaves its graph unchanged", async () => {
  const main = editor(null, false, [node("1", "Text", 0), node("2", "Output", 100)]);
  const child = editor(main.window, true);
  const data = clipboard();
  main.handlers.copy(event(data));
  await child.handlers.paste(event(data));
  assert.equal(child.state.nodes.size, 0);
  assert.match(child.messages.at(-1), /Output cannot be added/);
});
