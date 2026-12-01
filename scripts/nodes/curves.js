window.createOniwireCurvesNodeDef = function createOniwireCurvesNodeDef({ renderColorNodeLayer }){
  return {
    inputs: ["in", "mask"],
    outputs: ["layer"],
    defaults: {
      mode: "RGB",
      rgbShadows: 0,
      rgbMidtones: 0,
      rgbHighlights: 0,
      curveShadowsX: 25,
      curveMidtonesX: 50,
      curveHighlightsX: 75,
      rShadows: 0,
      rMidtones: 0,
      rHighlights: 0,
      gShadows: 0,
      gMidtones: 0,
      gHighlights: 0,
      bShadows: 0,
      bMidtones: 0,
      bHighlights: 0
    },
    icon: "📈",
    run: (node, inputs) => {
      const source = inputs.in?.el;
      if(!source) return null;
      return renderColorNodeLayer(source, {
        type: "Curves",
        params: node.params
      }, inputs.mask || null);
    },
    inspector: () => ([
      {
        k: "mode",
        type: "options",
        label: "Mode",
        options: [
          { label: "RGB", value: "RGB" },
          { label: "R", value: "R" },
          { label: "G", value: "G" },
          { label: "B", value: "B" }
        ]
      },
      { k: "curveGraph", type: "curvesGraph", label: "Curve" },
      { k: "rgbShadows", type: "range", label: "RGB Shadows", min: -100, max: 100, step: 1, showIf: { k: "mode", equals: "RGB" } },
      { k: "rgbMidtones", type: "range", label: "RGB Midtones", min: -100, max: 100, step: 1, showIf: { k: "mode", equals: "RGB" } },
      { k: "rgbHighlights", type: "range", label: "RGB Highlights", min: -100, max: 100, step: 1, showIf: { k: "mode", equals: "RGB" } },
      { k: "rShadows", type: "range", label: "Red Shadows", min: -100, max: 100, step: 1, showIf: { k: "mode", equals: "R" } },
      { k: "rMidtones", type: "range", label: "Red Midtones", min: -100, max: 100, step: 1, showIf: { k: "mode", equals: "R" } },
      { k: "rHighlights", type: "range", label: "Red Highlights", min: -100, max: 100, step: 1, showIf: { k: "mode", equals: "R" } },
      { k: "gShadows", type: "range", label: "Green Shadows", min: -100, max: 100, step: 1, showIf: { k: "mode", equals: "G" } },
      { k: "gMidtones", type: "range", label: "Green Midtones", min: -100, max: 100, step: 1, showIf: { k: "mode", equals: "G" } },
      { k: "gHighlights", type: "range", label: "Green Highlights", min: -100, max: 100, step: 1, showIf: { k: "mode", equals: "G" } },
      { k: "bShadows", type: "range", label: "Blue Shadows", min: -100, max: 100, step: 1, showIf: { k: "mode", equals: "B" } },
      { k: "bMidtones", type: "range", label: "Blue Midtones", min: -100, max: 100, step: 1, showIf: { k: "mode", equals: "B" } },
      { k: "bHighlights", type: "range", label: "Blue Highlights", min: -100, max: 100, step: 1, showIf: { k: "mode", equals: "B" } }
    ])
  };
};
