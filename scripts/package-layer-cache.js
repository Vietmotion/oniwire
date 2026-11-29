(function(root, factory){
  if(typeof module === "object" && module.exports) module.exports = factory();
  else root.oniwirePackageLayerCache = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function(){
  const allowedTypes = new Set(["Color", "Gradient", "Ramp", "Reroute", "Shape", "Image", "Clone", "Composite", "Blur", "Glow", "ColorCorrect"]);
  const layerTypes = new Set(["Color", "Gradient", "Shape", "Image", "Clone", "Composite", "Blur", "Glow", "ColorCorrect"]);
  const maxImageChars = 64 * 1024 * 1024;
  const unsafeStyle = /(?:\\|url\s*\(|image-set\s*\(|expression\s*\(|@|https?:|file:|blob:|data:|animation|transition|mask)/i;
  const safeAttribute = name => name === "style" || /^data-[a-z0-9-]+$/.test(name);

  function imageSource(node){
    return String(node.params?.imageUrl || "").trim() || String(node.params?.src || "").trim();
  }

  function staticImage(src){
    if(src.length > maxImageChars) return false;
    const match = /^data:image\/(png|jpeg);base64,/i.exec(src);
    if(!match) return false;
    const base64 = src.slice(match[0].length);
    if(match[1].toLowerCase() === "jpeg") return base64.startsWith("/9j/");
    function bytes(offset, length){
      const start = Math.floor(offset / 3) * 4;
      const skip = offset % 3;
      const chars = Math.ceil((skip + length) / 3) * 4;
      try{
        const decoded = atob(base64.slice(start, start + chars));
        if(decoded.length < skip + length) return null;
        return Array.from(decoded.slice(skip, skip + length), ch => ch.charCodeAt(0));
      }catch(_){ return null; }
    }
    const signature = bytes(0, 8);
    if(!signature || signature.join(",") !== "137,80,78,71,13,10,26,10") return false;
    let offset = 8;
    for(let i = 0; i < 10000; i++){
      const header = bytes(offset, 8);
      if(!header) return false;
      const length = ((header[0] * 0x1000000) + (header[1] << 16) + (header[2] << 8) + header[3]) >>> 0;
      const type = String.fromCharCode(...header.slice(4));
      if(type === "acTL") return false;
      if(type === "IDAT") return true;
      if(type === "IEND" || offset + 12 + length > Math.floor(base64.length / 4) * 3) return false;
      offset += 12 + length;
    }
    return false;
  }

  function imageSources(graph){
    return graph.nodes.filter(node => node.type === "Image").map(imageSource);
  }

  function eligible(node, wires, nodes){
    const graph = node.params?.graph;
    if(!Array.isArray(graph?.nodes) || !graph.nodes.length || !Array.isArray(graph.wires) ||
       !graph.nodes.every(n => allowedTypes.has(n.type) && !n.bypassed &&
         (n.type !== "Image" || staticImage(imageSource(n)))) ||
       (graph.groups || []).some(group => group.bypassed) ||
       graph.wires.some(wire => wire.to.port === "mask")) return null;
    const incoming = wires.filter(wire => String(wire.to.nodeId) === String(node.id));
    const outgoing = wires.filter(wire => String(wire.from.nodeId) === String(node.id));
    if(incoming.length || outgoing.length !== 1) return null;
    const target = nodes.get(String(outgoing[0].to.nodeId));
    const port = outgoing[0].to.port;
    const safeTarget = target?.type === "Output" && port === "in" ||
      ["Glow", "Clone", "ColorCorrect", "Transform", "Blur"].includes(target?.type) && port === "in" ||
      target?.type === "Composite" && port !== "mask";
    if(!safeTarget) return null;
    const binding = (node.params.outputs || []).find(item => item.port === outgoing[0].from.port);
    const source = graph.nodes.find(inner => String(inner.id) === String(binding?.from?.nodeId));
    if(binding?.from?.port !== "layer" || !layerTypes.has(source?.type)) return null;
    return outgoing[0].from.port;
  }

  function encode(el, sources = []){
    let count = 0;
    let chars = 0;
    let imageReferenceChars = 0;
    const sourceIndexes = new Map(sources.map((source, index) => [source, index]));
    function walk(node, depth){
      if(++count > 10000 || depth > 100 || node?.nodeType !== 1 ||
         !["DIV", "IMG"].includes(node.tagName)) throw new Error("Layer is not cacheable.");
      const attrs = {};
      let image;
      for(const attr of node.attributes){
        if(node.tagName === "IMG" && attr.name === "src"){
          imageReferenceChars += attr.value.length;
          if(imageReferenceChars > 128 * 1024 * 1024) throw new Error("Too many large image references to cache safely.");
          image = sourceIndexes.get(attr.value);
          if(image === undefined) throw new Error("Image is not embedded in this Package.");
          continue;
        }
        if(!(safeAttribute(attr.name) || (node.tagName === "IMG" && ["alt", "draggable"].includes(attr.name))) ||
           attr.value.length > 100000 || (attr.name === "style" && unsafeStyle.test(attr.value))){
          throw new Error("Layer contains non-cacheable attributes.");
        }
        chars += attr.name.length + attr.value.length;
        if(chars > 5 * 1024 * 1024) throw new Error("Package cache entry is too large.");
        attrs[attr.name] = attr.value;
      }
      if(node.tagName === "IMG" && (image === undefined || node.childNodes.length)) throw new Error("Invalid cached image.");
      return { tag: node.tagName, attrs, ...(image === undefined ? {} : { image }), children: [...node.childNodes].map(child => walk(child, depth + 1)) };
    }
    return walk(el, 0);
  }

  function decode(tree, doc, sources = []){
    let count = 0;
    let imageReferenceChars = 0;
    function walk(item, depth){
      if(++count > 10000 || depth > 100 || !item || typeof item !== "object" || Array.isArray(item) ||
         !["DIV", "IMG"].includes(item.tag) ||
         !item.attrs || typeof item.attrs !== "object" || Array.isArray(item.attrs) || !Array.isArray(item.children)){
        throw new Error("Invalid cached layer.");
      }
      if(item.tag === "IMG" && (!Number.isSafeInteger(item.image) || item.image < 0 ||
         item.image >= sources.length || !staticImage(sources[item.image]) || item.children.length)){
        throw new Error("Invalid cached image.");
      }
      if(item.tag === "IMG"){
        imageReferenceChars += sources[item.image].length;
        if(imageReferenceChars > 128 * 1024 * 1024) throw new Error("Too many large cached image references.");
      }
      const el = doc.createElement(item.tag.toLowerCase());
      for(const [name, value] of Object.entries(item.attrs)){
        if(!(safeAttribute(name) || (item.tag === "IMG" && ["alt", "draggable"].includes(name))) ||
           typeof value !== "string" || value.length > 100000 ||
           (name === "style" && unsafeStyle.test(value))) throw new Error("Invalid cached layer attribute.");
        el.setAttribute(name, value);
      }
      if(item.tag === "IMG") el.setAttribute("src", sources[item.image]);
      for(const child of item.children) el.appendChild(walk(child, depth + 1));
      return el;
    }
    return walk(tree, 0);
  }
  return { eligible, encode, decode, imageSources, staticImage, maxImageChars };
});
