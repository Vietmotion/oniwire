const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createElement(){
  const handlers = {};
  const children = [];
  const attributes = {};
  const classes = new Set();
  return {
    children,
    handlers,
    attributes,
    dataset: {},
    style: {},
    disabled: false,
    classList: {
      add(name){ classes.add(name); },
      remove(name){ classes.delete(name); },
      contains(name){ return classes.has(name); },
      toggle(name, force){
        if(force === undefined) force = !classes.has(name);
        if(force) classes.add(name);
        else classes.delete(name);
        return force;
      }
    },
    addEventListener(name, handler){ handlers[name] = handler; },
    appendChild(child){ children.push(child); },
    replaceChildren(...items){ children.splice(0, children.length, ...items); },
    setAttribute(name, value){ attributes[name] = value; },
    getBoundingClientRect(){ return { left: 20, top: 700, right: 260, bottom: 740, width: 240, height: 40 }; },
    contains(target){ return target === this || children.some(child => child.contains?.(target)); }
  };
}

test("Add node menu groups visible node types by category and adds a selected node", () => {
  const windowHandlers = {};
  const window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener(name, handler){ windowHandlers[name] = handler; }
  };
  const document = { createElement: createElement };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "scripts", "node-menu.js"), "utf8"),
    { window, document });

  const menuEl = createElement();
  menuEl.classList.add("hidden");
  const triggerEl = createElement();
  const added = [];
  const api = window.createOniwireNodeMenuApi({
    menuEl,
    triggerEl,
    NODE_DEFS: { Text: {}, Shape: {}, PackageInput: {}, Color: {}, MotionIn: {}, Blur: {}, Transform: {}, Output: {}, Group: {} },
    NODE_CATEGORIES: {
      Text: "Generators", Shape: "Generators", Color: "Generators", MotionIn: "Motion",
      Blur: "Operations", Transform: "Operations", Output: "Output", Group: "Editor"
    },
    addNode(type){ added.push(type); },
    canAddNodeType(type){ return type === "Shape" ? { ok: false, reason: "Unavailable" } : { ok: true }; }
  });
  api.bind();
  triggerEl.handlers.click();

  assert.equal(menuEl.classList.contains("hidden"), false);
  assert.equal(triggerEl.attributes["aria-expanded"], "true");
  assert.equal(menuEl.style.top, "748px");
  assert.equal(menuEl.style.left, "268px");
  const categories = menuEl.children[0].children;
  assert.deepEqual(categories.map(button => button.textContent), ["Generator", "Operation", "Motion", "Effect", "Editor", "Output"]);
  let items = menuEl.children[1].children;
  assert.deepEqual(items.map(item => item.textContent), ["Color", "Shape", "Text"]);
  categories[1].handlers.mouseenter();
  assert.deepEqual(menuEl.children[1].children.map(item => item.textContent), ["Transform"]);
  menuEl.children[0].children[3].handlers.mouseenter();
  assert.deepEqual(menuEl.children[1].children.map(item => item.textContent), ["Blur"]);
  menuEl.children[0].children[0].handlers.mouseenter();
  items = menuEl.children[1].children;
  assert.deepEqual(items.map(item => item.textContent), ["Color", "Shape", "Text"]);
  assert.equal(items[1].disabled, true);

  menuEl.handlers.click({ target: { closest: selector => selector === ".nodeDropdownItem" ? items[2] : null } });
  assert.deepEqual(added, ["Text"]);
  assert.equal(menuEl.classList.contains("hidden"), true);
  assert.equal(triggerEl.attributes["aria-expanded"], "false");

  triggerEl.getBoundingClientRect = () => ({ left: 20, top: 620, right: 260, bottom: 660, width: 240, height: 40 });
  menuEl.getBoundingClientRect = () => ({ left: 0, top: 0, right: 360, bottom: 300, width: 360, height: 300 });
  document.documentElement = { clientWidth: 1200, clientHeight: 700 };
  api.open();
  assert.equal(menuEl.style.top, "312px", "menu flips above when there is not enough room below");
  assert.equal(menuEl.style.maxHeight, "300px");
});
