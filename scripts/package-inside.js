(function(root, factory){
  if(typeof module === "object" && module.exports) module.exports = factory();
  else root.oniwirePackageInside = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function(){
  const INPUT = "PackageInput";
  const OUTPUT = "PackageOutput";
  const PREVIEW = "__package_preview__";
  const clone = value => JSON.parse(JSON.stringify(value));
  const proxyId = (kind, port) => `__package_${kind}_${port}`;

  function makeProxy(kind, port, position){
    if(!/^(in|out)[1-9][0-9]*$/.test(port) || (kind === INPUT) !== port.startsWith("in")){
      throw new Error("Invalid Package boundary port.");
    }
    return {
      id: proxyId(kind === INPUT ? "input" : "output", port),
      type: kind, name: port, pos: position, params: { port }
    };
  }

  function create(params, nextId, nextGroupId, outputParams, canvasSize){
    const graph = clone(params.graph);
    if(!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.wires) ||
       !Array.isArray(params.inputs) || !Array.isArray(params.outputs)){
      throw new Error("Invalid Package graph.");
    }
    const occupied = new Set(graph.nodes.map(n => String(n.id)));
    if([...occupied].some(id => id.startsWith("__package_"))) throw new Error("Reserved Package node ID.");
    const positions = graph.nodes.map(n => n.pos || { x: 0, y: 0 });
    const left = Math.min(0, ...positions.map(p => Number(p.x) || 0));
    const right = Math.max(400, ...positions.map(p => Number(p.x) || 0));
    const inputs = [...new Set(params.inputs.map(binding => binding.port))];
    const outputs = params.singleOutput ? ["out1"] : [...new Set(params.outputs.map(binding => binding.port))];
    for(const [i, port] of inputs.entries()){
      const proxy = makeProxy(INPUT, port, { x: left - 280, y: i * 120 });
      graph.nodes.push(proxy);
      for(const binding of params.inputs.filter(item => item.port === port)){
        graph.wires.push({ from: { nodeId: proxy.id, port: "out" }, to: clone(binding.to) });
      }
    }
    for(const [i, port] of outputs.entries()){
      const proxy = makeProxy(OUTPUT, port, { x: right + 280, y: i * 120 });
      proxy.name = params.singleOutput ? "Package Output" : `Package Output (${port})`;
      if(params.singleOutput){
        proxy.params.singleOutput = true;
        proxy.params.sizeMode = params.outputSize ? "custom" : "inherit";
        proxy.params.width = params.outputSize?.width || canvasSize?.width || 1280;
        proxy.params.height = params.outputSize?.height || canvasSize?.height || 720;
      }
      graph.nodes.push(proxy);
      const binding = params.outputs.find(item => item.port === port);
      if(binding) graph.wires.push({ from: clone(binding.from), to: { nodeId: proxy.id, port: "in" } });
    }
    graph.nodes.push({ id: PREVIEW, type: "Output", name: "Inside preview", pos: { x: right + 560, y: 0 },
      params: clone(outputParams || {}) });
    if(outputs.length){
      graph.wires.push({ from: { nodeId: proxyId("output", outputs[0]), port: "out" },
        to: { nodeId: PREVIEW, port: "in" } });
    }
    return { ...graph, nextId, nextGroupId, activeOutputNodeId: PREVIEW, panX: 0, panY: 0, zoom: 1 };
  }

  function extract(child, oldParams, packageId, outerWires, getPorts){
    if(!child || !Array.isArray(child.nodes) || !Array.isArray(child.wires)) throw new Error("Invalid Inside graph.");
    const byId = new Map(child.nodes.map(node => [String(node.id), node]));
    if(byId.size !== child.nodes.length || byId.get(PREVIEW)?.type !== "Output") throw new Error("Inside preview node is missing or IDs are duplicated.");
    const proxies = child.nodes.filter(n => n.type === INPUT || n.type === OUTPUT);
    if(oldParams.singleOutput && (proxies.length !== 1 || proxies[0].type !== OUTPUT || proxies[0].params?.port !== "out1")){
      throw new Error("The Package Output node is required.");
    }
    const seenPorts = new Set();
    for(const proxy of proxies){
      const port = proxy.params?.port;
      const expected = makeProxy(proxy.type, port, {}).id;
      if(proxy.id !== expected || seenPorts.has(port)) throw new Error("Invalid or duplicated boundary port.");
      seenPorts.add(port);
    }
    const regular = child.nodes.filter(n => n.id !== PREVIEW && n.type !== INPUT && n.type !== OUTPUT);
    if(regular.some(n => n.type === "Output" || n.type === "Package" || !getPorts(n))){
      throw new Error("Inside contains a node that cannot be packed.");
    }
    const inbound = new Set();
    const edges = new Map(child.nodes.map(n => [String(n.id), []]));
    const degrees = new Map(child.nodes.map(n => [String(n.id), 0]));
    for(const wire of child.wires){
      const from = byId.get(String(wire.from?.nodeId)), to = byId.get(String(wire.to?.nodeId));
      if(!from || !to) throw new Error("Inside contains a dangling wire.");
      const sourcePorts = from.type === INPUT ? ["out"] : from.type === OUTPUT ? ["out"] : from.id === PREVIEW ? [] : getPorts(from).outputs;
      const targetPorts = to.type === OUTPUT ? ["in"] : to.type === INPUT ? [] : to.id === PREVIEW ? ["in"] : getPorts(to).inputs;
      if(!sourcePorts.includes(wire.from.port) || !targetPorts.includes(wire.to.port) ||
         (from.type === OUTPUT && to.id !== PREVIEW) || (from.id === PREVIEW)){
        throw new Error("Inside has an invalid boundary connection.");
      }
      const target = JSON.stringify([String(to.id), wire.to.port]);
      if(inbound.has(target)) throw new Error("Inside input has multiple connections.");
      inbound.add(target);
      edges.get(String(from.id)).push(String(to.id));
      degrees.set(String(to.id), degrees.get(String(to.id)) + 1);
    }
    const ready = [...degrees.keys()].filter(id => degrees.get(id) === 0);
    for(let i = 0; i < ready.length; i++) for(const id of edges.get(ready[i])){
      degrees.set(id, degrees.get(id) - 1);
      if(degrees.get(id) === 0) ready.push(id);
    }
    if(ready.length !== child.nodes.length) throw new Error("Inside contains a cycle.");

    const inputs = [], outputs = [], wires = [];
    for(const wire of child.wires){
      const from = byId.get(String(wire.from.nodeId)), to = byId.get(String(wire.to.nodeId));
      if(to.id === PREVIEW) continue;
      if(from.type === INPUT && to.type === OUTPUT) throw new Error("Connect boundary ports through a node.");
      if(from.type === INPUT){
        inputs.push({ port: from.params.port, to: clone(wire.to) });
      }else if(to.type === OUTPUT){
        outputs.push({ port: to.params.port, from: clone(wire.from) });
      }else{
        wires.push(clone(wire));
      }
    }
    for(const wire of outerWires){
      if(String(wire.to.nodeId) === String(packageId) && !inputs.some(b => b.port === wire.to.port)){
        throw new Error(`Input ${wire.to.port} is connected outside; reconnect it inside first.`);
      }
      if(String(wire.from.nodeId) === String(packageId) && !outputs.some(b => b.port === wire.from.port)){
        throw new Error(`Output ${wire.from.port} is connected outside; reconnect it inside first.`);
      }
    }
    const usedInputs = new Set([...oldParams.inputs.map(binding => binding.port), ...inputs.map(binding => binding.port)]);
    const usedOutputs = new Set([...oldParams.outputs.map(binding => binding.port), ...outputs.map(binding => binding.port)]);
    function nextPort(prefix, used){
      let n = 1;
      while(used.has(prefix + n)) n++;
      const port = prefix + n;
      used.add(port);
      return port;
    }
    for(const node of oldParams.singleOutput ? [] : regular){
      const nodePorts = getPorts(node);
      for(const port of nodePorts.inputs){
        const to = { nodeId: String(node.id), port };
        if(child.wires.some(wire => String(wire.to.nodeId) === to.nodeId && wire.to.port === port)) continue;
        inputs.push({ port: nextPort("in", usedInputs), to });
      }
      for(const port of nodePorts.outputs){
        const from = { nodeId: String(node.id), port };
        if(outputs.some(binding => String(binding.from.nodeId) === from.nodeId && binding.from.port === port)) continue;
        outputs.push({ port: nextPort("out", usedOutputs), from });
      }
    }
    const portOrder = (a, b) => Number(a.port.replace(/^\D+/, "")) - Number(b.port.replace(/^\D+/, ""));
    inputs.sort(portOrder);
    outputs.sort(portOrder);
    const ids = new Set(regular.map(n => String(n.id)));
    const groups = (child.groups || []).map(group => ({
      ...clone(group), memberIds: (group.memberIds || []).filter(id => ids.has(String(id)))
    }));
    const result = { ...clone(oldParams), graph: { nodes: clone(regular), wires, groups }, inputs, outputs };
    if(oldParams.singleOutput){
      const settings = proxies[0].params;
      if(settings.sizeMode === "custom"){
        const width = Number(settings.width), height = Number(settings.height);
        if(!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1){
          throw new Error("Package width and height must be positive whole numbers.");
        }
        result.outputSize = { width, height };
      }else if(settings.sizeMode === "inherit"){
        delete result.outputSize;
      }else{
        throw new Error("Invalid Package size mode.");
      }
    }
    return result;
  }
  return { INPUT, OUTPUT, PREVIEW, makeProxy, create, extract };
});
