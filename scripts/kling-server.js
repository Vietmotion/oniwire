const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { defaultModel, getModel } = require("./kling-video-models");

const ROOT = path.resolve(__dirname, "..");
const KLING = "https://api-singapore.klingai.com";
const MAX_BODY = 50 * 1024 * 1024;
const MAX_IMAGE = 30 * 1024 * 1024;
const MAX_VIDEO = 30 * 1024 * 1024;
const mimeTypes = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".woff": "font/woff", ".woff2": "font/woff2",
  ".ttf": "font/ttf", ".otf": "font/otf", ".wasm": "application/wasm"
};

function sendJson(res, status, data){
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(data));
}

async function fetchKling(fetchImpl, url, options){
  try {
    return await fetchImpl(url, options);
  }catch(error){
    const rawCode = String(error.cause?.code || error.code || "");
    const code = /^[A-Z0-9_]+$/.test(rawCode) ? ` (${rawCode})` : "";
    throw new Error(`Could not connect to Kling${code}. Check the server's network connection.`);
  }
}

async function readJson(req){
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) throw new Error("Expected application/json.");
  if(Number(req.headers["content-length"]) > MAX_BODY) throw new Error("References exceed the 50 MB request limit.");
  const chunks = [];
  let length = 0;
  for await(const chunk of req){
    length += chunk.length;
    if(length > MAX_BODY) throw new Error("References exceed the 50 MB request limit.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new Error("Invalid JSON request."); }
}

function makeRequest(body){
  if(!body || typeof body.prompt !== "string" || !body.prompt.trim()) throw new Error("Enter a prompt.");
  if(body.prompt.length > 21000) throw new Error("Prompt exceeds the 21,000 character limit.");
  if(!Array.isArray(body.references) || body.references.length > 10) throw new Error("Use at most 10 references.");
  const ids = new Set();
  const contents = [{ type: "prompt", text: body.prompt.trim() }];
  for(const reference of body.references){
    if(!reference || !/^ref(?:[1-9]|10)$/.test(reference.id) || ids.has(reference.id) || typeof reference.url !== "string"){
      throw new Error("Invalid reference image.");
    }
    ids.add(reference.id);
    const url = reference.url.trim();
    if(!/^https:\/\//i.test(url) && !/^[A-Za-z0-9+/]+={0,2}$/.test(url)) throw new Error(`${reference.id}: use a PNG/JPEG upload or a public HTTPS image URL.`);
    if(url.length > Math.ceil(MAX_IMAGE / 3) * 4) throw new Error(`${reference.id}: image exceeds 30 MB.`);
    contents.push({ type: "refer_image", id: reference.id, url });
  }
  if(!["2k", "4k", "8k"].includes(body.resolution)) throw new Error("Invalid resolution.");
  if(!["auto", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"].includes(body.aspectRatio)) throw new Error("Invalid aspect ratio.");
  return { contents, settings: { result_type: "single", n: 1, resolution: body.resolution, aspect_ratio: body.aspectRatio } };
}

function makeVideoRequest(body){
  if(!body || typeof body.prompt !== "string" || !body.prompt.trim()) throw new Error("Enter a prompt.");
  const modelId = body.model === undefined ? defaultModel : body.model;
  const model = getModel(modelId);
  if(!model) throw new Error("Invalid video model.");
  if(body.prompt.length > model.maxPrompt) throw new Error(`Prompt exceeds the ${model.maxPrompt.toLocaleString("en-US")} character limit for ${model.label}.`);
  if(body.firstFrame != null && typeof body.firstFrame !== "string") throw new Error("Invalid first frame.");
  if(!Number.isInteger(body.duration) || body.duration < 3 || body.duration > model.maxDuration || (model.durations && !model.durations.includes(body.duration))){
    throw new Error(model.durations ? `${model.label}: Duration must be 5 or 10 seconds.` : `${model.label}: Duration must be between 3 and ${model.maxDuration} seconds.`);
  }
  if(!model.resolutions.includes(body.resolution)) throw new Error(`Invalid resolution for ${model.label}.`);
  if(!["16:9", "9:16", "1:1"].includes(body.aspectRatio)) throw new Error("Invalid aspect ratio.");
  if(!["native", "off"].includes(body.audio)) throw new Error("Invalid audio option.");
  if(!model.audioSetting && body.audio !== "off") throw new Error(`${model.label} does not expose an audio toggle.`);
  if(modelId === "kling-2.6" && body.audio === "native" && body.resolution !== "1080p") throw new Error("Kling 2.6 native audio requires 1080p.");
  const settings = { duration: body.duration, resolution: body.resolution };
  if(model.audioSetting) settings.audio = body.audio;
  if(modelId === defaultModel) settings.multi_shot = false;
  if(!body.firstFrame){
    settings.aspect_ratio = body.aspectRatio;
    return { endpoint: `/text-to-video/${modelId}`, payload: { prompt: body.prompt.trim(), settings } };
  }
  if(typeof body.firstFrame !== "string" || (!/^https:\/\//i.test(body.firstFrame) && !/^[A-Za-z0-9+/]+={0,2}$/.test(body.firstFrame))){
    throw new Error("First frame must be a PNG/JPEG upload or public HTTPS URL.");
  }
  if(body.firstFrame.length > Math.ceil(MAX_IMAGE / 3) * 4) throw new Error("First frame exceeds 30 MB.");
  return {
    endpoint: `/image-to-video/${modelId}`,
    payload: { contents: [{ type: "prompt", text: body.prompt.trim() }, { type: "first_frame", url: body.firstFrame }], settings }
  };
}

async function readMedia(response, taskId, kind, maxSize){
  if(Number(response.headers.get("content-length")) > maxSize) throw new Error(`Task ${taskId}: generated ${kind} exceeds 30 MB.`);
  if(!response.body) throw new Error(`Task ${taskId}: ${kind} download was empty.`);
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  while(true){
    const { done, value } = await reader.read();
    if(done) break;
    length += value.byteLength;
    if(length > maxSize){
      await reader.cancel();
      throw new Error(`Task ${taskId}: generated ${kind} exceeds 30 MB.`);
    }
    chunks.push(value);
  }
  if(!length) throw new Error(`Task ${taskId}: ${kind} download was empty.`);
  return Buffer.concat(chunks, length);
}

function createServer({ apiKey = process.env.KLING_API_KEY, fetchImpl = fetch } = {}){
  const server = http.createServer(async (req, res) => {
    try {
      const port = server.address().port;
      const origin = `http://127.0.0.1:${port}`;
      if(req.headers.host !== `127.0.0.1:${port}`) return sendJson(res, 403, { error: "Invalid host. Open the 127.0.0.1 URL printed by the server." });
      const url = new URL(req.url, origin);
      if(url.pathname.startsWith("/api/")){
        if(req.headers["x-oniwire-request"] !== "1" ||
          (req.headers.origin && req.headers.origin !== origin) ||
          (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") ||
          (req.method === "POST" && req.headers.origin !== origin)){
          return sendJson(res, 403, { error: "Invalid request origin." });
        }
        if(req.method === "POST" && url.pathname === "/api/kling/key"){
          let body;
          try { body = await readJson(req); }
          catch(error){ return sendJson(res, 400, { error: error.message }); }
          if(!body || typeof body.key !== "string" || !/^[\x21-\x7e]+$/.test(body.key)){
            return sendJson(res, 400, { error: "Enter the API Key without quotes or whitespace." });
          }
          apiKey = body.key;
          return sendJson(res, 200, { ok: true });
        }
        if(req.method === "GET" && url.pathname === "/api/kling/status"){
          return sendJson(res, 200, { service: "oniwire-kling" });
        }
        const requestKey = req.headers["x-oniwire-kling-key"] === undefined ? apiKey : req.headers["x-oniwire-kling-key"];
        if(!requestKey) return sendJson(res, 503, { error: "KLING_API_KEY is not set on the local server." });
        if(typeof requestKey !== "string" || !/^[\x21-\x7e]+$/.test(requestKey)) return sendJson(res, 400, { error: "Invalid Kling API key format." });
        const headers = { Authorization: `Bearer ${requestKey}`, "Content-Type": "application/json" };
        let endpoint;
        let options;
        if(req.method === "POST" && url.pathname === "/api/kling/generate"){
          let payload;
          try { payload = makeRequest(await readJson(req)); }
          catch(error){ return sendJson(res, 400, { error: error.message }); }
          endpoint = "/image-generation/kling-4.0";
          options = { method: "POST", headers, body: JSON.stringify(payload) };
        }else if(req.method === "POST" && url.pathname === "/api/kling/generate-video"){
          let request;
          try { request = makeVideoRequest(await readJson(req)); }
          catch(error){ return sendJson(res, 400, { error: error.message, rejected: true }); }
          endpoint = request.endpoint;
          options = { method: "POST", headers, body: JSON.stringify(request.payload) };
        }else if(req.method === "GET" && /^\/api\/kling\/(?:video\/)?tasks\/[A-Za-z0-9_-]+$/.test(url.pathname)){
          endpoint = `/tasks?task_ids=${encodeURIComponent(url.pathname.split("/").pop())}`;
          options = { headers };
        }else{
          return sendJson(res, 404, { error: "Unknown API endpoint." });
        }
        const response = await fetchKling(fetchImpl, KLING + endpoint, { ...options, redirect: "error", signal: AbortSignal.timeout(30000) });
        let result;
        try { result = await response.json(); }
        catch { throw new Error(`Kling returned an invalid response (HTTP ${response.status}).`); }
        if(!response.ok || result.code !== 0){
          const rejected = response.ok || (response.status >= 400 && response.status < 500);
          return sendJson(res, 502, { error: `Kling error: ${result.message || `HTTP ${response.status}`}`, rejected });
        }
        if(req.method === "POST"){
          if(!result.data?.id) throw new Error("Kling did not return a task ID.");
          return sendJson(res, 200, { id: result.data.id, status: result.data.status });
        }
        const taskId = url.pathname.split("/").pop();
        const task = Array.isArray(result.data) ? result.data.find(item => String(item.id) === taskId) : null;
        if(!task) throw new Error(`Kling did not return task ${taskId}.`);
        if(task.status === "failed") return sendJson(res, 200, { status: "failed", error: task.message || "Kling task failed." });
        if(task.status !== "succeeded") return sendJson(res, 200, { status: task.status });
        const kind = url.pathname.startsWith("/api/kling/video/") ? "video" : "image";
        const media = task.outputs?.find(item => item.type === kind && item.url);
        if(!media) throw new Error(`Task ${taskId} succeeded but returned no ${kind}.`);
        const mediaUrl = new URL(media.url);
        if(mediaUrl.protocol !== "https:" || !/(^|\.)(klingai\.com|inkwai\.com|kwaicdn\.com)$/i.test(mediaUrl.hostname)){
          throw new Error(`Task ${taskId} returned an untrusted ${kind} host.`);
        }
        const mediaResponse = await fetchKling(fetchImpl, mediaUrl.href, { redirect: "error", signal: AbortSignal.timeout(30000) });
        if(!mediaResponse.ok) throw new Error(`Task ${taskId}: ${kind} download failed (HTTP ${mediaResponse.status}).`);
        const mime = (mediaResponse.headers.get("content-type") || "").split(";")[0].toLowerCase();
        const formats = kind === "image" ? ["image/png", "image/jpeg", "image/webp"] : ["video/mp4"];
        if(!formats.includes(mime)) throw new Error(`Task ${taskId}: unsupported ${kind} format ${mime || "(missing)"}.`);
        const bytes = await readMedia(mediaResponse, taskId, kind, kind === "image" ? MAX_IMAGE : MAX_VIDEO);
        return sendJson(res, 200, { status: "succeeded", [kind]: `data:${mime};base64,${bytes.toString("base64")}` });
      }

      if(req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "Method not allowed." });
      const pathname = url.pathname === "/" ? "/oniwire_v0_2_8.html" : decodeURIComponent(url.pathname);
      if(!/^\/(?:oniwire_v0_2_8\.html|logo\.html|kling-setup\.html|styles\.css|favicon\.svg|(?:scripts|vendor|img)\/)/.test(pathname)){
        return sendJson(res, 404, { error: "File not found." });
      }
      const file = path.resolve(ROOT, "." + pathname);
      if(!file.startsWith(ROOT + path.sep) || !mimeTypes[path.extname(file).toLowerCase()]) return sendJson(res, 404, { error: "File not found." });
      let bytes;
      try { bytes = await fs.readFile(file); }
      catch(error){
        if(error.code === "ENOENT" || error.code === "EISDIR") return sendJson(res, 404, { error: "File not found." });
        throw error;
      }
      res.writeHead(200, { "Content-Type": mimeTypes[path.extname(file).toLowerCase()], "X-Content-Type-Options": "nosniff" });
      res.end(req.method === "HEAD" ? undefined : bytes);
    }catch(error){
      console.error("Kling server:", error.message);
      if(!res.headersSent) sendJson(res, 502, { error: error.message });
      else res.end();
    }
  });
  return server;
}

if(require.main === module){
  const port = Number(process.env.PORT || 8000);
  if(!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT.");
  createServer().listen(port, "127.0.0.1", () => {
    console.log(`Oniwire: http://127.0.0.1:${port}/`);
    console.log("Add your Kling API key in a Generate Image or Generate Video node.");
  });
}

module.exports = { createServer, makeRequest, makeVideoRequest };
