window.createOniwireGenerateImageNodeDef = function createOniwireGenerateImageNodeDef({ getWires = () => [] } = {}){
  const image = window.createOniwireImageNodeDef();
  const getDownload = (node) => {
    const src = String(node.params?.src || "");
    const match = /^data:image\/(png|jpeg|webp);base64,/i.exec(src);
    if(!match) return null;
    const ext = match[1].toLowerCase() === "jpeg" ? "jpg" : match[1].toLowerCase();
    const name = String(node.params?.fileName || "kling-image").trim().replace(/[\\/:*?"<>|]+/g, "_") || "kling-image";
    return { href: src, fileName: `${name}.${ext}` };
  };
  return {
    inputs: (node) => {
      let highestRef = 0;
      for(const wire of getWires()){
        if(String(wire.to?.nodeId) !== String(node.id)) continue;
        const match = /^ref([1-9]|10)$/.exec(String(wire.to?.port || ""));
        if(match) highestRef = Math.max(highestRef, Number(match[1]));
      }
      const count = Math.min(10, highestRef + 1);
      return ["prompt", ...Array.from({ length: count }, (_, i) => `ref${i + 1}`)];
    },
    outputs: ["layer"],
    defaults: {
      ...image.defaults,
      prompt: "",
      resolution: "2k",
      aspectRatio: "1:1"
    },
    icon: "✨",
    run: image.run,
    getDownload,
    download: (node) => {
      const download = getDownload(node);
      if(!download) throw new Error("No generated image to download.");
      const link = document.createElement("a");
      link.href = download.href;
      link.download = download.fileName;
      document.body.appendChild(link);
      try { link.click(); }
      finally { link.remove(); }
    },
    inspector: (node) => ([
      { k: "prompt", type: "textarea", label: "Prompt (unless connected)" },
      { k: "resolution", type: "select", label: "Resolution", options: ["2k", "4k", "8k"] },
      { k: "aspectRatio", type: "select", label: "Aspect ratio", options: ["auto", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"] },
      { type: "actionButtons", label: "Kling", buttons: [
        { id: "generateImage", label: "Generate (uses credit)" },
        { id: "downloadGeneratedImage", label: "Download image" }
      ] },
      { k: "fit", type: "options", label: "Fit", options: ["contain", "cover", { label: "Stretch", value: "fill" }] },
      { k: "width", type: "range", label: "Width", min: 10, max: Math.max(2000, Number(node.params.width) || 0), step: 1 },
      { k: "height", type: "range", label: "Height", min: 10, max: Math.max(2000, Number(node.params.height) || 0), step: 1 },
      { k: "opacity", type: "range", label: "Opacity", min: 0, max: 100, step: 1 },
      { k: "x", type: "range", label: "X", min: 0, max: 1200, step: 1 },
      { k: "y", type: "range", label: "Y", min: 0, max: 1200, step: 1 }
    ])
  };
};
