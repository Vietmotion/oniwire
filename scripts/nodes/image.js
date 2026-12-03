window.createOniwireImageNodeDef = function createOniwireImageNodeDef(){
  // Reuse the loaded <img> per node: cloning shares the decoded resource,
  // while assigning a multi-megabyte data URL to a fresh element re-parses
  // the whole string on every evaluation.
  const imageElementCache = new Map();
  const imageElementCacheLimit = 8;

  function getImageElement(nodeId, src){
    const key = String(nodeId);
    const cached = imageElementCache.get(key);
    if(cached && cached.src === src){
      imageElementCache.delete(key);
      imageElementCache.set(key, cached);
      return cached.img.cloneNode(false);
    }
    const img = document.createElement("img");
    if(/^https?:\/\//i.test(src)){
      img.crossOrigin = "anonymous";
    }
    img.src = src;
    // Environments without element cloning get the fresh element uncached.
    if(typeof img.cloneNode !== "function") return img;
    imageElementCache.delete(key);
    while(imageElementCache.size >= imageElementCacheLimit){
      imageElementCache.delete(imageElementCache.keys().next().value);
    }
    imageElementCache.set(key, { src, img });
    return img.cloneNode(false);
  }

  return {
    inputs: [],
    outputs: ["layer"],
    defaults: {
      src: "",
      fileName: "",
      mimeType: "",
      imageUrl: "",
      x: 40,
      y: 40,
      width: 320,
      height: 180,
      fit: "contain",
      opacity: 100
    },
    icon: "🖼️",
    run: (node) => {
      // Prioritize URL if provided, otherwise fall back to uploaded src
      const imageUrl = String(node.params?.imageUrl || "").trim();
      const src = imageUrl || String(node.params?.src || "").trim();
      if(!src) return null;

      const wrap = document.createElement("div");
      wrap.style.position = "absolute";
      wrap.style.inset = "0";

      const img = getImageElement(node.id, src);
      img.alt = String(node.params?.fileName || node.name || "Image");
      img.draggable = false;
      img.dataset.boundId = node.id;
      img.style.position = "absolute";
      img.style.left = (Number(node.params?.x) || 0) + "px";
      img.style.top = (Number(node.params?.y) || 0) + "px";
      img.style.width = Math.max(1, Number(node.params?.width) || 320) + "px";
      img.style.height = Math.max(1, Number(node.params?.height) || 180) + "px";
      img.style.objectFit = String(node.params?.fit || "contain");
      img.style.opacity = String(Math.max(0, Math.min(1, (Number(node.params?.opacity) || 100) / 100)));
      img.style.pointerEvents = "none";
      img.style.userSelect = "none";
      img.style.webkitUserDrag = "none";

      wrap.appendChild(img);
      return { el: wrap };
    },
    inspector: (node) => ([
      { k: "src", type: "imageUpload", label: "Image", accept: "image/*" },
      { k: "imageUrl", type: "text", label: "Image URL", placeholder: "https://example.com/image.jpg" },
      {
        k: "fit",
        type: "options",
        label: "Fit",
        options: [
          { label: "Contain", value: "contain" },
          { label: "Cover", value: "cover" },
          { label: "Stretch", value: "fill" }
        ]
      },
      { k: "width", type: "range", label: "Width", min: 10, max: Math.max(2000, Number(node.params.width) || 0), step: 1 },
      { k: "height", type: "range", label: "Height", min: 10, max: Math.max(2000, Number(node.params.height) || 0), step: 1 },
      { k: "x", type: "range", label: "X", min: 0, max: 1200, step: 1 },
      { k: "y", type: "range", label: "Y", min: 0, max: 1200, step: 1 }
    ])
  };
};