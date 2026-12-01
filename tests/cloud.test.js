const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const { createCloudService, MAX_PROJECT_BYTES } = require("../scripts/cloud-service");

function setup(){
  const rows = new Map();
  const folders = new Map();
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
    from(table){
      const filters = {};
      const records = table === "oniwire_cloud_folders" ? folders : rows;
      let action;
      let value;
      const builder = {
        insert(row){ action = "insert"; value = row; return this; },
        update(row){ action = "update"; value = row; return this; },
        delete(){ action = "delete"; return this; },
        eq(key, expected){ filters[key] = expected; return this; },
        is(key, expected){ filters[key] = expected; return this; },
        select(){
          if(!action) return this;
          if(action === "insert") return this;
          const row = records.get(filters.id);
          if(!row || row.owner_id !== state.user || Object.entries(filters).some(([key, expected]) => (row[key] ?? null) !== expected)) return Promise.resolve({ data: [], error: null });
          if(action === "delete"){
            if(records === folders && Array.from(rows.values()).some(project => project.owner_id === state.user && project.folder_id === row.id)){
              return Promise.resolve({ data: null, error: { message: "folder still contains projects" } });
            }
            records.delete(row.id);
            return Promise.resolve({ data: [{ id: row.id }], error: null });
          }
          Object.assign(row, value);
          if(records === rows) row.object_path = `${row.owner_id}/${row.id}/${row.revision}.json`;
          return Promise.resolve({ data: [{ ...row }], error: null });
        },
        async single(){
          if(state.insertError) return { data: null, error: { message: "network failure" } };
          if(Array.from(records.values()).some(row => row.owner_id === state.user && row.name === value.name)){
            return { data: null, error: { code: "23505", message: "duplicate" } };
          }
          const row = { ...value };
          if(records === rows) row.object_path = `${value.owner_id}/${value.id}/${value.revision}.json`;
          records.set(row.id, row);
          return { data: { ...row }, error: null };
        },
        async order(){ return { data: Array.from(records.values()).filter(row => row.owner_id === state.user).map(row => ({ ...row })), error: null }; }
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
  return { service, state, rows, folders, files };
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

test("folders organize existing and new projects and delete after moving them", async () => {
  const { service, state } = setup();
  const graph = { nodes: [], wires: [] };
  const existing = (await service.create("Existing", graph)).project;
  const folder = await service.createFolder("Work");
  assert.equal((await service.listFolders()).length, 1);
  const renamed = await service.renameFolder(folder, "Scenes");
  const moved = await service.moveProject(existing, renamed.id);
  const added = (await service.create("New", graph, null, renamed.id)).project;
  assert.equal(moved.folder_id, renamed.id);
  assert.equal(added.folder_id, renamed.id);
  await service.deleteFolder(renamed, [moved, added], null, false);
  assert.equal((await service.listFolders()).length, 0);
  assert.ok((await service.list()).every(project => project.folder_id === null));
  state.user = "user-b";
  assert.equal((await service.listFolders()).length, 0);
  assert.equal((await service.list()).length, 0);
});

test("folder deletion protects newer or unseen projects and reports partial progress", async () => {
  const { service, files } = setup();
  const graph = { nodes: [], wires: [] };
  const folder = await service.createFolder("Work");
  const first = (await service.create("First", graph, null, folder.id)).project;
  const second = (await service.create("Second", graph, null, folder.id)).project;
  const updated = (await service.update(second, { nodes: [{ id: "new" }], wires: [] })).project;
  await assert.rejects(service.deleteFolder(folder, [first, second], null, true), /1 of 2 projects deleted/);
  assert.equal((await service.listFolders()).length, 1);
  assert.deepEqual(await service.load(updated), { nodes: [{ id: "new" }], wires: [] });
  assert.equal(files.size, 1);
  await assert.rejects(service.deleteFolder(folder, [], null, true), /folder still contains projects/);
  await service.deleteFolder(folder, [updated], null, true);
  assert.equal((await service.list()).length, 0);
  assert.equal(files.size, 0);
});

test("moving a stale project cannot overwrite another folder move", async () => {
  const { service } = setup();
  const first = await service.createFolder("First");
  const second = await service.createFolder("Second");
  const project = (await service.create("Scene", { nodes: [], wires: [] })).project;
  await service.moveProject(project, first.id);
  await assert.rejects(service.moveProject(project, second.id), /changed elsewhere/);
  assert.equal((await service.list())[0].folder_id, first.id);
});

test("cloud workspace separates saving from loading and reveals move destinations on demand", async () => {
  const elements = new Map();
  const element = id => {
    if(!elements.has(id)) elements.set(id, {
      value: "", hidden: false, textContent: "", children: [], handlers: {},
      classList: { toggle(){} },
      setAttribute(name, value){ this[name] = value; },
      addEventListener(name, handler){ this.handlers[name] = handler; },
      querySelectorAll(){ return []; },
      replaceChildren(...children){ this.children = children; this.value = children[0]?.value || ""; },
      appendChild(child){ this.children.push(child); if(this.children.length === 1) this.value = child.value; },
      showModal(){ this.open = true; },
      close(){ this.open = false; },
      focus(){ this.focused = true; }
    });
    return elements.get(id);
  };
  const projects = [
    { id: "p1", name: "Root scene", folder_id: null },
    { id: "p2", name: "Folder scene", folder_id: "f1" }
  ];
  let deleted = false;
  const saved = [];
  const moved = [];
  let updated;
  const client = { auth: {
    onAuthStateChange(){},
    async getSession(){ return { data: { session: { user: { id: "user-a", email: "test@example.com" } } }, error: null }; }
  } };
  const service = {
    async list(){ return projects; },
    async listFolders(){ return [{ id: "f1", name: "Scenes" }]; },
    async deleteFolder(){ deleted = true; },
    async create(name, graph, _progress, folderId){
      saved.push({ name, graph, folderId });
      const project = { id: "p3", name, folder_id: folderId };
      projects.push(project);
      return { project };
    },
    async update(project, graph){ updated = { project, graph }; return { project }; },
    async moveProject(project, destination){
      moved.push({ id: project.id, destination });
      project.folder_id = destination;
    }
  };
  const document = {
    getElementById: element,
    createElement: () => ({}),
    head: { appendChild(script){ queueMicrotask(() => script.onload()); } }
  };
  const window = {
    ONIWIRE_CLOUD_CONFIG: { url: "https://example.supabase.co", publishableKey: "sb_publishable_test" },
    OniwireCloudVendor: { createClient(){ return client; } },
    OniwireCloudService: { createCloudService(){ return service; } },
    confirm(){ return false; }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "scripts", "cloud-ui.js"), "utf8"),
    { window, document, console, setTimeout });
  const graph = { nodes: [], wires: [] };
  window.initOniwireCloud({ serializeGraph: () => graph, validateGraph: () => true, toast(){} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element("cloudAccount").textContent, "test@example.com");
  assert.equal(element("cloudStatus").textContent, "");
  element("cloudOpen").handlers.click();
  assert.equal(element("cloudPanel").open, true);
  assert.equal(element("cloudSave").hidden, true);
  assert.equal(element("cloudLoadActions").hidden, false);
  element("cloudClose").handlers.click();
  await element("cloudQuickSave").handlers.click();
  assert.equal(element("cloudPanel").open, true);
  assert.equal(element("cloudTitle").textContent, "Save project");
  assert.equal(element("cloudSave").hidden, false);
  assert.equal(element("cloudLoadActions").hidden, true);
  assert.equal(element("cloudProjectName").focused, true);
  element("cloudFolderList").value = "f1";
  element("cloudFolderList").handlers.change();
  element("cloudProjectName").value = "New snapshot";
  await element("cloudCreate").handlers.click();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].folderId, "f1");
  assert.equal(saved[0].name, "New snapshot");
  assert.equal(saved[0].graph, graph);
  assert.equal(element("cloudProjectList").value, "p3");
  await element("cloudUpdate").handlers.click();
  assert.equal(updated, undefined, "replacement still requires confirmation");
  window.confirm = () => true;
  await element("cloudUpdate").handlers.click();
  assert.equal(updated.project.id, "p3");
  assert.equal(updated.graph, graph);
  window.confirm = () => false;
  element("cloudClose").handlers.click();
  element("cloudQuickSaveAs").handlers.click();
  assert.equal(element("cloudSave").hidden, false);
  assert.equal(element("cloudProjectName").value, "");
  element("cloudClose").handlers.click();
  element("cloudOpen").handlers.click();
  assert.equal(element("cloudPanel").open, true);
  assert.equal(element("cloudTitle").textContent, "Load project");
  assert.equal(element("cloudSave").hidden, true);
  assert.equal(element("cloudLoadActions").hidden, false);
  assert.equal(element("cloudProjectList").focused, true);
  element("cloudFolderList").value = "";
  element("cloudFolderList").handlers.change();
  assert.equal(element("cloudProjectList").children[0].textContent, "Root scene");
  assert.equal(element("cloudMoveOptions").hidden, true);
  await element("cloudMoveToggle").handlers.click();
  assert.equal(element("cloudMoveOptions").hidden, false);
  assert.equal(element("cloudMoveToggle")["aria-expanded"], "true");
  assert.equal(element("cloudMoveDestination").focused, true);
  assert.deepEqual(element("cloudMoveDestination").children.map(item => item.value), ["f1"]);
  element("cloudMoveCancel").handlers.click();
  assert.equal(element("cloudMoveOptions").hidden, true);
  assert.equal(moved.length, 0);
  await element("cloudMoveToggle").handlers.click();
  await element("cloudMove").handlers.click();
  assert.deepEqual(moved, [{ id: "p1", destination: "f1" }]);
  assert.equal(element("cloudMoveOptions").hidden, true);
  assert.equal(element("cloudLoad").disabled, true, "empty folder cannot be loaded");
  element("cloudFolderList").value = "f1";
  element("cloudFolderList").handlers.change();
  assert.equal(element("cloudLoad").disabled, false);
  await element("cloudMoveToggle").handlers.click();
  assert.deepEqual(element("cloudMoveDestination").children.map(item => item.value), [""]);
  element("cloudProjectList").value = "p2";
  element("cloudProjectList").handlers.change();
  assert.equal(element("cloudMoveOptions").hidden, true, "changing the project cancels a pending move");
  element("cloudFolderDelete").handlers.click();
  assert.equal(element("cloudFolderDeleteOptions").hidden, false);
  await element("cloudFolderDeleteAll").handlers.click();
  assert.equal(deleted, false);
  element("cloudClose").handlers.click();
  assert.equal(element("cloudPanel").open, false);
});

