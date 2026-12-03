(function(root, factory){
  if(typeof module === "object" && module.exports) module.exports = factory;
  else root.createOniwireColorPreviewCache = factory;
})(typeof globalThis !== "undefined" ? globalThis : this, function(isStaticImage){
  const entries = new Map();
  const maxEntries = 4;
  const maxPixels = 8 * 1024 * 1024;
  let pixels = 0;

  function snapshot(params){
    const values = Object.entries(params || {});
    if(values.some(([, value]) => value !== null && !["string", "number", "boolean", "undefined"].includes(typeof value))) return null;
    return values;
  }

  function sameValues(a, b){
    return a.length === b.length && a.every(([key, value]) =>
      b.some(([otherKey, otherValue]) => key === otherKey && Object.is(value, otherValue)));
  }

  function remove(id){
    const entry = entries.get(id);
    if(entry){
      entries.delete(id);
      pixels -= entry.pixels;
    }
  }

  async function run(node, image, width, height, scale, compute, canRetain = () => true, dependencies = []){
    const imageParams = snapshot(image.params);
    const effectParams = snapshot(node.params);
    const dependencySnapshots = dependencies.map(dependency => ({
      id: String(dependency.id), type: dependency.type, params: snapshot(dependency.params)
    }));
    const src = String(image.params?.imageUrl || "").trim() || String(image.params?.src || "").trim();
    const pixelCount = Math.max(1, Math.round(width * scale)) * Math.max(1, Math.round(height * scale));
    if(!imageParams || !effectParams || dependencySnapshots.some(item => !item.params) ||
       !isStaticImage(src) || pixelCount > maxPixels){
      remove(String(node.id));
      return { value: await compute(node), cached: false };
    }

    const id = String(node.id);
    let entry = entries.get(id);
    if(entry && entry.nodeType === node.type && entry.imageId === String(image.id) && entry.width === width &&
       entry.height === height && entry.scale === scale &&
       sameValues(entry.imageParams, imageParams) && sameValues(entry.effectParams, effectParams) &&
       entry.dependencies.length === dependencySnapshots.length &&
       entry.dependencies.every((item, index) => {
         const other = dependencySnapshots[index];
         return item.id === other.id && item.type === other.type && sameValues(item.params, other.params);
       })){
      entries.delete(id);
      entries.set(id, entry);
    }else{
      remove(id);
      while(entries.size && (entries.size >= maxEntries || pixels + pixelCount > maxPixels)){
        remove(entries.keys().next().value);
      }
      const effectNode = { ...node, params: Object.fromEntries(effectParams) };
      entry = { nodeType: node.type, imageId: String(image.id), width, height, scale, imageParams, effectParams,
        dependencies: dependencySnapshots, pixels: pixelCount };
      entry.promise = Promise.resolve().then(async () => {
        const value = await compute(effectNode);
        return { value, retain: Boolean(value?.el && canRetain()) };
      });
      entries.set(id, entry);
      pixels += pixelCount;
    }
    try{
      const { value, retain } = await entry.promise;
      if(!retain && entries.get(id) === entry) remove(id);
      return { value, cached: true };
    }catch(error){
      if(entries.get(id) === entry) remove(id);
      throw error;
    }
  }

  return { run };
});
