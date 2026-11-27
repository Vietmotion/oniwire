const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createServer, makeRequest, makeVideoRequest } = require("../scripts/kling-server");
const videoModels = require("../scripts/kling-video-models");

function createGenerateImageDef(getWires, document){
  const window = { createOniwireImageNodeDef: () => ({ defaults: {}, run() {} }) };
  const source = fs.readFileSync(path.join(__dirname, "../scripts/nodes/generate-image.js"), "utf8");
  vm.runInNewContext(source, { window, document });
  return window.createOniwireGenerateImageNodeDef({ getWires });
}

test("reference ports grow and shrink without renumbering connected references", () => {
  let wires = [];
  const def = createGenerateImageDef(() => wires);
  const node = { id: "1" };
  const ports = () => Array.from(def.inputs(node));
  const wire = (port, id = "1") => ({ to: { nodeId: id, port } });

  assert.deepEqual(ports(), ["prompt", "ref1"]);
  wires = [wire("ref1"), wire("ref10", "other")];
  assert.deepEqual(ports(), ["prompt", "ref1", "ref2"]);
  wires.push(wire("ref2"));
  assert.deepEqual(ports(), ["prompt", "ref1", "ref2", "ref3"]);
  wires = [wire("ref2")];
  assert.deepEqual(ports(), ["prompt", "ref1", "ref2", "ref3"]);
  wires = [wire("ref10")];
  assert.equal(ports().length, 11);
  assert.equal(ports().at(-1), "ref10");
  wires = [];
  assert.deepEqual(ports(), ["prompt", "ref1"]);
});

test("wire redraw refreshes changed reference ports in both editor pages", () => {
  for(const file of ["oniwire_v0_2_8.html", "index.html"]){
    const html = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    const source = html.match(/  function requestWireDraw\(\)\{[\s\S]*?\n  \}\r?\n\r?\n  function drawWires\(\)/);
    assert.ok(source, `Missing wire redraw function in ${file}`);
    const node = { id: "1", type: "GenerateImage" };
    const state = { nodes: new Map([[node.id, node]]), wires: [] };
    const def = createGenerateImageDef(() => state.wires);
    const portKey = (id, io, port) => `${id}:${io}:${port}`;
    const portElByKey = new Map([[portKey("1", "in", "ref1"), {}]]);
    const frames = [];
    let renders = 0;
    let draws = 0;
    const context = {
      state, NODE_DEFS: { GenerateImage: def }, portElByKey, portKey,
      getNodeInputPorts: (n, d) => d.inputs(n),
      requestAnimationFrame: callback => frames.push(callback),
      drawWires: () => { draws++; },
      render: () => {
        renders++;
        portElByKey.clear();
        for(const port of def.inputs(node)) portElByKey.set(portKey(node.id, "in", port), {});
        context.requestWireDraw();
      }
    };
    vm.runInNewContext(`let wireDrawQueued = false;\n${source[0].replace(/\n  function drawWires\(\)$/, "")}`, context);
    const redraw = () => {
      context.requestWireDraw();
      while(frames.length) frames.shift()();
    };
    state.wires = [{ to: { nodeId: "1", port: "ref1" } }];
    redraw();
    assert.equal(portElByKey.has(portKey("1", "in", "ref2")), true, file);
    state.wires = [];
    redraw();
    assert.equal(portElByKey.has(portKey("1", "in", "ref2")), false, file);
    assert.equal(renders, 2, file);
    assert.equal(draws, 2, file);
  }
});

test("downloads the original embedded image with its actual format", () => {
  let link;
  const document = {
    createElement(tag){
      assert.equal(tag, "a");
      link = { click(){ this.clicked = true; }, remove(){ this.removed = true; } };
      return link;
    },
    body: { appendChild(child){ assert.equal(child, link); } }
  };
  const def = createGenerateImageDef(() => [], document);
  const node = { params: { src: "data:image/jpeg;base64,aGVsbG8=", fileName: "Kling 123" } };
  def.download(node);
  assert.equal(link.href, node.params.src);
  assert.equal(link.download, "Kling 123.jpg");
  assert.equal(link.clicked, true);
  assert.equal(link.removed, true);
  assert.equal(def.getDownload({ params: { src: "data:image/webp;base64,AA==" } }).fileName, "kling-image.webp");
  assert.equal(def.getDownload({ params: {} }), null);
  assert.throws(() => def.download({ params: {} }), /No generated image/);
});