async function setupCloudWorkspace(){
  const store = setup();
  const elements = new Map();
  const element = id => {
    if(!elements.has(id)) elements.set(id, {
      value: "", hidden: false, children: [], handlers: {}, classList: { toggle(){} },
      setAttribute(name, value){ this[name] = value; },
      addEventListener(name, handler){ this.handlers[name] = handler; },
      querySelectorAll(){ return []; },
      replaceChildren(...children){ this.children = children; this.value = children[0]?.value || ""; },
      appendChild(child){ this.children.push(child); if(this.children.length === 1) this.value = child.value; },
      showModal(){ this.open = true; }, close(){ this.open = false; }, focus(){}
    });
    return elements.get(id);
  };
  const workspace = { graph: { nodes: [], wires: [] }, notifications: [], confirmations: 0, projectName: "Untitled" };
  let authChanged;
  const client = { auth: {
    onAuthStateChange(handler){ authChanged = handler; },
    async getSession(){ return { data: { session: { user: { id: store.state.user } } }, error: null }; }
  } };
  const service = { ...store.service, async list(){
    if(store.state.listError) throw new Error("List unavailable");
    return store.service.list();
  } };
  const window = {
    ONIWIRE_CLOUD_CONFIG: { url: "https://example.supabase.co", publishableKey: "sb_publishable_test" },
    OniwireCloudVendor: { createClient(){ return client; } },
    OniwireCloudService: { createCloudService(){ return service; } },
    confirm(){ workspace.confirmations++; return true; }
  };
  const document = {
    getElementById: element, createElement: () => ({}),
    head: { appendChild(script){ queueMicrotask(() => script.onload()); } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "scripts", "cloud-ui.js"), "utf8"),
    { window, document, console: { error(){} }, setTimeout });
  const ui = window.initOniwireCloud({
    serializeGraph: () => workspace.graph,
    loadGraph(graph){ ui.resetSaveTarget(); workspace.graph = graph; },
    pushHistory(){}, validateGraph: () => true,
    toast(message){ workspace.notifications.push(message); },
    setActiveProjectName(name){ workspace.projectName = name; },
    utilsApi: { async getProjectBlob(){ return JSON.stringify({ nodes: [], wires: [], source: "local" }); } }
  });
  await new Promise(resolve => setImmediate(resolve));
  return {
    ...store, element, workspace, ui,
    async changeAccount(user){
      store.state.user = user;
      authChanged("SIGNED_IN", { user: { id: user } });
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  };
}

