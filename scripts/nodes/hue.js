window.createOniwireHueNodeDef = function createOniwireHueNodeDef({ renderColorNodeLayer }){
  const ranges = ["Red", "Yellow", "Green", "Cyan", "Blue", "Magenta"];
  const defaults = {
    range: "Master",
    rangeBlendMode: "smooth",
    hueMaster: 0,
    saturationMaster: 100,
    lightnessMaster: 0
  };
  for(const range of ranges){
    defaults[`hue${range}`] = 0;
    defaults[`saturation${range}`] = 100;
    defaults[`lightness${range}`] = 0;
    defaults[`range${range}Width`] = 60;
    defaults[`range${range}Falloff`] = 12;
  }

  return {
    inputs: ["in", "mask"],
    outputs: ["layer"],
    defaults,
    icon: "🌈",
    run: (node, inputs) => {
      const source = inputs.in?.el;
      if(!source) return null;
      return renderColorNodeLayer(source, {
        type: "Hue",
        params: node.params
      }, inputs.mask || null);
    },
    inspector: () => ([
      {
        k: "range",
        type: "select",
        label: "Color Range",
        options: ["Master", ...ranges]
      },
      {
        k: "rangeBlendMode",
        type: "select",
        label: "Range Blend",
        options: [{ value: "legacy", label: "Legacy" }, { value: "smooth", label: "Smooth" }]
      },
      { type: "hueRangeEditor", label: "Color Range", showIf: node => ranges.includes(node.params.range) },
      { k: "hueMaster", type: "range", label: "Hue Shift", min: -180, max: 180, step: 1, showIf: { k: "range", equals: "Master" } },
      { k: "saturationMaster", type: "range", label: "Saturation", min: 0, max: 200, step: 1, showIf: { k: "range", equals: "Master" } },
      { k: "lightnessMaster", type: "range", label: "Lightness", min: -100, max: 100, step: 1, showIf: { k: "range", equals: "Master" } },
      ...ranges.flatMap(range => [
        { k: `hue${range}`, type: "range", label: "Hue Shift", min: -180, max: 180, step: 1, showIf: { k: "range", equals: range } },
        { k: `saturation${range}`, type: "range", label: "Saturation", min: 0, max: 200, step: 1, showIf: { k: "range", equals: range } },
        { k: `lightness${range}`, type: "range", label: "Lightness", min: -100, max: 100, step: 1, showIf: { k: "range", equals: range } },
        { k: `range${range}Width`, type: "range", label: "Range Width", min: 20, max: 120, step: 1, showIf: { k: "range", equals: range } },
        { k: `range${range}Falloff`, type: "range", label: "Feather", min: 0, max: 60, step: 1, showIf: { k: "range", equals: range } }
      ])
    ])
  };
};
