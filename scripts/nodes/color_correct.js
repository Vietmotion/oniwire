window.createOniwireColorCorrectNodeDef = function createOniwireColorCorrectNodeDef({ renderColorNodeLayer }){
  return {
    inputs: ["in", "mask"],
    outputs: ["layer"],
    defaults: { brightness: 100, contrast: 100, saturation: 100, hue: 0, temperature: 0, tint: 0 },
    icon: "🎨",
    run: (node, inputs) => {
      const source = inputs.in?.el;
      if(!source) return null;
      return renderColorNodeLayer(source, {
        type: "ColorCorrect",
        params: node.params
      }, inputs.mask || null);
    },
    inspector: () => ([
      { k: "brightness", type: "range", label: "Brightness", min: 0, max: 200, step: 1 },
      { k: "contrast", type: "range", label: "Contrast", min: 0, max: 200, step: 1 },
      { k: "saturation", type: "range", label: "Saturation", min: 0, max: 200, step: 1 },
      { k: "hue", type: "range", label: "Hue Rotate", min: -180, max: 180, step: 1 },
      { k: "temperature", type: "range", label: "Temperature", min: -100, max: 100, step: 1 },
      { k: "tint", type: "range", label: "Tint", min: -100, max: 100, step: 1 }
    ])
  };
};