test("Save follows the current cloud project while Save as, loading and New set the correct target", async () => {
  const { service, rows, element, workspace, ui } = await setupCloudWorkspace();
  const click = id => element(id).handlers.click();
  await click("cloudQuickSave");
  assert.equal(element("cloudPanel").open, true);
  assert.equal(rows.size, 0);
  element("cloudProjectName").value = "Current";
  await click("cloudCreate");
  assert.equal(workspace.projectName, "Current");
  const current = (await service.list())[0];
  click("cloudClose");
  workspace.graph = { nodes: [], wires: [], edit: 1 };
  await click("cloudQuickSave");
  assert.equal(element("cloudPanel").open, false);
  assert.equal(rows.size, 1);
  assert.equal((await service.load(rows.get(current.id))).edit, 1);
  const revision = rows.get(current.id).revision;
  workspace.graph.edit = 2;
  await click("cloudQuickSave");
  assert.notEqual(rows.get(current.id).revision, revision);
  assert.equal(workspace.confirmations, 0, "ordinary Save does not ask to replace again");
  assert.match(workspace.notifications.at(-1), /Saved "Current"/);

  const other = (await service.create("Other", { nodes: [], wires: [], source: "other" })).project;
  click("cloudOpen");
  await click("cloudRefresh");
  element("cloudProjectList").value = other.id;
  element("cloudProjectList").handlers.change();
  assert.equal(workspace.projectName, "Current", "selection does not rename the current canvas");
  click("cloudClose");
  workspace.graph.edit = 3;
  await click("cloudQuickSave");
  assert.equal((await service.load(rows.get(current.id))).edit, 3, "selection does not retarget Save");
  assert.equal((await service.load(rows.get(other.id))).source, "other");

  click("cloudQuickSaveAs");
  assert.equal(element("cloudPanel").open, true);
  assert.equal(element("cloudProjectName").value, "");
  click("cloudClose");
  assert.equal(workspace.projectName, "Current", "cancelled Save as leaves the current name unchanged");
  workspace.graph.edit = 4;
  await click("cloudQuickSave");
  assert.equal(rows.size, 2, "cancelling Save as does not create a project or clear the target");
  assert.equal((await service.load(rows.get(current.id))).edit, 4);
  click("cloudQuickSaveAs");
  element("cloudProjectName").value = "Copy";
  await click("cloudCreate");
  const copy = (await service.list()).find(project => project.name === "Copy");
  assert.equal(workspace.projectName, "Copy");
  click("cloudClose");
  workspace.graph.edit = 5;
  await click("cloudQuickSave");
  assert.equal((await service.load(rows.get(copy.id))).edit, 5);
  assert.equal((await service.load(rows.get(current.id))).edit, 4);

  click("cloudOpen");
  element("cloudProjectList").value = other.id;
  await click("cloudLoad");
  assert.equal(workspace.projectName, "Other");
  click("cloudClose");
  workspace.graph.edit = 6;
  await click("cloudQuickSave");
  assert.equal((await service.load(rows.get(other.id))).edit, 6, "loading online changes the Save target");
  assert.equal((await service.load(rows.get(copy.id))).edit, 5);

  click("cloudQuickSaveAs");
  element("projectList").value = "Local copy";
  await click("cloudCopyLocal");
  assert.equal(workspace.projectName, "Other", "copying a different local project does not rename this canvas");
  click("cloudClose");
  workspace.graph.edit = 7;
  await click("cloudQuickSave");
  assert.equal((await service.load(rows.get(other.id))).edit, 7, "copying a local save does not retarget the canvas");

  ui.resetSaveTarget();
  const count = rows.size;
  await click("cloudQuickSave");
  assert.equal(element("cloudPanel").open, true);
  assert.equal(element("cloudProjectName").value, "");
  assert.equal(rows.size, count, "a replaced canvas must be saved under a new target");
});

