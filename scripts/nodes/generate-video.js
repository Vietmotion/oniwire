window.createOniwireGenerateVideoNodeDef = function createOniwireGenerateVideoNodeDef(){
  const image = window.createOniwireImageNodeDef();
  return {
    inputs: ["prompt", "firstFrame"],
    outputs: ["layer"],
    defaults: {
      ...image.defaults, model: "kling-3.0", prompt: "", duration: 5, resolution: "720p",
      aspectRatio: "16:9", audio: "off"
    },
    icon: "🎬",
    run: (node) => {
      if(!node.params?.src) return null;
      const layer = image.run({ ...node, params: { ...node.params, src: "", imageUrl: "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" } });
      const img = layer.el.querySelector("img");
      img.dataset.videoNodeId = String(node.id);
      layer.el.dataset.hasMotion = "true";
      return layer;
    },
    getDownload: (node) => /^data:video\/mp4;base64,/i.test(node.params?.src || "") ? node.params.src : "",
    download: (node) => {
      const src = String(node.params?.src || "");
      if(!/^data:video\/mp4;base64,/i.test(src)) throw new Error("No generated video to download.");
      const link = document.createElement("a");
      link.href = src;
      link.download = `${String(node.params.fileName || "kling-video").replace(/[\\/:*?"<>|]+/g, "_")}.mp4`;
      document.body.appendChild(link);
      try { link.click(); } finally { link.remove(); }
    },
    inspector: (node) => {
      const { models, defaultModel, getModel } = window.oniwireKlingVideoModels;
      const selectedModel = getModel(node.params.model);
      const model = selectedModel || getModel(defaultModel);
      const modelOptions = Object.entries(models).map(([value, info]) => ({ value, label: info.label }));
      if(!selectedModel) modelOptions.unshift({ value: String(node.params.model), label: "Unsupported model - choose another" });
      return [
      { k: "model", type: "select", label: "Model", options: modelOptions },
      { k: "prompt", type: "textarea", label: "Prompt (unless connected)" },
      model.durations
        ? { k: "duration", type: "select", label: "Duration (seconds)", options: model.durations }
        : { k: "duration", type: "range", label: "Duration (seconds)", min: 3, max: model.maxDuration, step: 1 },
      { k: "resolution", type: "select", label: "Resolution", options: model.resolutions },
      { k: "aspectRatio", type: "select", label: "Aspect ratio (text only)", options: ["16:9", "9:16", "1:1"] },
      ...(model.audioSetting ? [{ k: "audio", type: "select", label: "Original video audio", options: ["off", "native"] }] : []),
      { type: "actionButtons", label: "Kling", buttons: [
        { id: "generateVideo", label: "Generate (uses credit)" },
        { id: "downloadGeneratedVideo", label: "Download video" }
      ] },
      { k: "fit", type: "options", label: "Fit", options: ["contain", "cover", { label: "Stretch", value: "fill" }] },
      { k: "width", type: "range", label: "Width", min: 10, max: Math.max(2000, Number(node.params.width) || 0), step: 1 },
      { k: "height", type: "range", label: "Height", min: 10, max: Math.max(2000, Number(node.params.height) || 0), step: 1 },
      { k: "opacity", type: "range", label: "Opacity", min: 0, max: 100, step: 1 },
      { k: "x", type: "range", label: "X", min: 0, max: 1200, step: 1 },
      { k: "y", type: "range", label: "Y", min: 0, max: 1200, step: 1 }
      ];
    }
  };
};

