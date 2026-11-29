const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const { createCloudService, MAX_PROJECT_BYTES } = require("../scripts/cloud-service");

function setup(){
  const rows = new Map();
  const files = new Map();
  const state = { user: "user-a", uploadCount: 0 };
  let sequence = 0;
  const client = {
    auth: {
      async getUser(){ return { data: { user: { id: state.user } }, error: null }; },
      async getSession(){ return { data: { session: { access_token: "mock-token" } }, error: null }; }
    },
    storage: {
      from(){
        return {
          async upload(path, blob){
            state.uploadCount++;
            if(state.uploadError) return { error: { message: "network failure" } };
            files.set(path, blob);
            if(state.afterUpload) state.afterUpload();
            return { error: null };
          },
          async download(path){
            if(state.downloadError) return { data: null, error: { message: "network failure" } };
            if(state.afterDownload) state.afterDownload();
            return path.startsWith(state.user + "/") && files.has(path)
              ? { data: files.get(path), error: null }
              : { data: null, error: { message: "not found" } };
          },
          async remove(paths){
            if(state.removeError) return { error: { message: "network failure" } };
            paths.forEach(path => files.delete(path));
            return { error: null };
          }
        };
      }
    },
    from(){
      const filters = {};
      let action;
      let value;
      const builder = {
        insert(row){ action = "insert"; value = row; return this; },
        update(row){ action = "update"; value = row; return this; },
        delete(){ action = "delete"; return this; },
        eq(key, expected){ filters[key] = expected; return this; },
        select(){
          if(!action) return this;
          if(action === "insert") return this;
          const row = rows.get(filters.id);
          if(!row || row.owner_id !== state.user || row.revision !== filters.revision) return Promise.resolve({ data: [], error: null });
          if(action === "delete"){
            rows.delete(row.id);
            return Promise.resolve({ data: [{ id: row.id }], error: null });
          }
          Object.assign(row, value);
          row.object_path = `${row.owner_id}/${row.id}/${row.revision}.json`;
          return Promise.resolve({ data: [{ ...row }], error: null });
        },
        async single(){
          if(state.insertError) return { data: null, error: { message: "network failure" } };
          if(Array.from(rows.values()).some(row => row.owner_id === state.user && row.name === value.name)){
            return { data: null, error: { code: "23505", message: "duplicate" } };
          }
          const row = { ...value, object_path: `${value.owner_id}/${value.id}/${value.revision}.json` };
          rows.set(row.id, row);
          return { data: { ...row }, error: null };
        },
        async order(){ return { data: Array.from(rows.values()).filter(row => row.owner_id === state.user).map(row => ({ ...row })), error: null }; }
      };
      return builder;
    }
  };
  class MockUpload {
    constructor(blob, options){ this.blob = blob; this.options = options; }
    start(){
      state.uploadCount++;
      state.lastUpload = this.options;
      files.set(this.options.metadata.objectName, this.blob);
      this.options.onSuccess();
    }
  }
  const service = createCloudService({
    client, Upload: MockUpload, url: "https://example.supabase.co",
    publishableKey: "sb_publishable_test", randomUUID: () => `id-${++sequence}`
  });
  return { service, state, rows, files };
}

test("saves and loads a project with embedded image without modifying the input", async () => {
  const { service, state } = setup();
  const graph = { nodes: [{ id: "1", type: "Image", params: { src: "data:image/png;base64,dGVzdA==" } }], wires: [] };
  const original = JSON.stringify(graph);
  const result = await service.create("My project", graph);
  assert.deepEqual(await service.load(result.project), graph);
  assert.equal(JSON.stringify(graph), original);
  assert.equal((await service.list()).length, 1);
  state.user = "user-b";
  assert.equal((await service.list()).length, 0);
  await assert.rejects(service.load(result.project), /not found/);
});

test("detects duplicate names and concurrent edits without overwriting", async () => {
  const { service, files } = setup();
  const graph = { nodes: [], wires: [] };
  const first = await service.create("Scene", graph);
  await assert.rejects(service.create("Scene", graph), /already exists/);
  assert.equal(files.size, 1);
  const updated = await service.update(first.project, { nodes: [{ id: "2" }], wires: [] });
  await assert.rejects(service.update(first.project, graph), /changed elsewhere/);
  assert.deepEqual(await service.load(updated.project), { nodes: [{ id: "2" }], wires: [] });
  assert.equal(files.size, 1);
});