test("Ctrl/Cmd + S reaches cloud Save through capture handlers, works in inputs and retains the local fallback", async () => {
  const { service, rows, state, element, workspace, ui } = await setupCloudWorkspace();
  const html = fs.readFileSync(path.join(__dirname, "..", "oniwire_v0_2_8.html"), "utf8");
  const start = html.indexOf("  function handleSaveAction(){");
  const end = html.indexOf('  window.addEventListener("keyup"', start);
  const blocked = html.indexOf('const blocked = key === "f12"');
  const captureStart = html.lastIndexOf('  window.addEventListener("keydown"', blocked);
  const captureEnd = html.indexOf("  inspectorExpandBtn", captureStart);
  const listeners = [];
  const localSaves = [];
  const context = {
    window: { addEventListener(_type, handler, capture){ listeners.push({ handler, capture }); } },
    document: { getElementById: element },
    cloudProjectUi: ui, helpVisible: false,
    isTypingTarget: target => Boolean(target.typing),
    saveNamed(name){ localSaves.push(name); }
  };
  vm.runInNewContext(html.slice(start, end) + "\n" + html.slice(captureStart, captureEnd), context);
  async function pressSave(overrides = {}){
    const event = {
      ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, repeat: false,
      key: "s", code: "KeyS", target: {},
      preventDefault(){ this.prevented = true; },
      stopPropagation(){ this.stopped = true; },
      ...overrides
    };
    for(const listener of listeners.filter(item => item.capture)) listener.handler(event);
    if(!event.stopped){
      for(const listener of listeners.filter(item => !item.capture)) listener.handler(event);
    }
    await new Promise(resolve => setImmediate(resolve));
    return event;
  }
  const first = await pressSave();
  assert.equal(first.prevented, true);
  assert.equal(first.stopped, undefined);
  assert.equal(element("cloudPanel").open, true);
  assert.equal(localSaves.length, 0);
  element("cloudProjectName").value = "Keyboard scene";
  await element("cloudCreate").handlers.click();
  element("cloudClose").handlers.click();
  const project = (await service.list())[0];
  workspace.graph.edit = "from input";
  context.helpVisible = true;
  await pressSave({ target: { typing: true } });
  assert.equal(element("cloudPanel").open, false);
  assert.equal((await service.load(rows.get(project.id))).edit, "from input");
  workspace.graph.edit = "from Mac";
  await pressSave({ ctrlKey: false, metaKey: true, key: "S" });
  assert.equal((await service.load(rows.get(project.id))).edit, "from Mac");
  const uploads = state.uploadCount;
  assert.equal((await pressSave({ repeat: true })).prevented, true);
  assert.equal(state.uploadCount, uploads);
  await pressSave({ ctrlKey: false });
  assert.equal(state.uploadCount, uploads);
  context.cloudProjectUi = null;
  element("projectName").value = "Local scene";
  await pressSave({ target: { typing: true } });
  assert.deepEqual(localSaves, ["Local scene"]);
});

