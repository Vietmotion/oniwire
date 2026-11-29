(function(root, factory){
  if(typeof module === "object" && module.exports) module.exports = factory();
  else root.oniwirePackageGraph = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function(){
  function clone(value){
    return JSON.parse(JSON.stringify(value));
  }

  function assertGraph(graph){
    if(!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.wires) ||
       (graph.groups !== undefined && !Array.isArray(graph.groups))){
      throw new Error("Invalid graph.");
    }
    const ids = new Set();
    for(const node of graph.nodes){
      if(!node || node.id == null || ids.has(String(node.id))) throw new Error("Invalid or duplicate node ID.");
      ids.add(String(node.id));
    }
    for(const wire of graph.wires){
      if(!wire?.from || !wire?.to || !ids.has(String(wire.from.nodeId)) || !ids.has(String(wire.to.nodeId)) ||
         typeof wire.from.port !== "string" || typeof wire.to.port !== "string"){
        throw new Error("Invalid wire.");
      }
    }
  }

  function hasCycle(nodes, wires){
    const edges = new Map(nodes.map(node => [String(node.id), []]));
    const degrees = new Map(nodes.map(node => [String(node.id), 0]));
    for(const wire of wires){
      const from = String(wire.from.nodeId);
      const to = String(wire.to.nodeId);
      edges.get(from).push(to);
      degrees.set(to, degrees.get(to) + 1);
    }
    const ready = [...degrees.keys()].filter(id => degrees.get(id) === 0);
    let visited = 0;
    for(let i = 0; i < ready.length; i++){
      visited++;
      for(const to of edges.get(ready[i])){
        degrees.set(to, degrees.get(to) - 1);
        if(degrees.get(to) === 0) ready.push(to);
      }
    }
    return visited !== nodes.length;
  }

  function pack(graph, selectedIds, packageId, options = {}){
    assertGraph(graph);
    if(!Array.isArray(selectedIds) || !selectedIds.length) throw new Error("Select at least one node.");
    const ids = new Set(selectedIds.map(String));
    const byId = new Map(graph.nodes.map(node => [String(node.id), node]));
    if(ids.size !== selectedIds.length || [...ids].some(id => !byId.has(id))) throw new Error("Invalid selection.");
    if(packageId == null || String(packageId) === "" || byId.has(String(packageId))) throw new Error("Invalid Package ID.");
    if([...ids].some(id => byId.get(id).type === "Output")) throw new Error("Output nodes cannot be packed.");
    const groups = graph.groups || [];
    for(const group of groups){
      const members = (group.memberIds || []).map(String);
      const selected = members.filter(id => ids.has(id)).length;
      if(selected && selected !== members.length) throw new Error("Select every node in a group before packing it.");
    }
    if(hasCycle(graph.nodes, graph.wires)) throw new Error("Cannot pack a graph containing a cycle.");
    if(options.singleOutput){
      if(graph.wires.some(wire => !ids.has(String(wire.from.nodeId)) && ids.has(String(wire.to.nodeId)))){
        throw new Error("A wire enters the selection. Include its source node or disconnect the wire first.");
      }
      const outgoing = new Set(graph.wires.filter(wire =>
        ids.has(String(wire.from.nodeId)) && !ids.has(String(wire.to.nodeId)))
        .map(wire => JSON.stringify([String(wire.from.nodeId), wire.from.port])));
      if(outgoing.size > 1) throw new Error("Multiple different outputs leave the selection. Keep only one output first.");
    }

    const result = clone(graph);
    const id = String(packageId);
    const inside = result.nodes.filter(node => ids.has(String(node.id)));
    const inputs = [];
    const outputs = [];
    const internalWires = [];
    const outsideWires = [];
    const outputPorts = new Map();
    for(const wire of result.wires){
      const fromInside = ids.has(String(wire.from.nodeId));
      const toInside = ids.has(String(wire.to.nodeId));
      if(fromInside && toInside){
        internalWires.push(wire);
      }else if(!fromInside && toInside){
        const port = `in${inputs.length + 1}`;
        inputs.push({ port, to: wire.to });
        outsideWires.push({ ...wire, from: wire.from, to: { nodeId: id, port } });
      }else if(fromInside && !toInside){
        const key = JSON.stringify([String(wire.from.nodeId), wire.from.port]);
        let port = outputPorts.get(key);
        if(!port){
          port = `out${outputs.length + 1}`;
          outputPorts.set(key, port);
          outputs.push({ port, from: wire.from });
        }
        outsideWires.push({ ...wire, from: { nodeId: id, port }, to: wire.to });
      }else{
        outsideWires.push(wire);
      }
    }
    if(!options.singleOutput && typeof options.getInputs === "function"){
      for(const node of inside){
        const ports = options.getInputs(node);
        if(!Array.isArray(ports)) throw new Error("Invalid input ports.");
        for(const portName of ports){
          if(typeof portName !== "string") throw new Error("Invalid input port.");
          const to = { nodeId: String(node.id), port: portName };
          if(result.wires.some(wire => String(wire.to.nodeId) === to.nodeId && wire.to.port === to.port)) continue;
          inputs.push({ port: `in${inputs.length + 1}`, to });
        }
      }
    }
    if(options.singleOutput && !outputs.length && typeof options.getOutputs === "function"){
      const terminals = inside.filter(node => !internalWires.some(wire => String(wire.from.nodeId) === String(node.id)));
      const candidates = terminals.flatMap(node => {
        const ports = options.getOutputs(node);
        if(!Array.isArray(ports) || ports.some(port => typeof port !== "string")) throw new Error("Invalid output ports.");
        return ports.map(port => ({ nodeId: String(node.id), port }));
      });
      if(candidates.length === 1) outputs.push({ port: "out1", from: candidates[0] });
    }
    if(!options.singleOutput && typeof options.getOutputs === "function"){
      for(const node of inside){
        const ports = options.getOutputs(node);
        if(!Array.isArray(ports)) throw new Error("Invalid output ports.");
        for(const portName of ports){
          if(typeof portName !== "string") throw new Error("Invalid output port.");
          const from = { nodeId: String(node.id), port: portName };
          const key = JSON.stringify([from.nodeId, from.port]);
          if(outputPorts.has(key)) continue;
          const port = `out${outputs.length + 1}`;
          outputPorts.set(key, port);
          outputs.push({ port, from });
        }
      }
    }
    const innerGroups = (result.groups || []).filter(group =>
      (group.memberIds || []).length && group.memberIds.every(member => ids.has(String(member))));
    const innerGroupIds = new Set(innerGroups.map(group => String(group.id)));
    const position = {
      x: Math.min(...inside.map(node => Number(node.pos?.x) || 0)),
      y: Math.min(...inside.map(node => Number(node.pos?.y) || 0))
    };
    const packageNode = {
      id, type: "Package", name: "Package", pos: position,
      params: { graph: { nodes: inside, wires: internalWires, groups: innerGroups }, inputs, outputs, origin: { ...position } }
    };
    if(options.singleOutput) packageNode.params.singleOutput = true;
    result.nodes = result.nodes.filter(node => !ids.has(String(node.id)));
    result.nodes.push(packageNode);
    result.wires = outsideWires;
    if(result.groups) result.groups = result.groups.filter(group => !innerGroupIds.has(String(group.id)));
    if(hasCycle(result.nodes, result.wires)) throw new Error("Selection crosses the same external path twice; packing would create a cycle.");
    return result;
  }

  function unpack(graph, packageId, options = {}){
    assertGraph(graph);
    const result = clone(graph);
    const id = String(packageId);
    const node = result.nodes.find(item => String(item.id) === id && item.type === "Package");
    const subgraph = node?.params?.graph;
    if(!node || !subgraph) throw new Error("Package not found or invalid.");
    if(node.params.outputSize && !options.forRepack){
      throw new Error("Custom Package resolution cannot be preserved when unpacking or exporting this graph yet. Set Resolution to Match Main first.");
    }
    assertGraph(subgraph);
    const inputs = node.params.inputs;
    const outputs = node.params.outputs;
    if(!Array.isArray(inputs) || !Array.isArray(outputs)) throw new Error("Invalid Package ports.");
    const innerIds = new Set(subgraph.nodes.map(item => String(item.id)));
    for(const [bindings, endpoint] of [[inputs, "to"], [outputs, "from"]]){
      const ports = new Set();
      const targets = new Set();
      for(const binding of bindings){
        if(!binding || typeof binding.port !== "string" || (endpoint === "from" && ports.has(binding.port)) ||
           !binding[endpoint] || !innerIds.has(String(binding[endpoint].nodeId)) ||
           typeof binding[endpoint].port !== "string"){
          throw new Error("Invalid Package port mapping.");
        }
        ports.add(binding.port);
        if(endpoint === "to"){
          const target = JSON.stringify([String(binding.to.nodeId), binding.to.port]);
          if(targets.has(target) || subgraph.wires.some(wire =>
            String(wire.to.nodeId) === String(binding.to.nodeId) && wire.to.port === binding.to.port)){
            throw new Error("Conflicting Package input mapping.");
          }
          targets.add(target);
        }
      }
    }
    if((result.groups || []).some(group => (group.memberIds || []).some(member => String(member) === id))){
      throw new Error("Cannot unpack a Package in an outer group; remove it from the group first.");
    }
    const nodesOutside = new Set(result.nodes.filter(item => String(item.id) !== id).map(item => String(item.id)));
    if(subgraph.nodes.some(item => nodesOutside.has(String(item.id)))) throw new Error("Cannot unpack: node ID already exists.");
    const outerGroups = new Set((result.groups || []).map(group => String(group.id)));
    if((subgraph.groups || []).some(group => outerGroups.has(String(group.id)))) throw new Error("Cannot unpack: group ID already exists.");
    const wires = [];
    for(const wire of result.wires){
      if(String(wire.from.nodeId) === id && String(wire.to.nodeId) === id){
        throw new Error("Cannot unpack a Package wired to itself.");
      }
      if(String(wire.from.nodeId) === id){
        const port = outputs.find(item => item.port === wire.from.port);
        if(!port?.from) throw new Error("Cannot unpack: missing Package output.");
        wires.push({ ...wire, from: clone(port.from), to: wire.to });
      }else if(String(wire.to.nodeId) === id){
        const ports = inputs.filter(item => item.port === wire.to.port);
        if(!ports.length) throw new Error("Cannot unpack: missing Package input.");
        for(const port of ports) wires.push({ ...wire, from: wire.from, to: clone(port.to) });
      }else{
        wires.push(wire);
      }
    }
    if(node.params.origin){
      const dx = (Number(node.pos?.x) || 0) - (Number(node.params.origin.x) || 0);
      const dy = (Number(node.pos?.y) || 0) - (Number(node.params.origin.y) || 0);
      for(const item of subgraph.nodes){
        item.pos = { ...item.pos, x: (Number(item.pos?.x) || 0) + dx, y: (Number(item.pos?.y) || 0) + dy };
      }
      for(const group of subgraph.groups || []){
        if(group.rect){
          group.rect.x = (Number(group.rect.x) || 0) + dx;
          group.rect.y = (Number(group.rect.y) || 0) + dy;
        }
      }
    }
    result.nodes = result.nodes.filter(item => String(item.id) !== id).concat(subgraph.nodes);
    result.wires = wires.concat(subgraph.wires);
    result.groups = (result.groups || []).concat(subgraph.groups || []);
    assertGraph(result);
    return result;
  }

  function addToPackage(graph, packageId, selectedIds, options = {}){
    assertGraph(graph);
    const id = String(packageId);
    const original = graph.nodes.find(node => String(node.id) === id && node.type === "Package");
    if(!original?.params?.graph) throw new Error("Package not found or invalid.");
    if(!Array.isArray(selectedIds) || !selectedIds.length || selectedIds.map(String).includes(id)){
      throw new Error("Select nodes outside the Package.");
    }
    if(options.singleOutput && !original.params.singleOutput &&
       graph.wires.some(wire => String(wire.to.nodeId) === id || String(wire.from.nodeId) === id)){
      throw new Error("This older Package has connected ports. Unpack it before adding nodes.");
    }
    const expanded = unpack(graph, id, { forRepack: true });
    const innerIds = original.params.graph.nodes.map(node => String(node.id));
    const packed = pack(expanded, [...innerIds, ...selectedIds.map(String)], id, options);
    const replacement = packed.nodes.find(node => String(node.id) === id);
    if(options.singleOutput && !packed.wires.some(wire => String(wire.from.nodeId) === id)){
      const previous = original.params.outputs?.find(binding => binding.port === "out1");
      if(previous && innerIds.includes(String(previous.from?.nodeId))){
        replacement.params.outputs = [clone(previous)];
      }
    }
    const endpointKey = endpoint => JSON.stringify([String(endpoint.nodeId), endpoint.port]);
    for(const [kind, endpoint] of options.singleOutput ? [] : [["inputs", "to"], ["outputs", "from"]]){
      const old = original.params[kind] || [];
      const reserved = new Set(old.map(binding => binding.port));
      const oldByEndpoint = new Map(old.map(binding => [endpointKey(binding[endpoint]), binding.port]));
      const remap = new Map();
      const assigned = new Set();
      let next = 1;
      for(const binding of replacement.params[kind]){
        let port = oldByEndpoint.get(endpointKey(binding[endpoint]));
        if(!port){
          const prefix = kind === "inputs" ? "in" : "out";
          while(reserved.has(prefix + next) || assigned.has(prefix + next)) next++;
          port = prefix + next++;
        }
        remap.set(binding.port, port);
        binding.port = port;
        assigned.add(port);
      }
      for(const wire of packed.wires){
        const side = kind === "inputs" ? wire.to : wire.from;
        if(String(side.nodeId) === id && remap.has(side.port)) side.port = remap.get(side.port);
      }
    }
    const seenWires = new Set();
    packed.wires = packed.wires.filter(wire => {
      const key = JSON.stringify(wire);
      if(seenWires.has(key)) return false;
      seenWires.add(key);
      return true;
    });
    replacement.name = original.name;
    replacement.pos = clone(original.pos);
    replacement.params = { ...clone(original.params), ...replacement.params, origin: clone(original.pos) };
    return packed;
  }

  function flatten(graph){
    let result = clone(graph);
    while(result.nodes.some(node => node.type === "Package")){
      const id = String(result.nodes.find(node => node.type === "Package").id);
      for(const group of result.groups || []){
        if(!(group.memberIds || []).some(member => String(member) === id)) continue;
        if(group.bypassed) throw new Error("Cannot export a bypassed group containing a Package.");
        group.memberIds = group.memberIds.filter(member => String(member) !== id);
      }
      result = unpack(result, id);
    }
    return result;
  }

  return { pack, unpack, flatten, addToPackage };
});
