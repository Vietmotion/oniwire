(function(root, factory){
  if(typeof module === "object" && module.exports) module.exports = factory();
  else root.oniwirePackageEvaluate = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function(){
  async function evaluate(graph, options = {}, externalInputs = {}){
    if(!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.wires)){
      throw new Error("Invalid Package graph.");
    }
    if(typeof options.runNode !== "function" || typeof options.getInputPorts !== "function" ||
       typeof options.getOutputPorts !== "function"){
      throw new Error("Missing graph evaluator callbacks.");
    }
    const nodes = new Map(graph.nodes.map(node => [String(node.id), node]));
    if(nodes.size !== graph.nodes.length) throw new Error("Duplicate node IDs in Package.");
    const inputPorts = new Map();
    const outputPorts = new Map();
    for(const [id, node] of nodes){
      const inputs = options.getInputPorts(node, graph);
      const outputs = options.getOutputPorts(node, graph);
      if(!Array.isArray(inputs) || !Array.isArray(outputs)) throw new Error("Invalid node ports in Package.");
      inputPorts.set(id, new Set(inputs));
      outputPorts.set(id, new Set(outputs));
    }
    const wireByInput = new Map();
    for(const wire of graph.wires){
      const source = String(wire.from?.nodeId);
      const target = String(wire.to?.nodeId);
      if(!nodes.has(source) || !nodes.has(target) ||
         typeof wire.from?.port !== "string" || typeof wire.to?.port !== "string" ||
         !outputPorts.get(source).has(wire.from.port) || !inputPorts.get(target).has(wire.to.port)){
        throw new Error("Invalid wire in Package.");
      }
      const key = JSON.stringify([target, wire.to.port]);
      if(wireByInput.has(key)) throw new Error("Multiple wires connected to one input.");
      wireByInput.set(key, wire);
    }
    const boundInputs = new Map();
    for(const binding of options.bindings || []){
      const target = String(binding.to?.nodeId);
      if(!nodes.has(target) || typeof binding.to?.port !== "string" ||
         typeof binding.port !== "string" ||
         !inputPorts.get(target).has(binding.to.port)) throw new Error("Invalid Package input.");
      const key = JSON.stringify([target, binding.to.port]);
      if(boundInputs.has(key) || wireByInput.has(key)) throw new Error("Conflicting Package input.");
      boundInputs.set(key, externalInputs[binding.port] ?? null);
    }

    const values = new Map();
    const visiting = new Set();
    const coveredInputs = new Set();
    if(options.readNode){
      const degrees = new Map([...nodes.keys()].map(id => [id, 0]));
      const edges = new Map([...nodes.keys()].map(id => [id, []]));
      for(const wire of graph.wires){
        const from = String(wire.from.nodeId), to = String(wire.to.nodeId);
        edges.get(from).push(to);
        degrees.set(to, degrees.get(to) + 1);
      }
      const ready = [...degrees.keys()].filter(id => degrees.get(id) === 0);
      for(let index = 0; index < ready.length; index++) for(const next of edges.get(ready[index])){
        degrees.set(next, degrees.get(next) - 1);
        if(degrees.get(next) === 0) ready.push(next);
      }
      if(ready.length !== nodes.size) throw new Error("Cycle in Package graph.");
    }
    function coverInputs(id){
      for(const wire of graph.wires){
        const from = String(wire.from.nodeId);
        if(String(wire.to.nodeId) === id && !coveredInputs.has(from)){
          coveredInputs.add(from);
          coverInputs(from);
        }
      }
    }
    async function run(id){
      if(values.has(id)) return values.get(id);
      if(visiting.has(id)) throw new Error("Cycle in Package graph.");
      const node = nodes.get(id);
      if(!node) throw new Error("Missing Package node.");
      visiting.add(id);
      try{
        if(options.readNode && node.type !== "Package"){
          const cached = await options.readNode(node, graph);
          if(cached){
            const outputMap = {};
            for(const port of outputPorts.get(id)) outputMap[port] = cached;
            values.set(id, outputMap);
            coverInputs(id);
            return outputMap;
          }
        }
        const inputs = {};
        for(const port of inputPorts.get(id)){
          const key = JSON.stringify([id, port]);
          const wire = wireByInput.get(key);
          if(wire){
            const upstream = await run(String(wire.from.nodeId));
            inputs[port] = upstream[wire.from.port] ?? null;
          }else{
            inputs[port] = boundInputs.get(key) ?? null;
          }
        }
        let outputMap;
        if(node.type === "Package"){
          const data = node.params;
          if(!data || !Array.isArray(data.outputs) || !Array.isArray(data.inputs)){
            throw new Error("Invalid nested Package.");
          }
          const cached = options.readPackage ? await options.readPackage(node, inputs, graph) : null;
          if(cached){
            outputMap = cached;
          }else{
            const inside = await evaluate(data.graph, { ...options, bindings: data.inputs }, inputs);
            outputMap = {};
            for(const binding of data.outputs){
              const from = String(binding.from?.nodeId);
              if(typeof binding.port !== "string" || typeof binding.from?.port !== "string" ||
                 !inside.has(from) || !Object.prototype.hasOwnProperty.call(inside.get(from), binding.from.port)){
                throw new Error("Invalid Package output.");
              }
              outputMap[binding.port] = inside.get(from)[binding.from.port] ?? null;
            }
            if(options.writePackage) await options.writePackage(node, inputs, graph, outputMap);
          }
        }else{
          const result = await options.runNode(node, inputs, graph);
          outputMap = {};
          for(const port of outputPorts.get(id)) outputMap[port] = result;
        }
        values.set(id, outputMap);
        return outputMap;
      }finally{
        visiting.delete(id);
      }
    }
    for(const id of options.targetIds || []) await run(String(id));
    for(const id of nodes.keys()) if(!coveredInputs.has(id) || values.has(id)) await run(id);
    return values;
  }
  return { evaluate };
});