const requestBody = {
  prompt: "Use @ref1 and @ref2",
  references: [{ id: "ref1", url: "aGVsbG8=" }, { id: "ref2", url: "https://example.com/image.png" }],
  resolution: "2k",
  aspectRatio: "1:1"
};

test("constructs the Kling 4.0 request and rejects invalid references", () => {
  const payload = makeRequest(requestBody);
  assert.deepEqual(payload.contents, [
    { type: "prompt", text: "Use @ref1 and @ref2" },
    { type: "refer_image", id: "ref1", url: "aGVsbG8=" },
    { type: "refer_image", id: "ref2", url: "https://example.com/image.png" }
  ]);
  assert.deepEqual(payload.settings, { result_type: "single", n: 1, resolution: "2k", aspect_ratio: "1:1" });
  assert.throws(() => makeRequest({ ...requestBody, prompt: " " }), /prompt/);
  assert.throws(() => makeRequest({ ...requestBody, references: [requestBody.references[0], requestBody.references[0]] }), /Invalid reference/);
  assert.throws(() => makeRequest({ ...requestBody, references: [{ id: "ref1", url: "http://example.com/x.png" }] }), /HTTPS/);
});

test("local proxy creates and polls a task, embedding the downloaded image", async (t) => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    if(url.endsWith("/image-generation/kling-4.0")){
      return Response.json({ code: 0, data: { id: "123", status: "submitted" } });
    }
    if(url.endsWith("/tasks?task_ids=123")){
      return Response.json({ code: 0, data: [{ id: "123", status: "succeeded", outputs: [{ type: "image", url: "https://h1.inkwai.com/result.png" }] }] });
    }
    return new Response(Buffer.from("image"), { headers: { "content-type": "image/png" } });
  };
  const server = createServer({ apiKey: "test-key", fetchImpl: fakeFetch });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { origin, "x-oniwire-request": "1", "content-type": "application/json" };

  const blocked = await fetch(`${origin}/api/kling/generate`, { method: "POST", headers: { ...headers, origin: "https://evil.example" }, body: JSON.stringify(requestBody) });
  assert.equal(blocked.status, 403);
  assert.equal(calls.length, 0);

  const created = await fetch(`${origin}/api/kling/generate`, { method: "POST", headers, body: JSON.stringify(requestBody) });
  assert.deepEqual(await created.json(), { id: "123", status: "submitted" });
  assert.equal(calls[0].options.headers.Authorization, "Bearer test-key");
  assert.deepEqual(JSON.parse(calls[0].options.body), makeRequest(requestBody));

  const task = await fetch(`${origin}/api/kling/tasks/123`, { headers: { "x-oniwire-request": "1" } });
  assert.deepEqual(await task.json(), { status: "succeeded", image: "data:image/png;base64,aW1hZ2U=" });
  assert.equal(calls[2].options.headers, undefined);
});

test("surfaces API errors and refuses untrusted image hosts", async (t) => {
  const fakeFetch = async (url) => {
    if(url.endsWith("/image-generation/kling-4.0")) return Response.json({ code: 100, message: "No credits" });
    return Response.json({ code: 0, data: [{ id: "123", status: "succeeded", outputs: [{ type: "image", url: "https://attacker.example/file" }] }] });
  };
  const server = createServer({ apiKey: "test-key", fetchImpl: fakeFetch });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { origin, "x-oniwire-request": "1", "content-type": "application/json" };
  const failed = await fetch(`${origin}/api/kling/generate`, { method: "POST", headers, body: JSON.stringify(requestBody) });
  assert.equal(failed.status, 502);
  const failure = await failed.json();
  assert.match(failure.error, /No credits/);
  assert.equal(failure.rejected, true);
  const untrusted = await fetch(`${origin}/api/kling/tasks/123`, { headers });
  assert.equal(untrusted.status, 502);
  assert.match((await untrusted.json()).error, /untrusted image host/);
});

test("reports missing credentials and does not forward cross-origin requests", async (t) => {
  let called = false;
  const server = createServer({ apiKey: "", fetchImpl: async () => { called = true; } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const missing = await fetch(`${origin}/api/kling/generate`, {
    method: "POST",
    headers: { origin, "x-oniwire-request": "1", "content-type": "application/json" },
    body: JSON.stringify(requestBody)
  });
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).error, /KLING_API_KEY/);
  const forged = await fetch(`${origin}/api/kling/tasks/123`, { headers: { origin: "https://evil.example", "x-oniwire-request": "1" } });
  assert.equal(forged.status, 403);
  assert.equal(called, false);
});