window.createOniwireVideoGeneration = function createOniwireVideoGeneration({ state, findWireToInput, pushHistory, evaluateAndRender, renderInspector, toast, klingConnection }){
  const states = new WeakMap();
  async function generate(node){
    if(states.get(node)?.busy) return;
    const update = (message, busy) => {
      states.set(node, { message, busy });
      if(state.selected === node.id && state.nodes.get(node.id) === node) renderInspector();
    };
    let taskId = "";
    let submitting = false;
    try {
      const session = klingConnection.begin();
      update("Checking inputs...", true);
      const sourceFor = (port) => {
        const wire = findWireToInput(node.id, port);
        if(!wire) return null;
        const source = state.nodes.get(String(wire.from.nodeId));
        if(!source || wire.from.port !== "layer") throw new Error(`${port}: connect directly to a supported node's layer output.`);
        return source;
      };
      const promptSource = sourceFor("prompt");
      if(promptSource && promptSource.type !== "Text") throw new Error("prompt: connect a Text node.");
      const prompt = String(promptSource ? promptSource.params.text : node.params.prompt || "").trim();
      if(!prompt) throw new Error("Enter a prompt or connect a Text node.");
      if(!window.oniwireKlingVideoModels.getModel(node.params.model)) throw new Error("Unsupported video model. Choose a supported model.");
      const frameSource = sourceFor("firstFrame");
      let firstFrame = "";
      if(frameSource){
        if(frameSource.type !== "Image" && frameSource.type !== "GenerateImage") throw new Error("firstFrame: connect an Image or Generate Image node.");
        firstFrame = String(frameSource.params.imageUrl || frameSource.params.src || "").trim();
        if(!firstFrame) throw new Error("firstFrame: the connected node has no image.");
        if(firstFrame.startsWith("data:")){
          const match = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(firstFrame);
          if(!match) throw new Error("firstFrame: Kling accepts PNG or JPEG uploads.");
          const bytes = Math.floor(match[1].length * 3 / 4) - (match[1].endsWith("==") ? 2 : (match[1].endsWith("=") ? 1 : 0));
          if(bytes > 30 * 1024 * 1024) throw new Error("firstFrame: image exceeds 30 MB.");
          const dimensions = await new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
            image.onerror = () => reject(new Error("firstFrame: could not read image."));
            image.src = firstFrame;
          });
          const ratio = dimensions.width / dimensions.height;
          if(dimensions.width < 300 || dimensions.height < 300 || ratio < 0.4 || ratio > 2.5){
            throw new Error("firstFrame: image must be at least 300×300 pixels, with an aspect ratio between 2:5 and 5:2.");
          }
          firstFrame = match[1];
        }else if(!/^https:\/\//i.test(firstFrame)){
          throw new Error("firstFrame: use a public HTTPS image URL or a PNG/JPEG upload.");
        }
      }
      if(state.nodes.get(node.id) !== node) return;
      const api = async (url, options = {}) => {
        let response;
        const headers = { ...options.headers, ...klingConnection.headers(session) };
        try { response = await fetch(url, { ...options, headers }); }
        catch(error){ throw new Error(`Cannot reach the Kling service. Start the local server described in the README. ${error.message}`); }
        let data;
        try { data = await response.json(); }
        catch { throw new Error("The local Kling server returned an invalid response."); }
        if(!response.ok){
          const error = new Error(data.error || `Server error (HTTP ${response.status}).`);
          error.rejected = data.rejected === true;
          throw error;
        }
        return data;
      };
      update("Submitting to Kling...", true);
      submitting = true;
      const created = await api("/api/kling/generate-video", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: node.params.model, prompt, firstFrame, duration: Number(node.params.duration), resolution: node.params.resolution, aspectRatio: node.params.aspectRatio, audio: node.params.audio })
      });
      taskId = String(created.id || "");
      if(!taskId) throw new Error("Kling did not return a task ID.");
      update(`Generating... Task ${taskId}`, true);
      const deadline = Date.now() + 15 * 60 * 1000;
      while(Date.now() < deadline){
        await new Promise(resolve => setTimeout(resolve, 3000));
        const result = await api(`/api/kling/video/tasks/${encodeURIComponent(taskId)}`);
        if(result.status === "failed") throw new Error(result.error || "Kling task failed.");
        if(result.status === "succeeded"){
          if(!/^data:video\/mp4;base64,/i.test(result.video || "")) throw new Error("Kling returned an invalid video.");
          if(state.nodes.get(node.id) !== node) return;
          pushHistory();
          node.params.src = result.video;
          node.params.imageUrl = "";
          node.params.fileName = `Kling ${taskId}`;
          update("Done. Save the project and download the original video. Graph playback/export is silent.", false);
          evaluateAndRender();
          return;
        }
        if(result.status !== "submitted" && result.status !== "processing") throw new Error(`Unknown Kling task status: ${result.status}`);
      }
      throw new Error("Timed out while waiting for Kling. Check the task before generating again.");
    }catch(error){
      console.error("Video generation failed:", error);
      const warning = taskId ? ` (Task ${taskId})` : (submitting && !error.rejected ? " Submission may have reached Kling; check your tasks before retrying." : "");
      update(`${error.message}${warning}`, false);
      toast("Video generation failed. See the inspector.");
    }
  }
  return { generate, getState: node => states.get(node) };
};

window.createOniwireVideoFrames = function createOniwireVideoFrames(getSource){
  const cache = new Map();
  let queue = Promise.resolve();
  const waitFor = (media, event) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`Video ${event} timed out.`)), 15000);
    const success = () => finish();
    const failure = () => finish(new Error("Could not decode generated video."));
    function finish(error){
      clearTimeout(timer);
      media.removeEventListener(event, success);
      media.removeEventListener("error", failure);
      if(error) reject(error); else resolve();
    }
    media.addEventListener(event, success, { once: true });
    media.addEventListener("error", failure, { once: true });
  });
  async function render(root, time){
    const images = Array.from(root.querySelectorAll("img[data-video-node-id]"));
    const ids = new Set(images.map(image => image.dataset.videoNodeId));
    for(const [id, entry] of cache){
      if(!ids.has(id) || getSource(id) !== entry.src){
        entry.video.removeAttribute("src");
        entry.video.load();
        cache.delete(id);
      }
    }
    for(const id of ids){
      const src = getSource(id);
      if(!/^data:video\/mp4;base64,/i.test(src || "")) throw new Error(`Video node ${id} has no valid video.`);
      let entry = cache.get(id);
      if(!entry){
        const video = document.createElement("video");
        video.preload = "auto";
        video.muted = true;
        const ready = waitFor(video, "loadeddata");
        video.src = src;
        video.load();
        entry = { src, video, ready, canvas: document.createElement("canvas") };
        cache.set(id, entry);
      }
      await entry.ready;
      const video = entry.video;
      if(!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight) throw new Error(`Video node ${id} has invalid metadata.`);
      const target = Math.min(Math.max(0, time % video.duration), Math.max(0, video.duration - 0.001));
      if(Math.abs(video.currentTime - target) > 0.001){
        const seeked = waitFor(video, "seeked");
        video.currentTime = target;
        await seeked;
      }
      const canvas = entry.canvas;
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if(!ctx) throw new Error("Could not create video frame canvas.");
      ctx.drawImage(video, 0, 0);
      const frame = canvas.toDataURL("image/png");
      await Promise.all(images.filter(image => image.dataset.videoNodeId === id).map(async image => {
        image.src = frame;
        await image.decode();
      }));
    }
  }
  return {
    render(root, time){
      const next = queue.then(() => render(root, time));
      queue = next.catch(() => {});
      return next;
    }
  };
};
