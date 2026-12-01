const test = require("node:test");
const assert = require("node:assert/strict");
const cache = require("../scripts/package-layer-cache");

const wire = (from, port, to, target) => ({ from: { nodeId: from, port }, to: { nodeId: to, port: target } });
const graph = { nodes: [{ id: "1", type: "Gradient" }, { id: "2", type: "Blur" }], wires: [wire("1", "layer", "2", "in")] };
const pkg = { id: "3", params: { graph, outputs: [{ port: "out2", from: { nodeId: "2", port: "layer" } }] } };
const nodes = new Map([["4", { id: "4", type: "Output" }], ["5", { id: "5", type: "Glow" }]]);

test("static layers allow safe downstream consumers but not masks, inputs or multiple outputs", () => {
  const output = wire("3", "out2", "4", "in");
  assert.equal(cache.eligible(pkg, [output], nodes), "out2");
  assert.equal(cache.eligible(pkg, [output, wire("5", "layer", "3", "in1")], nodes), null);
  assert.equal(cache.eligible(pkg, [output, wire("3", "out1", "5", "in")], nodes), null);
  assert.equal(cache.eligible(pkg, [wire("3", "out2", "5", "in")], nodes), "out2");
  assert.equal(cache.eligible(pkg, [wire("3", "out2", "5", "mask")], nodes), null);
  const masked = structuredClone(pkg);
  masked.params.graph.wires.push(wire("1", "layer", "2", "mask"));
  assert.equal(cache.eligible(masked, [output], nodes), null);
  const motion = structuredClone(pkg);
  motion.params.graph.nodes.push({ id: "6", type: "Motion" });
  assert.equal(cache.eligible(motion, [output], nodes), null);
  for(const type of ["ColorCorrect", "Grade", "Hue", "Curves"]){
    const colorEffect = structuredClone(pkg);
    colorEffect.params.graph.nodes.push({ id: "6", type });
    assert.equal(cache.eligible(colorEffect, [output], nodes), null);
  }
});

function element(tag = "DIV", attrs = {}, children = []){
  return {
    nodeType: 1, tagName: tag, attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
    childNodes: children,
    setAttribute(name, value){ this.attributes.push({ name, value }); },
    appendChild(child){ this.childNodes.push(child); }
  };
}
const div = (attrs = {}, children = []) => element("DIV", attrs, children);
test("layer cache reconstructs safe DIV trees and rejects unsafe cache data", () => {
  const source = div({ style: "position:absolute;inset:0", "data-grad-type": "linear" }, [
    div({ style: "filter:blur(4px)" })
  ]);
  const encoded = cache.encode(source);
  const restored = cache.decode(encoded, { createElement: tag => element(tag.toUpperCase()) });
  assert.deepEqual(cache.encode(restored), encoded);
  assert.throws(() => cache.decode({ tag: "DIV", attrs: { style: "background:url(https://example.invalid/a)" }, children: [] }, { createElement: () => div() }), /Invalid/);
  assert.throws(() => cache.decode({ tag: "DIV", attrs: { style: "background:image-set('https://example.invalid/a')" }, children: [] }, { createElement: () => div() }), /Invalid/);
  assert.throws(() => cache.encode(div({ onclick: "alert(1)" })), /non-cacheable/);
  assert.throws(() => cache.encode({ nodeType: 1, tagName: "CANVAS" }), /not cacheable/);
});

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lS8AAAAASUVORK5CYII=";
test("embedded images are referenced, not duplicated in serialized cached layers", () => {
  const image = element("IMG", { src: png, alt: "pixel", draggable: "false", style: "width:1px", "data-bound-id": "1" });
  const tree = cache.encode(div({}, [image]), [png]);
  assert.equal(JSON.stringify(tree).includes(png), false);
  const restored = cache.decode(tree, { createElement: tag => element(tag.toUpperCase()) }, [png]);
  assert.deepEqual(cache.encode(restored, [png]), tree);
  assert.throws(() => cache.decode(tree, { createElement: tag => element(tag.toUpperCase()) }, []), /Invalid cached image/);
  assert.throws(() => cache.encode(div({}, [image]), []), /not embedded/);
});

test("only bounded, static embedded PNG and JPEG sources are eligible", () => {
  assert.equal(cache.staticImage(png), true);
  assert.equal(cache.staticImage("data:image/jpeg;base64,/9j/AAAA"), true);
  assert.equal(cache.staticImage("https://example.invalid/image.png"), false);
  assert.equal(cache.staticImage("data:image/gif;base64,R0lGODlh"), false);
  assert.equal(cache.staticImage("data:image/jpeg;base64,/9j/" + "A".repeat(cache.maxImageChars)), false);
  const animatedPng = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), Buffer.from([0,0,0,8]), Buffer.from("acTL"), Buffer.alloc(12)]).toString("base64");
  assert.equal(cache.staticImage(`data:image/png;base64,${animatedPng}`), false);
  const withImage = structuredClone(pkg);
  withImage.params.graph.nodes.push({ id: "6", type: "Image", params: { src: png } });
  assert.equal(cache.eligible(withImage, [wire("3", "out2", "5", "in")], nodes), "out2");
  withImage.params.graph.nodes[2].params.imageUrl = "https://example.invalid/image.png";
  assert.equal(cache.eligible(withImage, [wire("3", "out2", "5", "in")], nodes), null);
});

test("repeated large image references are bounded during cache encoding and decoding", () => {
  const source = png + "A".repeat(44 * 1024 * 1024);
  const img = () => element("IMG", { src: source });
  assert.throws(() => cache.encode(div({}, [img(), img(), img()]), [source]), /Too many large/);
  const cachedImage = { tag: "IMG", attrs: {}, image: 0, children: [] };
  const tree = { tag: "DIV", attrs: {}, children: [cachedImage, cachedImage, cachedImage] };
  assert.throws(() => cache.decode(tree, { createElement: tag => element(tag.toUpperCase()) }, [source]), /Too many large/);
});
