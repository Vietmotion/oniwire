window.createOniwirePackageIntegration = function createOniwirePackageIntegration(deps){
  const { state, defs, getInputs, getOutputs, serializeGraph, pushHistory,
    render, renderInspector, evaluateAndRender, markNodeOutput, toast, outputParams, canvasSize, runWithCanvas } = deps;
  const excluded = new Set(["Output", "Package", "Group", "GenerateImage", "GenerateVideo", "PackageInput", "PackageOutput"]);
  const isSupported = type => Boolean(defs[type] && !excluded.has(type));
  let browserStore = null;
  let folderStore = null;
  let lastCacheError = "";
  const cacheWrites = new Set();
  const ineligibleWarnings = new Set();
  const imageHashes = new WeakMap();

  function report(error){
    const message = String(error?.message || error);
    console.error("Package:", error);
    toast(`Package: ${message}`);
  }

  function updateGraph(graph, selection, replaceId = null){
    const oldNodes = state.nodes;
    const oldGroups = state.groups;
    state.nodes = new Map(graph.nodes.map(node => [String(node.id),
      String(node.id) === String(replaceId) ? node : (oldNodes.get(String(node.id)) || node)]));
    state.groups = new Map((graph.groups || []).map(group => [String(group.id), oldGroups.get(String(group.id)) || group]));
    state.wires = graph.wires;
    state.selectedNodes = new Set(selection);
    state.selected = selection[selection.length - 1] || null;
    render();
    renderInspector();
    evaluateAndRender();
  }

  function packSelection(position){
    try{
      const ids = state.selectedNodes.size ? [...state.selectedNodes] : (state.selected ? [state.selected] : []);
      if(!ids.length) throw new Error("Select nodes to Pack.");
      const nodes = ids.map(id => state.nodes.get(String(id)));
      const unsupported = [...new Set(nodes.filter(n => !n || !isSupported(n.type)).map(n => n?.type || "unknown"))];
      if(unsupported.length) throw new Error(`Unsupported Package nodes: ${unsupported.join(", ")}.`);
      if(nodes.some(node => node.bypassed)) throw new Error("Enable bypassed nodes before packing.");
      if([...state.groups.values()].some(group => group.bypassed && group.memberIds?.some(id => ids.includes(String(id))))){
        throw new Error("Enable bypassed groups before packing.");
      }
      const id = String(state.nextId);
      const graph = window.oniwirePackageGraph.pack(serializeGraph(), ids, id, {
        getOutputs: node => getOutputs(node, defs[node.type]),
        singleOutput: true
      });
      if(position){
        const node = graph.nodes.find(item => String(item.id) === id);
        node.pos = { ...position };
        node.params.origin = { ...position };
      }
      pushHistory();
      state.nextId++;
      updateGraph(graph, [id]);
      toast("Packed. Use View Package to edit; Unpack restores the nodes.");
      return true;
    }catch(error){ report(error); return false; }
  }

  function unpackSelection(){
    try{
      const node = state.nodes.get(String(state.selected));
      if(!node || node.type !== "Package") throw new Error("Select a Package to Unpack.");
      const graph = window.oniwirePackageGraph.unpack(serializeGraph(), node.id);
      const ids = node.params.graph.nodes.map(item => String(item.id));
      pushHistory();
      updateGraph(graph, ids);
      toast("Package unpacked.");
    }catch(error){ report(error); }
  }

  function addToPackage(packageId, ids, positions){
    try{
      const nodes = ids.map(id => state.nodes.get(String(id)));
      const unsupported = [...new Set(nodes.filter(n => !n || !isSupported(n.type)).map(n => n?.type || "unknown"))];
      if(unsupported.length) throw new Error(`Unsupported Package nodes: ${unsupported.join(", ")}.`);
      if(nodes.some(node => node.bypassed)) throw new Error("Enable bypassed nodes before adding them.");
      if([...state.groups.values()].some(group => group.bypassed && group.memberIds?.some(id => ids.includes(String(id))))){
        throw new Error("Enable bypassed groups before adding their nodes.");
      }
      const current = serializeGraph();
      if(positions) for(const node of current.nodes){
        const position = positions.get(String(node.id));
        if(position) node.pos = { ...position };
      }
      const graph = window.oniwirePackageGraph.addToPackage(current, packageId, ids, {
        getOutputs: node => getOutputs(node, defs[node.type]),
        singleOutput: true
      });
      if(positions) for(const [id, position] of positions){
        const node = state.nodes.get(String(id));
        if(node) node.pos = { ...position };
      }
      pushHistory();
      updateGraph(graph, [String(packageId)], packageId);
      toast(`Added ${ids.length} node${ids.length === 1 ? "" : "s"} to Package.`);
      return true;
    }catch(error){ report(error); return false; }
  }

  function flattenGraph(graph){
    return window.oniwirePackageGraph.flatten(graph);
  }

  function cacheEligible(node){
    return node.params?.graph?.nodes?.length > 0 &&
      node.params.graph.nodes.every(inner => inner.type === "Ramp") &&
      !(node.params.inputs || []).length;
  }
  function cacheKind(node){
    if(cacheEligible(node)) return { kind: "ramp" };
    const port = window.oniwirePackageLayerCache.eligible(node, state.wires, state.nodes);
    return port ? { kind: "layer", port } : null;
  }

  async function getStore(mode){
    if(mode === "browser"){
      if(!browserStore) browserStore = window.oniwirePackageCache.createBrowserStore();
      return browserStore;
    }
    if(mode === "folder"){
      if(!folderStore) throw new Error("Choose the Package cache folder again for this session.");
      return folderStore;
    }
    return null;
  }

  function cacheWarning(error){
    const msg = String(error?.message || error);
    if(msg !== lastCacheError){
      lastCacheError = msg;
      console.warn("Package cache:", error);
      toast(`Package cache unavailable: ${msg}. Recomputing.`);
    }
  }

  async function cacheKey(node, cacheSpec){
    const graph = node.params.graph;
    const nodes = [];
    for(const inner of graph.nodes){
      let params = inner.params;
      if(inner.type === "Image" && params){
        params = { ...params };
        for(const field of ["src", "imageUrl"]){
          const value = params[field];
          if(typeof value !== "string" || !value) continue;
          if(value.length > window.oniwirePackageLayerCache.maxImageChars) throw new Error("Embedded image exceeds the cache size limit.");
          let memo = imageHashes.get(inner);
          if(!memo){ memo = {}; imageHashes.set(inner, memo); }
          if(!memo[field] || memo[field].value !== value){
            memo[field] = { value, hash: window.oniwirePackageCache.hash(value) };
          }
          params[field] = { sha256: await memo[field].hash };
        }
      }
      nodes.push({ id: inner.id, type: inner.type, name: inner.name, pos: inner.pos,
        params, bypassed: Boolean(inner.bypassed) });
    }
    return window.oniwirePackageCache.hash(JSON.stringify({
      version: "oniwire-static-cache-4",
      graph: {
        nodes,
        wires: graph.wires, groups: graph.groups
      },
      outputs: node.params.outputs,
      outputSize: node.params.outputSize || null,
      cacheSpec, canvas: cacheSpec.kind === "layer" ? canvasSize() : null
    }));
  }

  async function evaluatePackage(node, inputs){
    const data = node.params;
    if(!data || !Array.isArray(data.inputs) || !Array.isArray(data.outputs) ||
       !data.graph || !Array.isArray(data.graph.nodes) ||
       data.graph.nodes.some(inner => !isSupported(inner.type))){
      throw new Error("Invalid or unsupported Package; unpack or restore a valid project.");
    }
    if(new Set(data.outputs.map(binding => binding?.port)).size !== data.outputs.length ||
       data.outputs.some(binding => typeof binding?.port !== "string")){
      throw new Error("Invalid Package output mapping.");
    }
    if(data.outputSize && (!Number.isSafeInteger(data.outputSize.width) || data.outputSize.width < 1 ||
       !Number.isSafeInteger(data.outputSize.height) || data.outputSize.height < 1)){
      throw new Error("Invalid Package output size.");
    }
    let store = null, key = null;
    const cacheEnabled = Boolean(data.cacheMode && data.cacheMode !== "off");
    const cacheSpec = cacheEnabled ? cacheKind(node) : null;
    if(cacheEnabled && !cacheSpec){
      if(!ineligibleWarnings.has(String(node.id))){
        ineligibleWarnings.add(String(node.id));
        toast("Package cache unavailable: check image format/size, inputs, masks and downstream connections; recomputing.");
      }
    }else{
      ineligibleWarnings.delete(String(node.id));
    }
    if(cacheEnabled && cacheSpec){
      try{
        store = await getStore(data.cacheMode);
        key = await cacheKey(node, cacheSpec);
        const blob = await store.get(key);
        if(blob){
          try{
            if(blob.size > 6 * 1024 * 1024) throw new Error("Package cache entry is too large.");
            const entry = JSON.parse(await blob.text());
            if(entry.key !== key || typeof entry.value !== "string" ||
               await window.oniwirePackageCache.hash(entry.value) !== entry.digest) throw new Error("Corrupt Package cache entry.");
            const value = JSON.parse(entry.value);
            if(cacheSpec.kind === "layer"){
              const el = window.oniwirePackageLayerCache.decode(value, document, window.oniwirePackageLayerCache.imageSources(data.graph));
              return { [cacheSpec.port]: markNodeOutput(node, { el }) };
            }
            if(!value || data.outputs.some(binding => !value[binding.port] || !Array.isArray(value[binding.port].stops))){
              throw new Error("Invalid Package cache data.");
            }
            return value;
          }catch(error){
            cacheWarning(error);
          }
        }
      }catch(error){ cacheWarning(error); store = null; }
    }
    const values = await window.oniwirePackageEvaluate.evaluate(data.graph, {
      bindings: data.inputs,
      getInputPorts: inner => getInputs(inner, defs[inner.type]),
      getOutputPorts: inner => getOutputs(inner, defs[inner.type]),
      runNode: async (inner, innerInputs) => {
        const runtimeNode = { ...inner, params: { ...inner.params } };
        const run = () => defs[inner.type].run(runtimeNode, innerInputs);
        const result = runWithCanvas ? runWithCanvas(data.outputSize || null, run) : run();
        return markNodeOutput(runtimeNode, await result);
      }
    }, inputs);
    const outputs = {};
    for(const binding of data.outputs){
      const map = values.get(String(binding.from?.nodeId));
      if(!map || !Object.prototype.hasOwnProperty.call(map, binding.from.port)) throw new Error("Invalid Package output mapping.");
      const value = map[binding.from.port];
      if(data.outputSize && value?.el){
        const wrap = document.createElement("div");
        wrap.style.position = "absolute";
        wrap.style.left = "0";
        wrap.style.top = "0";
        wrap.style.width = `${data.outputSize.width}px`;
        wrap.style.height = `${data.outputSize.height}px`;
        wrap.style.overflow = "hidden";
        wrap.style.isolation = "isolate";
        wrap.dataset.maskMetaMode = "raster";
        wrap.dataset.packageCanvas = "true";
        wrap.appendChild(value.el);
        outputs[binding.port] = { ...value, el: wrap };
      }else{
        outputs[binding.port] = value;
      }
    }
    if(store && key && !cacheWrites.has(key)){
      cacheWrites.add(key);
      try{
        const currentSpec = cacheKind(node);
        if(JSON.stringify(currentSpec) === JSON.stringify(cacheSpec) && await cacheKey(node, cacheSpec) === key){
          if(cacheSpec.kind === "layer" && (!outputs[cacheSpec.port] ||
             Object.keys(outputs[cacheSpec.port]).some(key => key !== "el"))){
            throw new Error("Layer output has metadata that cannot be cached safely.");
          }
          const value = JSON.stringify(cacheSpec.kind === "layer"
            ? window.oniwirePackageLayerCache.encode(outputs[cacheSpec.port]?.el, window.oniwirePackageLayerCache.imageSources(data.graph))
            : outputs);
          if(value.length > 5 * 1024 * 1024) throw new Error("Package cache entry is too large.");
          const digest = await window.oniwirePackageCache.hash(value);
          await store.put(key, new Blob([JSON.stringify({ key, value, digest })], { type: "application/json" }));
        }
      }catch(error){ cacheWarning(error); }
      finally{ cacheWrites.delete(key); }
    }
    for(const wire of state.wires){
      if(String(wire.from.nodeId) === String(node.id)) markNodeOutput(node, outputs[wire.from.port]);
    }
    return outputs;
  }

  const getCacheStatus = node => {
    const spec = cacheKind(node);
    return spec ? `Cache available for static ${spec.kind}.` :
      "Cache unavailable: only embedded static PNG/JPEG (data URL ≤64 MiB), no connected inputs or masks, and one output to Output, Glow, Clone, ColorCorrect, Transform, Blur or a Composite layer are supported.";
  };
  const chooseCacheFolder = Object.assign(async () => {
    if(!window.showDirectoryPicker) throw new Error("Folder cache requires a supported browser and secure context.");
    folderStore = window.oniwirePackageCache.createStore(await window.showDirectoryPicker({ mode: "readwrite" }));
  }, { checkSelected: () => { if(!folderStore) throw new Error("Choose a cache folder first."); } });
  const openGraphInside = window.createOniwireInsideEditor({
    state, pushHistory, render, renderInspector, evaluateAndRender, toast, outputParams, isSupported,
    canvasSize, getCacheStatus, chooseCacheFolder
  });
  document.getElementById("btnPack")?.addEventListener("click", () => packSelection());
  document.getElementById("btnPackageInside")?.addEventListener("click", openGraphInside);
  document.getElementById("btnUnpack")?.addEventListener("click", unpackSelection);
  return { evaluatePackage, flattenGraph, addToPackage, packSelection, openInside: openGraphInside,
    unpack: unpackSelection, getCacheStatus, chooseCacheFolder };
};