test("automatic Save preserves revision checks and never rebinds a replaced canvas or another account", async () => {
  const { service, rows, state, element, workspace, ui, changeAccount } = await setupCloudWorkspace();
  const click = id => element(id).handlers.click();
  await click("cloudQuickSave");
  element("cloudProjectName").value = "Scene";
  await click("cloudCreate");
  const project = (await service.list())[0];
  click("cloudClose");
  await changeAccount("user-a");
  state.uploadError = true;
  await click("cloudQuickSave");
  assert.match(workspace.notifications.at(-1), /Upload failed/);
  assert.equal(rows.get(project.id).revision, project.revision);
  state.uploadError = false;
  workspace.graph.edit = "retry";
  await click("cloudQuickSave");
  assert.equal((await service.load(rows.get(project.id))).edit, "retry", "failed uploads leave a retryable target");

  state.listError = true;
  workspace.graph.edit = "saved before refresh failed";
  await click("cloudQuickSave");
  assert.match(workspace.notifications.at(-1), /Saved "Scene".*Could not refresh projects/);
  state.listError = false;
  workspace.graph.edit = "next save";
  await click("cloudQuickSave");
  assert.equal((await service.load(rows.get(project.id))).edit, "next save", "confirmed saves retain the new revision even if refresh fails");

  await service.update({ ...rows.get(project.id) }, { nodes: [], wires: [], edit: "another tab" });
  click("cloudOpen");
  await click("cloudRefresh");
  click("cloudClose");
  await click("cloudQuickSave");
  assert.match(workspace.notifications.at(-1), /changed elsewhere/);
  assert.equal((await service.load(rows.get(project.id))).edit, "another tab", "list refresh cannot authorize a stale overwrite");
  click("cloudOpen");
  element("cloudProjectList").value = project.id;
  await click("cloudLoad");
  assert.equal(element("cloudPanel").open, false, "successful loads close the workspace");
  click("cloudOpen");
  element("cloudProjectList").value = project.id;
  await element("cloudProjectList").handlers.dblclick();
  assert.equal(element("cloudPanel").open, false, "double-click loads the selected project and closes the workspace");
  await click("cloudQuickSave");
  assert.doesNotMatch(workspace.notifications.at(-1), /changed elsewhere/);

  state.afterUpload = () => { ui.resetSaveTarget(); workspace.projectName = "Untitled"; };
  await click("cloudQuickSave");
  assert.match(workspace.notifications.at(-1), /canvas or account changed/);
  assert.equal(workspace.projectName, "Untitled", "a completed upload must not rename a replaced canvas");
  state.afterUpload = null;
  const uploads = state.uploadCount;
  await click("cloudQuickSave");
  assert.equal(element("cloudPanel").open, true);
  assert.equal(state.uploadCount, uploads, "a pending save cannot rebind after New or local load");

  element("cloudProjectName").value = "New canvas";
  await click("cloudCreate");
  click("cloudClose");
  await changeAccount("user-b");
  await click("cloudQuickSave");
  assert.equal(element("cloudPanel").open, true);
  assert.equal((await service.list()).length, 0, "changing accounts clears the previous Save target");
});

