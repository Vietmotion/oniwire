window.createOniwirePackageIntegration = function createOniwirePackageIntegration(deps){
  const { state, defs, getInputs, getOutputs, serializeGraph, pushHistory,
    render, renderInspector, evaluateAndRender, markNodeOutput, toast, outputParams, canvasSize, runWithCanvas } = deps;
  const excluded = new Set(["Output", "Package", "Group", "GenerateImage", "GenerateVideo", "PackageInput", "PackageOutput"]);
  const isSupported = type => Boolean(defs[type] && !excluded.has(type));
  let browserStore = null;
  const folderStores = new WeakMap();
  const folderStatus = new WeakMap();
  let lastCacheError = "";
  let lastMemoryError = "";
  const cacheWrites = new WeakMap();
  const stageWrites = new WeakMap();
  const ineligibleWarnings = new Set();
  const imageHashes = new WeakMap();
  const memoryEntries = new Map();
  const memoryTypes = new Set(["Color", "Image", "Transform", "ColorCorrect", "Grade", "Hue", "Curves", "Stylize"]);
  const colorTypes = new Set(["ColorCorrect", "Grade", "Hue", "Curves"]);
  const stageLimit = 128 * 1024 * 1024;
  const memoryLimit = 32 * 1024 * 1024;
  const memoryEntryLimit = 4;
  let memoryBytes = 0;

  function startCacheWrite(writes, store, key){
    let keys = writes.get(store);
    if(!keys){ keys = new Set(); writes.set(store, keys); }
    if(keys.has(key)) return false;
    keys.add(key);
    return true;
  }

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

  async function getStore(mode, owner){
    if(mode === "browser"){
      if(!browserStore) browserStore = window.oniwirePackageCache.createBrowserStore();
      return browserStore;
    }
    if(mode === "folder"){
      const selected = folderStores.get(owner);
      if(!selected) throw new Error("Choose the Package cache folder again for this session.");
      return selected.store;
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
    const images = [];
    const nodes = graph.nodes.map((inner, index) => {
      let params = inner.params;
      if(inner.type === "Image" && params){
        params = { ...params };
        for(const field of ["src", "imageUrl"]){
          const value = params[field];
          if(typeof value !== "string" || !value) continue;
          if(value.length > window.oniwirePackageLayerCache.maxImageChars) throw new Error("Embedded image exceeds the cache size limit.");
          images.push({ inner, index, field, value });
          params[field] = null;
        }
      }
      return { id: inner.id, type: inner.type, name: inner.name,
        ...(["memory", "color-stage"].includes(cacheSpec.kind) ? {} : { pos: inner.pos }),
        params, bypassed: Boolean(inner.bypassed) };
    });
    const snapshot = structuredClone({
      version: "oniwire-static-cache-4",
      graph: {
        nodes,
        wires: graph.wires, groups: graph.groups
      },
      outputs: node.params.outputs,
      outputSize: node.params.outputSize || null,
      cacheSpec, canvas: cacheSpec.kind === "ramp" ? null : canvasSize()
    });
    for(const { inner, index, field, value } of images){
      let memo = imageHashes.get(inner);
      if(!memo){ memo = {}; imageHashes.set(inner, memo); }
      if(!memo[field] || memo[field].value !== value){
        memo[field] = { value, hash: window.oniwirePackageCache.hash(value) };
      }
      snapshot.graph.nodes[index].params[field] = { sha256: await memo[field].hash };
    }
    return window.oniwirePackageCache.hash(JSON.stringify(snapshot));
  }

  function memoryWarning(error){
    const message = String(error?.message || error);
    if(message === lastMemoryError) return;
    lastMemoryError = message;
    console.warn("Package RAM cache:", error);
    toast(`Package RAM cache unavailable: ${message}. Recomputing.`);
  }

  function memoryEligible(node){
    const data = node.params || {};
    return typeof deps.cloneCachedLayer === "function" && typeof deps.cachedLayerBytes === "function" &&
      Array.isArray(data.graph?.nodes) && data.graph.nodes.length > 0 && Array.isArray(data.graph.wires) &&
      Array.isArray(data.inputs) && !data.inputs.length && Array.isArray(data.outputs) && data.outputs.length === 1 &&
      !state.wires.some(wire => String(wire.to.nodeId) === String(node.id)) &&
      !(data.graph.groups || []).some(group => group.bypassed) &&
      !data.graph.wires.some(wire => wire.to?.port === "mask") &&
      data.graph.nodes.every(inner => memoryTypes.has(inner.type) && !inner.bypassed &&
        (inner.type !== "Image" || window.oniwirePackageLayerCache.staticImage(
          String(inner.params?.imageUrl || "").trim() || String(inner.params?.src || "").trim())) &&
        (inner.type !== "Stylize" || !["brutal", "brutalism"].includes(String(inner.params?.preset || "").toLowerCase())) &&
        (inner.type !== "Stylize" || String(inner.params?.lookupPreset || "").toLowerCase() !== "brutalism"));
  }

  function colorStage(node, id){
    const data = node.params;
    const graph = data?.graph;
    if(!Array.isArray(graph?.nodes) || !Array.isArray(graph.wires) ||
       !Array.isArray(data.inputs) || data.inputs.length ||
       state.wires.some(wire => String(wire.to.nodeId) === String(node.id)) ||
       (graph.groups || []).some(group => group.bypassed)) return null;
    const byId = new Map(graph.nodes.map(inner => [String(inner.id), inner]));
    const target = byId.get(String(id));
    if(!target || !colorTypes.has(target.type)) return null;
    const terminal = (data.outputs || []).some(binding => String(binding.from?.nodeId) === String(id)) ||
      graph.wires.some(wire => String(wire.from.nodeId) === String(id) &&
        !colorTypes.has(byId.get(String(wire.to.nodeId))?.type));
    if(!terminal) return null;
    const ancestors = new Set(), pending = [String(id)];
    while(pending.length){
      const current = pending.pop();
      if(ancestors.has(current)) continue;
      const inner = byId.get(current);
      if(!inner || !memoryTypes.has(inner.type) || inner.bypassed ||
         (inner.type === "Image" && !window.oniwirePackageLayerCache.staticImage(
           String(inner.params?.imageUrl || "").trim() || String(inner.params?.src || "").trim())) ||
         (inner.type === "Stylize" && (["brutal", "brutalism"].includes(String(inner.params?.preset || "").toLowerCase()) ||
           String(inner.params?.lookupPreset || "").toLowerCase() === "brutalism"))) return null;
      ancestors.add(current);
      for(const wire of graph.wires){
        if(String(wire.to.nodeId) !== current) continue;
        if(wire.to.port === "mask") return null;
        pending.push(String(wire.from.nodeId));
      }
    }
    return { ...node, params: {
      graph: { nodes: graph.nodes.filter(inner => ancestors.has(String(inner.id))),
        wires: graph.wires.filter(wire => ancestors.has(String(wire.to.nodeId))), groups: [] },
      outputs: [{ port: "layer", from: { nodeId: String(id), port: "layer" } }],
      outputSize: data.outputSize || null
    } };
  }

  function setFolderStatus(node, message){
    folderStatus.set(node, message);
    if(String(state.selected) === String(node.id)){
      const status = document.querySelector?.(".packageInspector .packageGraphStatus");
      if(status) status.textContent = getCacheStatus(node);
    }
  }

  async function readColorStage(store, stage, node, id){
    const key = await cacheKey(stage, { kind: "color-stage" });
    const blob = await store.get(key);
    if(!blob) return null;
    if(blob.size > stageLimit) throw new Error("Package color cache entry is too large.");
    const prefix = await blob.slice(0, 1024).text();
    const newline = prefix.indexOf("\n");
    if(newline < 0) throw new Error("Invalid Package color cache header.");
    const header = JSON.parse(prefix.slice(0, newline));
    if(header.format !== "oniwire-color-stage-1" || header.key !== key ||
       typeof header.digest !== "string" || !Number.isSafeInteger(header.width) ||
       !Number.isSafeInteger(header.height) || header.width < 1 || header.height < 1 ||
       header.width * header.height > 16 * 1024 * 1024){
      throw new Error("Invalid Package color cache metadata.");
    }
    const png = blob.slice(newline + 1, blob.size, "image/png");
    if(await window.oniwirePackageCache.hash(await png.arrayBuffer()) !== header.digest){
      throw new Error("Corrupt Package color cache entry.");
    }
    const value = await deps.decodeColorStage(png, header.width, header.height);
    const selected = folderStores.get(node);
    if(selected?.store === store) setFolderStatus(node, `Loaded static color cache (${id}) from ${selected.name}.`);
    return markNodeOutput({ id }, value);
  }

  async function writeColorStage(store, stage, owner, id, result){
    if(!result?.el || !deps.cachedLayerBytes(result.el)) return;
    const key = await cacheKey(stage, { kind: "color-stage" });
    if(!startCacheWrite(stageWrites, store, key)) return;
    try{
      const encoded = await deps.encodeColorStage(result.el);
      if(!encoded) return;
      const { png, width, height } = encoded;
      if(png.size > stageLimit - 1024) throw new Error("Package color cache entry is too large.");
      const digest = await window.oniwirePackageCache.hash(await png.arrayBuffer());
      const current = colorStage(owner, id);
      if(folderStores.get(owner)?.store !== store || !current ||
         await cacheKey(current, { kind: "color-stage" }) !== key) return;
      const header = JSON.stringify({ format: "oniwire-color-stage-1", key, digest, width, height });
      await store.put(key, new Blob([header + "\n", png], { type: "application/octet-stream" }));
      const selected = folderStores.get(owner);
      if(selected?.store === store) setFolderStatus(owner, `Saved static color cache (${id}) in ${selected.name}.`);
    }finally{
      stageWrites.get(store).delete(key);
    }
  }

  function removeMemory(id, entry = memoryEntries.get(id)){
    if(!entry || memoryEntries.get(id) !== entry) return;
    memoryEntries.delete(id);
    memoryBytes -= entry.bytes || 0;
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
    const persistentSpec = data.cacheMode && data.cacheMode !== "off" ? cacheKind(node) : null;
    if(!memoryEligible(node) || persistentSpec){
      removeMemory(String(node.id));
      if(data.cacheMode === "folder" && data.graph.nodes.some(inner => colorStage(node, inner.id))){
        try{ return computePackage({ ...node, params: structuredClone(data) }, inputs, true, node); }
        catch(error){ cacheWarning(error); return computePackage(node, inputs, false, node, false); }
      }
      return computePackage(node, inputs);
    }

    const id = String(node.id);
    const spec = { kind: "memory" };
    let key;
    try{ key = await cacheKey(node, spec); }
    catch(error){ memoryWarning(error); return computePackage(node, inputs, false, node, false); }
    let entry = memoryEntries.get(id);
    let owner = false;
    if(entry?.key === key){
      memoryEntries.delete(id);
      memoryEntries.set(id, entry);
    }else{
      removeMemory(id);
      while(memoryEntries.size >= memoryEntryLimit) removeMemory(memoryEntries.keys().next().value);
      let snapshot;
      try{ snapshot = { ...node, params: structuredClone(data) }; }
      catch(error){ memoryWarning(error); return computePackage(node, inputs, false, node, false); }
      entry = { key, bytes: 0, port: snapshot.params.outputs[0].port };
      owner = true;
      memoryEntries.set(id, entry);
      entry.promise = (async () => {
        let snapshotKey;
        try{ snapshotKey = await cacheKey(snapshot, spec); }
        catch(error){ memoryWarning(error); removeMemory(id, entry); return { output: await computePackage(snapshot, inputs, true, node), retained: false }; }
        if(snapshotKey !== key){
          removeMemory(id, entry);
          return { output: await computePackage(snapshot, inputs, true, node), retained: false };
        }
        const output = await computePackage(snapshot, inputs, true, node);
        const value = output[entry.port];
        let bytes = 0, currentKey = null;
        try{
          bytes = value && Object.keys(value).length === 1 && value.el ? deps.cachedLayerBytes(value.el) : 0;
          if(Number.isFinite(bytes) && bytes > 0 && bytes <= memoryLimit && memoryEntries.get(id) === entry){
            currentKey = await cacheKey(node, spec);
          }
        }catch(error){ memoryWarning(error); }
        if(!Number.isFinite(bytes) || bytes <= 0 || bytes > memoryLimit ||
           memoryEntries.get(id) !== entry || currentKey !== key){
          removeMemory(id, entry);
          return { output, retained: false };
        }
        while(memoryEntries.size > 1 && memoryBytes + bytes > memoryLimit){
          const oldest = [...memoryEntries.keys()].find(item => item !== id);
          removeMemory(oldest);
        }
        if(memoryEntries.get(id) !== entry) return { output, retained: false };
        entry.bytes = bytes;
        memoryBytes += bytes;
        return { output, retained: true };
      })();
    }
    try{
      const result = await entry.promise;
      if(!result.retained) return owner ? result.output : computePackage(node, inputs, true, node);
      const port = entry.port;
      try{
        return { [port]: { ...result.output[port], el: deps.cloneCachedLayer(result.output[port].el) } };
      }catch(error){
        removeMemory(id, entry);
        memoryWarning(error);
        return computePackage(node, inputs, true, node);
      }
    }catch(error){
      removeMemory(id, entry);
      throw error;
    }
  }

  async function computePackage(node, inputs, fullQuality = false, owner = node, allowStages = true){
    const data = node.params;
    let store = null, key = null;
    const cacheEnabled = Boolean(data.cacheMode && data.cacheMode !== "off");
    const cacheSpec = cacheEnabled ? cacheKind(node) : null;
    let stageStore = null;
    const stageReadFailures = new Set();
    const hasStages = allowStages && data.cacheMode === "folder" && typeof deps.encodeColorStage === "function" &&
      typeof deps.decodeColorStage === "function" && data.graph.nodes.some(inner => colorStage(node, inner.id));
    if(hasStages){
      try{ stageStore = await getStore("folder", owner); }
      catch(error){ cacheWarning(error); setFolderStatus(owner, "Select a cache folder to save or load static color stages."); }
    }
    if(cacheEnabled && !cacheSpec && !hasStages){
      if(!ineligibleWarnings.has(String(node.id))){
        ineligibleWarnings.add(String(node.id));
        toast("Package disk cache unavailable for this graph; using RAM cache when safe, otherwise recomputing.");
      }
    }else{
      ineligibleWarnings.delete(String(node.id));
    }
    if(cacheEnabled && cacheSpec){
      try{
        store = await getStore(data.cacheMode, owner);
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
              const selected = folderStores.get(owner);
              if(selected?.store === store) setFolderStatus(owner, `Loaded static layer cache from ${selected.name}.`);
              return { [cacheSpec.port]: markNodeOutput(node, { el }) };
            }
            if(!value || data.outputs.some(binding => !value[binding.port] || !Array.isArray(value[binding.port].stops))){
              throw new Error("Invalid Package cache data.");
            }
            const selected = folderStores.get(owner);
            if(selected?.store === store) setFolderStatus(owner, `Loaded Ramp cache from ${selected.name}.`);
            return value;
          }catch(error){
            cacheWarning(error);
            if(data.cacheMode === "folder"){
              setFolderStatus(owner, `Could not load cache: ${error.message}. Remove the corrupt cache file to rebuild.`);
              store = null;
            }
          }
        }
      }catch(error){ cacheWarning(error); store = null; }
    }
    const values = await window.oniwirePackageEvaluate.evaluate(data.graph, {
      bindings: data.inputs,
      ...(stageStore ? {
        targetIds: data.outputs.map(binding => binding.from?.nodeId),
        readNode: async inner => {
          const stage = colorStage(node, inner.id);
          if(!stage) return null;
          try{ return await readColorStage(stageStore, stage, owner, inner.id); }
          catch(error){
            stageReadFailures.add(String(inner.id));
            cacheWarning(error);
            setFolderStatus(owner, `Could not load static color cache: ${error.message}`);
            return null;
          }
        }
      } : {}),
      getInputPorts: inner => getInputs(inner, defs[inner.type]),
      getOutputPorts: inner => getOutputs(inner, defs[inner.type]),
      runNode: async (inner, innerInputs) => {
        const runtimeNode = { ...inner, params: { ...inner.params } };
        const run = () => defs[inner.type].run(runtimeNode, innerInputs);
        const result = runWithCanvas ? runWithCanvas(data.outputSize || null, run, fullQuality) : run();
        const output = markNodeOutput(runtimeNode, await result);
        if(stageStore && !stageReadFailures.has(String(inner.id))){
          const stage = colorStage(node, inner.id);
          if(stage){
            try{ await writeColorStage(stageStore, stage, owner, inner.id, output); }
            catch(error){ cacheWarning(error); setFolderStatus(owner, `Could not save static color cache: ${error.message}`); }
          }
        }
        return output;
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
    if(store && key && startCacheWrite(cacheWrites, store, key)){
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
          const selected = folderStores.get(owner);
          if(selected?.store === store) setFolderStatus(owner, `Saved static ${cacheSpec.kind} cache in ${selected.name}.`);
        }
      }catch(error){ cacheWarning(error); }
      finally{ cacheWrites.get(store).delete(key); }
    }
    for(const wire of state.wires){
      if(String(wire.from.nodeId) === String(node.id)) markNodeOutput(node, outputs[wire.from.port]);
    }
    return outputs;
  }

  const getCacheStatus = node => {
    const spec = cacheKind(node);
    const memory = memoryEligible(node)
      ? (spec && node.params.cacheMode && node.params.cacheMode !== "off"
        ? "Disk cache selected; automatic RAM cache is available when disk cache is Off."
        : "Automatic RAM cache available for this static graph.")
      : "Automatic RAM cache unavailable for this graph.";
    const hasStages = node.params?.graph?.nodes?.some(inner => colorStage(node, inner.id));
    const folder = node.params?.cacheMode === "folder"
      ? (folderStatus.get(node) || (folderStores.has(node)
        ? `Folder selected: ${folderStores.get(node).name}.`
        : "Select the cache folder again for this Package."))
      : "";
    const disk = spec ? `Disk cache available for static ${spec.kind}.` :
      (hasStages ? "Folder cache supports static color stages; animation remains live." : "Disk cache unavailable for this graph.");
    return [memory, disk, folder].filter(Boolean).join(" ");
  };
  const chooseCacheFolder = async node => {
    if(!window.showDirectoryPicker) throw new Error("Folder cache requires a supported browser and secure context.");
    if(!node || node.type !== "Package") throw new Error("Select a Package first.");
    const directory = await window.showDirectoryPicker({ mode: "readwrite" });
    folderStores.set(node, { name: directory.name || "selected folder", store: window.oniwirePackageCache.createStore(directory) });
    folderStatus.delete(node);
    removeMemory(String(node.id));
  };
  const folderSelection = node => {
    if(!node || node.type !== "Package") throw new Error("Select a Package first.");
    if(node.params?.cacheMode !== "folder") throw new Error("Set the Package disk cache to User folder first.");
    const selected = folderStores.get(node);
    if(!selected) throw new Error("Choose the Package cache folder again for this session.");
    return selected;
  };
  const cacheTargetKeys = async node => {
    const keys = [];
    const spec = cacheKind(node);
    if(spec) keys.push(await cacheKey(node, spec));
    for(const inner of node.params.graph?.nodes || []){
      const stage = colorStage(node, inner.id);
      if(stage) keys.push(await cacheKey(stage, { kind: "color-stage" }));
    }
    if(!keys.length) throw new Error("No cacheable static results in this Package graph.");
    return keys;
  };
  const countPresent = async (store, keys) => {
    let present = 0;
    for(const key of keys) if(await store.get(key)) present++;
    return present;
  };
  const finishCacheAction = async (node, selected, keys, verb) => {
    const present = await countPresent(selected.store, keys);
    const message = `${verb} ${present} of ${keys.length} static cache entr${keys.length === 1 ? "y" : "ies"} in ${selected.name}.`;
    setFolderStatus(node, message);
    evaluateAndRender();
    return message;
  };
  const writeCache = async node => {
    const selected = folderSelection(node);
    const keys = await cacheTargetKeys(node);
    removeMemory(String(node.id));
    await computePackage({ ...node, params: structuredClone(node.params) }, {}, true, node);
    return finishCacheAction(node, selected, keys, "Saved");
  };
  const loadCache = async node => {
    const selected = folderSelection(node);
    const keys = await cacheTargetKeys(node);
    const present = await countPresent(selected.store, keys);
    if(!present) throw new Error(`No cache for the current Package in ${selected.name}; use Cache first.`);
    removeMemory(String(node.id));
    const message = `Found ${present} of ${keys.length} static cache entr${keys.length === 1 ? "y" : "ies"} in ${selected.name}; reloading.`;
    setFolderStatus(node, message);
    evaluateAndRender();
    return message;
  };
  const updateCache = async node => {
    const selected = folderSelection(node);
    const keys = await cacheTargetKeys(node);
    if(typeof selected.store.remove !== "function") throw new Error("The selected folder does not support cache updates.");
    for(const key of keys) await selected.store.remove(key);
    removeMemory(String(node.id));
    await computePackage({ ...node, params: structuredClone(node.params) }, {}, true, node);
    return finishCacheAction(node, selected, keys, "Updated");
  };
  const clearCache = async node => {
    const selected = folderSelection(node);
    if(typeof selected.store.clear !== "function") throw new Error("The selected folder does not support clearing the cache.");
    const removed = await selected.store.clear();
    removeMemory(String(node.id));
    const message = `Removed ${removed} Oniwire cache file${removed === 1 ? "" : "s"} from ${selected.name}; other files were kept. ` +
      "Folder mode writes a fresh cache on the next evaluation.";
    setFolderStatus(node, message);
    return message;
  };
  const openGraphInside = window.createOniwireInsideEditor({
    state, pushHistory, render, renderInspector, evaluateAndRender, toast, outputParams, isSupported,
    canvasSize, getCacheStatus, chooseCacheFolder
  });
  document.getElementById("btnPack")?.addEventListener("click", () => packSelection());
  document.getElementById("btnPackageInside")?.addEventListener("click", openGraphInside);
  document.getElementById("btnUnpack")?.addEventListener("click", unpackSelection);
  return { evaluatePackage, flattenGraph, addToPackage, packSelection, openInside: openGraphInside,
    unpack: unpackSelection, getCacheStatus, chooseCacheFolder, writeCache, loadCache, updateCache, clearCache };
};