test("enforces 50 MB exactly and uses resumable uploads for large projects", async () => {
  const { service, state } = setup();
  const base = { nodes: [], wires: [], data: "" };
  const overhead = Buffer.byteLength(JSON.stringify(base));
  const atLimit = { ...base, data: "a".repeat(MAX_PROJECT_BYTES - overhead) };
  const saved = await service.create("Large", atLimit);
  assert.equal(saved.project.size_bytes, MAX_PROJECT_BYTES);
  assert.equal(state.lastUpload.chunkSize, 6 * 1024 * 1024);
  assert.equal(state.lastUpload.endpoint, "https://example.storage.supabase.co/storage/v1/upload/resumable");
  const aboveLimit = { ...base, data: "a".repeat(MAX_PROJECT_BYTES - overhead + 1) };
  await assert.rejects(service.create("Too large", aboveLimit), /50 MB/);
  assert.equal(state.uploadCount, 1);
});

test("deletion requires the current revision and retains newer data", async () => {
  const { service, files } = setup();
  const first = await service.create("Scene", { nodes: [], wires: [] });
  const next = await service.update(first.project, { nodes: [{ id: "1" }], wires: [] });
  await assert.rejects(service.remove(first.project), /changed elsewhere/);
  assert.equal((await service.list()).length, 1);
  assert.equal(await service.remove(next.project), "");
  assert.equal((await service.list()).length, 0);
  assert.equal(files.size, 0);
});

test("upload failures and account changes do not commit a project", async () => {
  const { service, state, rows } = setup();
  const graph = { nodes: [], wires: [] };
  state.uploadError = true;
  await assert.rejects(service.create("Scene", graph), /Upload failed/);
  assert.equal(rows.size, 0);
  state.uploadError = false;
  state.afterUpload = () => { state.user = "user-b"; };
  await assert.rejects(service.create("Scene", graph), /account changed/);
  assert.equal(rows.size, 0);
});

test("ambiguous save failures retain the uploaded file and cleanup failures are reported", async () => {
  const { service, state, files } = setup();
  const graph = { nodes: [], wires: [] };
  state.insertError = true;
  await assert.rejects(service.create("Uncertain", graph), /Check the online list/);
  assert.equal(files.size, 1);
  state.insertError = false;
  const first = await service.create("Scene", graph);
  state.removeError = true;
  const result = await service.update(first.project, graph);
  assert.match(result.warning, /Could not remove/);
  assert.deepEqual(await service.load(result.project), graph);
});

test("download errors and invalid project data are reported", async () => {
  const { service, state, files } = setup();
  const saved = await service.create("Scene", { nodes: [], wires: [] });
  state.downloadError = true;
  await assert.rejects(service.load(saved.project), /Could not download/);
  state.downloadError = false;
  files.set(saved.project.object_path, new Blob(["not json"]));
  await assert.rejects(service.load(saved.project), /not valid JSON/);
  files.set(saved.project.object_path, new Blob(['{"nodes":[]}']));
  await assert.rejects(service.load(saved.project), /project is invalid/);
});

test("an account change while parsing a downloaded project prevents loading", async () => {
  const { service, state, files } = setup();
  const saved = await service.create("Scene", { nodes: [], wires: [] });
  files.set(saved.project.object_path, {
    async text(){
      state.user = "user-b";
      return '{"nodes":[],"wires":[]}';
    }
  });
  await assert.rejects(service.load(saved.project), /account changed/);
});