test("cloud login enables signup, ignores URL sessions and accepts email codes", async () => {
  const elements = new Map();
  const element = id => {
    if(!elements.has(id)) elements.set(id, {
      value: "", hidden: false, textContent: "", handlers: {},
      classList: { toggle(){} },
      setAttribute(name, value){ this[name] = value; },
      addEventListener(name, handler){ this.handlers[name] = handler; },
      checkValidity(){ return true; },
      querySelectorAll(){ return []; },
      replaceChildren(...children){ this.children = children; this.value = children[0]?.value || ""; },
      appendChild(child){ this.children.push(child); },
      showModal(){ this.open = true; },
      focus(){ this.focused = true; }
    });
    return elements.get(id);
  };
  let options;
  let sent;
  let verified;
  let authChanged;
  const client = {
    auth: {
      onAuthStateChange(handler){ authChanged = handler; },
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
    OniwireCloudService: { createCloudService(){ return { async list(){ return []; }, async listFolders(){ return []; } }; } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "scripts", "cloud-ui.js"), "utf8"),
    { window, document, console, setTimeout });
  window.initOniwireCloud({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(options.auth.detectSessionInUrl, false);
  await element("cloudQuickSave").handlers.click();
  assert.equal(element("cloudPanel").open, true);
  assert.equal(element("cloudTitle").textContent, "Sign in");
  assert.equal(element("cloudEmail").focused, true);
  element("cloudEmail").value = "test@example.com";
  element("cloudCode").value = "123456";
  await element("cloudSendCode").handlers.click();
  await element("cloudVerifyCode").handlers.click();
  assert.equal(sent.email, "test@example.com");
  assert.equal(sent.options.shouldCreateUser, true);
  assert.equal(verified.email, "test@example.com");
  assert.equal(verified.token, "123456");
  assert.equal(verified.type, "email");
  authChanged("SIGNED_IN", { user: { id: "user-a", email: "test@example.com" } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(element("cloudSignedOut").hidden, true);
  assert.equal(element("cloudAccountBar").hidden, false);
  assert.equal(element("cloudTitle").textContent, "Save project", "sign-in preserves the requested save flow");
  assert.equal(element("cloudSave").hidden, false);
  assert.equal(element("cloudLoadActions").hidden, true);
  assert.equal(element("cloudMoveToggle").disabled, true, "no destination folders means no move action");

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

test("New and local graph loads update the project title and reset Save, but invalid imports do not", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "oniwire_v0_2_8.html"), "utf8");
  const load = html.match(/function loadGraph\(data\)\{[\s\S]*?\n\}\r?\n\r?\n\r?\n  \/\/ -----------------------------\r?\n  \/\/ Commands/)[0];
  const resetStart = html.indexOf("  function resetGraph(){");
  const resetEnd = html.indexOf("  // ==================== PLAYBACK CONTROL BAR", resetStart);
  const setName = html.match(/function setActiveProjectName\(name\)\{[\s\S]*?\n\}/)[0];
  const label = { textContent: "Previous", title: "Previous" };
  let resets = 0;
  const context = {
    window: { oniwireHasSafeProjectIds: graph => graph.nodes.every(node => /^[\w-]+$/.test(node.id)) },
    cloudProjectUi: { resetSaveTarget(){ resets++; } },
    activeProjectGeneration: 0, activeProjectName: "Previous",
    document: { getElementById(){ return label; } },
    state: { nodes: new Map(), groups: new Map(), wires: [], selectedNodes: new Set() },
    NODE_DEFS: {},
    hydrateCollapsedGroupMembers(){}, applyEditorTransform(){}, render(){},
    evaluateAndRender(){}, renderInspector(){}, toast(){}, addNode(){ return null; }, console
  };
  vm.runInNewContext(setName + "\n" + load + "\n" + html.slice(resetStart, resetEnd), context);
  assert.throws(() => context.loadGraph({ nodes: [{ id: "bad id" }], wires: [] }), /Invalid project identifiers/);
  assert.equal(resets, 0);
  assert.equal(label.textContent, "Previous");
  const name = '<img src=x onerror=alert(1)> A long project name';
  context.loadGraph({ name, nodes: [], wires: [] });
  assert.equal(resets, 1);
  assert.equal(label.textContent, name);
  assert.equal(label.title, name);
  context.resetGraph();
  assert.equal(resets, 2);
  assert.equal(label.textContent, "Untitled");
});

test("local saves and loads name the current project only after success and not after New during a save", async () => {
  const window = {};
  const values = new Map();
  let storageFails = false;
  const document = {
    getElementById(){ return { appendChild(){}, value: "" }; },
    createElement(){ return {}; }
  };
  const localStorage = {
    getItem(key){ return values.get(key) || null; },
    setItem(key, value){ if(storageFails) throw new Error("Storage full"); values.set(key, value); }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "scripts", "utils.js"), "utf8"),
    { window, document, localStorage, console: { error(){} } });
  let name = "Untitled";
  let generation = 0;
  const api = window.createOniwireUtilsApi({
    serializeGraph: () => ({ nodes: [], wires: [] }), loadGraph(){}, toast(){},
    setActiveProjectName(value){ name = value; }, getProjectGeneration: () => generation
  });
  await api.saveNamed("Local scene");
  assert.equal(name, "Local scene");
  name = "Other";
  await api.loadNamed("Local scene");
  assert.equal(name, "Local scene");
  storageFails = true;
  await api.saveNamed("Failed save");
  assert.equal(name, "Local scene");
  storageFails = false;
  const pending = api.saveNamed("Previous canvas");
  generation++;
  name = "Untitled";
  await pending;
  assert.equal(name, "Untitled");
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