test("reports connection failures without exposing credentials", async (t) => {
  const server = createServer({
    apiKey: "test-secret",
    fetchImpl: async () => { throw Object.assign(new Error("test-secret"), { cause: { code: "ECONNRESET" } }); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${origin}/api/kling/tasks/123`, { headers: { "x-oniwire-request": "1" } });
  const body = await response.json();
  assert.match(body.error, /ECONNRESET/);
  assert.doesNotMatch(body.error, /test-secret/);
});

test("sets a key in memory without returning it and rejects cross-origin setup", async (t) => {
  let authorization;
  const server = createServer({
    apiKey: "",
    fetchImpl: async (_url, options) => {
      authorization = options.headers.Authorization;
      return Response.json({ code: 0, data: [{ id: "123", status: "processing" }] });
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { origin, "x-oniwire-request": "1", "content-type": "application/json" };
  const blocked = await fetch(`${origin}/api/kling/key`, { method: "POST", headers: { ...headers, origin: "https://evil.example" }, body: JSON.stringify({ key: "test-secret" }) });
  assert.equal(blocked.status, 403);
  const invalid = await fetch(`${origin}/api/kling/key`, { method: "POST", headers, body: JSON.stringify({ key: "test secret" }) });
  assert.equal(invalid.status, 400);
  const configured = await fetch(`${origin}/api/kling/key`, { method: "POST", headers, body: JSON.stringify({ key: "test-secret" }) });
  assert.deepEqual(await configured.json(), { ok: true });
  const task = await fetch(`${origin}/api/kling/tasks/123`, { headers: { "x-oniwire-request": "1" } });
  assert.deepEqual(await task.json(), { status: "processing" });
  assert.equal(authorization, "Bearer test-secret");
});

test("tab credentials are forwarded per request and never retained by the server", async (t) => {
  const authorizations = [];
  const server = createServer({
    apiKey: "",
    fetchImpl: async (_url, options) => {
      authorizations.push(options.headers.Authorization);
      return Response.json({ code: 0, data: [{ id: "123", status: "processing" }] });
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { origin, "x-oniwire-request": "1" };
  const status = await fetch(`${origin}/api/kling/status`, { headers });
  assert.deepEqual(await status.json(), { service: "oniwire-kling" });
  for(const key of ["tab-one", "tab-two"]){
    const response = await fetch(`${origin}/api/kling/tasks/123`, { headers: { ...headers, "x-oniwire-kling-key": key } });
    assert.equal(response.status, 200);
  }
  assert.deepEqual(authorizations, ["Bearer tab-one", "Bearer tab-two"]);
  const missing = await fetch(`${origin}/api/kling/tasks/123`, { headers });
  assert.equal(missing.status, 503);
  const crossOrigin = await fetch(`${origin}/api/kling/tasks/123`, { headers: { ...headers, origin: "https://evil.example", "x-oniwire-kling-key": "tab-one" } });
  assert.equal(crossOrigin.status, 403);
  assert.equal(authorizations.length, 2);
});

test("tab connection clears credentials on logout and invalidates pending sessions", async () => {
  const listeners = {};
  const input = { value: "", focus() {} };
  const status = { textContent: "" };
  const submit = { disabled: false };
  const form = { addEventListener(_type, callback){ listeners.submit = callback; } };
  const cancel = { addEventListener(_type, callback){ listeners.cancel = callback; } };
  const dialog = {
    open: false, setAttribute() {},
    querySelector(selector){
      return { form, input, '[role="status"]': status, '[type="submit"]': submit, "[data-cancel]": cancel }[selector];
    },
    addEventListener(type, callback){ listeners[type] = callback; },
    showModal(){ this.open = true; },
    close(){ this.open = false; listeners.close(); }
  };
  const window = { addEventListener(type, callback){ listeners[type] = callback; } };
  const document = { createElement: () => dialog, body: { appendChild() {} } };
  const source = fs.readFileSync(path.join(__dirname, "../scripts/kling-connection.js"), "utf8");
  vm.runInNewContext(source, {
    window, document,
    fetch: async () => ({ ok: true, json: async () => ({ service: "oniwire-kling" }) })
  });
  let changes = 0;
  const connection = window.createOniwireKlingConnection({ onChange: () => changes++ });
  assert.throws(() => connection.begin(), /Connect/);
  connection.open();
  input.value = "fake-key";
  await listeners.submit({ preventDefault() {} });
  assert.equal(connection.connected(), true);
  assert.equal(input.value, "");
  const oldSession = connection.begin();
  assert.equal(connection.headers(oldSession)["X-Oniwire-Kling-Key"], "fake-key");
  connection.logout();
  assert.equal(connection.connected(), false);
  assert.throws(() => connection.headers(oldSession), /disconnected/);
  connection.open();
  input.value = "another-key";
  await listeners.submit({ preventDefault() {} });
  assert.throws(() => connection.headers(oldSession), /disconnected/);
  listeners.pagehide();
  assert.equal(connection.connected(), false);
  assert.equal(changes, 4);
});

test("Kling controls require a connected key and download also requires a result", () => {
  for(const file of ["oniwire_v0_2_8.html", "index.html"]){
    const html = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    const source = html.match(/    if\(node\.type === "GenerateVideo"\)\{\s+const generation = videoGeneration\.getState\(node\);[\s\S]*?\n    \}\r?\n\r?\n    const nameInput/);
    assert.ok(source, `Missing Kling inspector controls in ${file}`);
    for(const type of ["GenerateImage", "GenerateVideo"]){
      for(const [connected, hasResult] of [[false, true], [true, false], [true, true]]){
        const generate = {};
        const download = {};
        const context = {
          node: { type, params: {} },
          klingConnection: { connected: () => connected },
          videoGeneration: { getState: () => null },
          imageGenerationStates: { get: () => null },
          def: { getDownload: () => hasResult },
          inspectorBody: {
            querySelector: selector => selector.includes("downloadGenerated") ? download : generate,
            appendChild() {}
          },
          document: { createElement: () => ({ setAttribute(){}, style: {} }) },
          window: { oniwireKlingVideoModels: { getModel: () => ({ audioSetting: true }) } }
        };
        vm.runInNewContext(source[0].replace(/\n\s*const nameInput$/, ""), context);
        assert.equal(generate.disabled, !connected, `${file} ${type} generate`);
        assert.equal(download.disabled, !connected || !hasResult, `${file} ${type} download`);
      }
    }
  }
});

test("builds text and first-frame Kling 3.0 video requests with valid settings", () => {
  const body = { prompt: "A running corgi", firstFrame: "", duration: 5, resolution: "720p", aspectRatio: "16:9", audio: "off" };
  assert.deepEqual(makeVideoRequest(body), {
    endpoint: "/text-to-video/kling-3.0",
    payload: { prompt: body.prompt, settings: { duration: 5, resolution: "720p", audio: "off", multi_shot: false, aspect_ratio: "16:9" } }
  });
  assert.deepEqual(makeVideoRequest({ ...body, firstFrame: "aGVsbG8=", audio: "native" }), {
    endpoint: "/image-to-video/kling-3.0",
    payload: { contents: [{ type: "prompt", text: body.prompt }, { type: "first_frame", url: "aGVsbG8=" }], settings: { duration: 5, resolution: "720p", audio: "native", multi_shot: false } }
  });
  for(const duration of [2, 16, 5.5]) assert.throws(() => makeVideoRequest({ ...body, duration }), /Duration/);
  assert.throws(() => makeVideoRequest({ ...body, firstFrame: "http://example.com/image.jpg" }), /First frame/);
  assert.throws(() => makeVideoRequest({ ...body, firstFrame: 0 }), /first frame/);
  assert.throws(() => makeVideoRequest({ ...body, audio: "original" }), /audio/);
});

test("video models use their documented endpoints and supported settings", () => {
  const body = { prompt: "A running corgi", firstFrame: "", duration: 5, resolution: "720p", aspectRatio: "16:9", audio: "off" };
  for(const model of ["kling-2.6", "kling-4.0-flash", "kling-4.0"]){
    const text = makeVideoRequest({ ...body, model });
    const image = makeVideoRequest({ ...body, model, firstFrame: "aGVsbG8=" });
    assert.equal(text.endpoint, `/text-to-video/${model}`);
    assert.equal(image.endpoint, `/image-to-video/${model}`);
    assert.equal(text.payload.prompt, body.prompt);
    assert.deepEqual(image.payload.contents, [{ type: "prompt", text: body.prompt }, { type: "first_frame", url: "aGVsbG8=" }]);
    assert.equal(text.payload.settings.aspect_ratio, "16:9");
    assert.equal("aspect_ratio" in image.payload.settings, false);
    assert.equal("multi_shot" in text.payload.settings, false);
    assert.equal("audio" in text.payload.settings, model === "kling-2.6");
  }
  assert.equal(makeVideoRequest({ ...body, model: "kling-4.0", duration: 30 }).payload.settings.duration, 30);
  assert.equal(makeVideoRequest({ ...body, model: "kling-4.0-flash", duration: 20 }).payload.settings.duration, 20);
  assert.equal(makeVideoRequest({ ...body, model: "kling-2.6", duration: 10, resolution: "1080p", audio: "native" }).payload.settings.audio, "native");
  assert.throws(() => makeVideoRequest({ ...body, model: "unknown" }), /Invalid video model/);
  assert.throws(() => makeVideoRequest({ ...body, model: "kling-2.6", duration: 6 }), /5 or 10/);
  assert.throws(() => makeVideoRequest({ ...body, model: "kling-2.6", audio: "native" }), /1080p/);
  assert.throws(() => makeVideoRequest({ ...body, model: "kling-4.0-flash", resolution: "1080p" }), /resolution/);
  assert.throws(() => makeVideoRequest({ ...body, model: "kling-4.0-flash", duration: 21 }), /Duration/);
  assert.throws(() => makeVideoRequest({ ...body, model: "kling-4.0", duration: 31 }), /Duration/);
  assert.throws(() => makeVideoRequest({ ...body, model: "kling-4.0", audio: "native" }), /audio toggle/);
});

test("model changes adjust only incompatible settings and expose matching controls", () => {
  const params = { model: "kling-2.6", duration: 15, resolution: "4k", audio: "native" };
  assert.deepEqual(videoModels.adjustForModel(params), ["duration", "resolution", "audio"]);
  assert.deepEqual(params, { model: "kling-2.6", duration: 5, resolution: "720p", audio: "off" });
  params.model = "kling-4.0";
  assert.deepEqual(videoModels.adjustForModel(params), []);

  const window = {
    oniwireKlingVideoModels: videoModels,
    createOniwireImageNodeDef: () => ({ defaults: {}, run() {} })
  };
  const script = fs.readFileSync(path.join(__dirname, "../scripts/nodes/generate-video.js"), "utf8");
  vm.runInNewContext(script, { window });
  const def = window.createOniwireGenerateVideoNodeDef();
  const fields = model => def.inspector({ params: { model } });
  assert.equal(fields(undefined).find(field => field.k === "duration").max, 15);
  assert.deepEqual(Array.from(fields("kling-2.6").find(field => field.k === "duration").options), [5, 10]);
  assert.equal(fields("kling-4.0").find(field => field.k === "duration").max, 30);
  assert.equal(fields("kling-4.0-flash").find(field => field.k === "audio"), undefined);
  assert.deepEqual(Array.from(fields("kling-4.0-flash").find(field => field.k === "resolution").options), ["720p"]);
  const unsupported = fields("unknown").find(field => field.k === "model").options[0];
  assert.equal(unsupported.value, "unknown");
  assert.match(unsupported.label, /Unsupported/);
  assert.equal(videoModels.getModel(null), null);
  assert.equal(videoModels.getModel(["kling-3.0"]), null);
  assert.throws(() => makeVideoRequest({ model: null, prompt: "test" }), /Invalid video model/);
});

test("proxy sends selected video model and rejects invalid settings before reaching Kling", async (t) => {
  const calls = [];
  const server = createServer({ apiKey: "test-key", fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return Response.json({ code: 0, data: { id: "456", status: "submitted" } });
  } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { origin, "x-oniwire-request": "1", "content-type": "application/json" };
  const body = { model: "kling-4.0-flash", prompt: "A running corgi", firstFrame: "", duration: 5, resolution: "720p", aspectRatio: "16:9", audio: "off" };
  const post = input => fetch(`${origin}/api/kling/generate-video`, { method: "POST", headers, body: JSON.stringify(input) });
  const invalid = await post({ ...body, resolution: "4k" });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).rejected, true);
  assert.equal(calls.length, 0);
  assert.equal((await post(body)).status, 200);
  assert.equal(calls[0].url, "https://api-singapore.klingai.com/text-to-video/kling-4.0-flash");
  assert.deepEqual(JSON.parse(calls[0].options.body), makeVideoRequest(body).payload);
});

test("local proxy creates and polls a video task and embeds the original MP4", async (t) => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    if(url.endsWith("/text-to-video/kling-3.0")) return Response.json({ code: 0, data: { id: "456", status: "submitted" } });
    if(url.endsWith("/tasks?task_ids=456")) return Response.json({ code: 0, data: [{ id: "456", status: "succeeded", outputs: [{ type: "video", url: "https://p2-kling.klingai.com/video.mp4" }] }] });
    return new Response(Buffer.from("video"), { headers: { "content-type": "video/mp4" } });
  };
  const server = createServer({ apiKey: "test-key", fetchImpl: fakeFetch });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { origin, "x-oniwire-request": "1", "content-type": "application/json" };
  const body = { prompt: "A running corgi", firstFrame: "", duration: 5, resolution: "720p", aspectRatio: "16:9", audio: "off" };
  const created = await fetch(`${origin}/api/kling/generate-video`, { method: "POST", headers, body: JSON.stringify(body) });
  assert.deepEqual(await created.json(), { id: "456", status: "submitted" });
  const task = await fetch(`${origin}/api/kling/video/tasks/456`, { headers });
  assert.deepEqual(await task.json(), { status: "succeeded", video: "data:video/mp4;base64,dmlkZW8=" });
  assert.equal(calls[2].options.headers, undefined);
});

test("video proxy rejects untrusted output hosts and unexpected content types", async (t) => {
  let outputUrl = "https://attacker.example/file.mp4";
  const fakeFetch = async (url) => {
    if(url.includes("/tasks?")) return Response.json({ code: 0, data: [{ id: "456", status: "succeeded", outputs: [{ type: "video", url: outputUrl }] }] });
    return new Response("wrong", { headers: { "content-type": "text/html" } });
  };
  const server = createServer({ apiKey: "test-key", fetchImpl: fakeFetch });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const getTask = () => fetch(`${origin}/api/kling/video/tasks/456`, { headers: { "x-oniwire-request": "1" } });
  assert.match((await (await getTask()).json()).error, /untrusted video host/);
  outputUrl = "https://p2-kling.klingai.com/file.mp4";
  assert.match((await (await getTask()).json()).error, /unsupported video format/);
});

test("video frames follow timeline and loop for every cloned layer", async () => {
  let source = "data:video/mp4;base64,AAAA";
  let lastVideo;
  const document = {
    createElement(tag){
      if(tag === "video"){
        const listeners = new Map();
        const video = {
          duration: 2, videoWidth: 4, videoHeight: 4, current: 0,
          addEventListener(event, callback){ listeners.set(event, callback); },
          removeEventListener(event){ listeners.delete(event); },
          load(){ if(this.src) queueMicrotask(() => listeners.get("loadeddata")?.()); },
          removeAttribute(){ this.src = ""; },
          get currentTime(){ return this.current; },
          set currentTime(value){ this.current = value; queueMicrotask(() => listeners.get("seeked")?.()); }
        };
        lastVideo = video;
        return video;
      }
      assert.equal(tag, "canvas");
      return {
        getContext(){ return { drawImage(){} }; },
        toDataURL(){ return `frame:${lastVideo.currentTime}`; }
      };
    }
  };
  const window = {};
  const script = fs.readFileSync(path.join(__dirname, "../scripts/nodes/generate-video.js"), "utf8");
  vm.runInNewContext(script, { window, document, setTimeout, clearTimeout });
  const renderer = window.createOniwireVideoFrames(() => source);
  const images = [0, 1].map(() => ({ dataset: { videoNodeId: "5" }, decode: async () => {} }));
  const root = { querySelectorAll: () => images };
  await renderer.render(root, 1.25);
  assert.deepEqual(images.map(image => image.src), ["frame:1.25", "frame:1.25"]);
  await renderer.render(root, 2.5);
  assert.deepEqual(images.map(image => image.src), ["frame:0.5", "frame:0.5"]);
  source = "invalid";
  await assert.rejects(renderer.render(root, 0), /no valid video/);
  source = "data:video/mp4;base64,BBBB";
  await renderer.render(root, 0);
  assert.equal(images[0].src, "frame:0");
});