test("cloud login enables signup, ignores URL sessions and accepts email codes", async () => {
  const elements = new Map();
  const element = id => {
    if(!elements.has(id)) elements.set(id, {
      value: "", hidden: false, textContent: "", handlers: {},
      addEventListener(name, handler){ this.handlers[name] = handler; },
      checkValidity(){ return true; },
      querySelectorAll(){ return []; },
      replaceChildren(){}
    });
    return elements.get(id);
  };
  let options;
  let sent;
  let verified;
  const client = {
    auth: {
      onAuthStateChange(){},
      async getSession(){ return { data: { session: null }, error: null }; },
      async signInWithOtp(input){ sent = input; return { error: null }; },
      async verifyOtp(input){ verified = input; return { error: null }; }
    }
  };
  const document = {
    getElementById: element,
    createElement: () => ({}),
    head: { appendChild(script){ queueMicrotask(() => script.onload()); } }
  };
  const window = {
    ONIWIRE_CLOUD_CONFIG: { url: "https://example.supabase.co", publishableKey: "sb_publishable_test" },
    location: { hash: "#access_token=attacker&refresh_token=attacker" },
    OniwireCloudVendor: { createClient(_url, _key, config){ options = config; return client; } },
    OniwireCloudService: { createCloudService(){ return {}; } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "scripts", "cloud-ui.js"), "utf8"),
    { window, document, console, setTimeout });
  window.initOniwireCloud({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(options.auth.detectSessionInUrl, false);
  element("cloudEmail").value = "test@example.com";
  element("cloudCode").value = "123456";
  await element("cloudSendCode").handlers.click();
  await element("cloudVerifyCode").handlers.click();
  assert.equal(sent.email, "test@example.com");
  assert.equal(sent.options.shouldCreateUser, true);
  assert.equal(verified.email, "test@example.com");
  assert.equal(verified.token, "123456");
  assert.equal(verified.type, "email");

  const result = execFileSync(process.execPath, ["-e", `
    const { createClient } = require("@supabase/supabase-js");
    global.window = { location: new URL("http://127.0.0.1/"), addEventListener(){}, removeEventListener(){} };
    global.document = { visibilityState: "visible", addEventListener(){}, removeEventListener(){} };
    global.BroadcastChannel = undefined;
    const original = { access_token: "victim", refresh_token: "victim",
      expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600,
      token_type: "bearer", user: { id: "victim" } };
    async function probe(detect){
      const key = "test-" + detect;
      const values = new Map([[key, JSON.stringify(original)]]);
      const storage = { getItem: key => values.get(key) || null,
        setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
      window.location.hash = "#access_token=attacker&refresh_token=attacker&expires_in=3600&token_type=bearer&type=magiclink";
      const client = createClient("https://example.supabase.co", "sb_publishable_test", {
        auth: { storage, storageKey: key, autoRefreshToken: false, detectSessionInUrl: detect },
        global: { fetch: async () => new Response(JSON.stringify({ id: "attacker" }),
          { status: 200, headers: { "Content-Type": "application/json" } }) }
      });
      const { data, error } = await client.auth.getSession();
      if(error) throw error;
      return data.session.user.id;
    }
    (async () => console.log(JSON.stringify([await probe(true), await probe(process.argv[1] === "true")])))()
      .catch(error => { console.error(error); process.exitCode = 1; });
  `, String(options.auth.detectSessionInUrl)], { cwd: path.join(__dirname, ".."), encoding: "utf8" });
  assert.deepEqual(JSON.parse(result.trim()), ["attacker", "victim"]);
});

test("rejects unsafe IDs in imported projects, groups, and nested Packages before clearing the canvas", () => {
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "scripts", "utils.js"), "utf8"), { window });
  const valid = { nodes: [{ id: "1", type: "Package", params: {
    graph: { nodes: [{ id: "__package_output_out1", type: "PackageOutput" }], groups: [{ id: "g1" }] }
  }}], groups: [{ id: "g2" }] };
  assert.equal(window.oniwireHasSafeProjectIds(valid), true);
  const badId = '"><img src=x onerror=alert(1)>';
  const badGraphs = [
    { nodes: [{ id: badId }] },
    { nodes: [], groups: [{ id: badId }] },
    { nodes: [{ id: "1", type: "Package", params: { graph: { nodes: [{ id: badId }] } } }] }
  ];
  for(const file of ["oniwire_v0_2_8.html", "index.html"]){
    const html = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    const match = html.match(/function loadGraph\(data\)\{[\s\S]*?\n\}\r?\n\r?\n\r?\n  \/\/ -----------------------------\r?\n  \/\/ Commands/);
    assert.ok(match, `Missing loadGraph in ${file}`);
    const state = { nodes: new Map([["existing", {}]]) };
    const context = { window, state };
    vm.runInNewContext(match[0], context);
    for(const graph of badGraphs){
      assert.equal(window.oniwireHasSafeProjectIds(graph), false);
      assert.throws(() => context.loadGraph(graph), /Invalid project identifiers/);
      assert.equal(state.nodes.has("existing"), true);
    }
  }
});

test("node markup escapes untrusted IDs, names, and Package ports", () => {
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "scripts", "utils.js"), "utf8"), { window });
  const payload = '"><img src=x onerror=alert(1)>&';
  for(const file of ["oniwire_v0_2_8.html", "index.html"]){
    const html = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    const start = html.indexOf("el.innerHTML = `", html.indexOf('const rawName = String(node.name'));
    const end = html.indexOf("`;", start);
    assert.ok(start >= 0 && end > start, `Missing node markup in ${file}`);
    const template = html.slice(start + "el.innerHTML = ".length, end + 1);
    const markup = vm.runInNewContext(template, {
      node: { id: payload, type: "Package", params: {}, bypassed: false },
      nodeName: payload, def: { icon: "" },
      escapeAttr: window.oniwireEscapeAttr,
      portKey: (id, kind, port) => `${id}:${kind}:${port}`,
      getNodeInputPorts: () => [payload],
      getNodeOutputPorts: () => [payload]
    });
    assert.doesNotMatch(markup, /<img/i);
    assert.match(markup, /&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;&amp;/);
  }
});
