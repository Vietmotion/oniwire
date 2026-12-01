window.createOniwireGradeNodeDef = function createOniwireGradeNodeDef({ renderColorNodeLayer }){
  const identity = {
    blackpoint: 0,
    whitepoint: 1,
    lift: 0,
    gamma: 1,
    gain: 1,
    multiply: 1,
    offset: 0
  };
  const defaults = { channel: "Master", gradeModel: "standard", ...identity };
  for(const channel of ["r", "g", "b"]){
    for(const [key, value] of Object.entries(identity)){
      defaults[`${channel}${key[0].toUpperCase()}${key.slice(1)}`] = value;
    }
  }

  const controls = [
    { key: "blackpoint", label: "Black Point", min: 0, max: 1, step: 0.01 },
    { key: "whitepoint", label: "White Point", min: 0, max: 1, step: 0.01 },
    { key: "lift", label: "Lift", min: -1, max: 1, step: 0.001 },
    { key: "gamma", label: "Gamma", min: 0.1, max: 3, step: 0.01 },
    { key: "gain", label: "Gain", min: 0, max: 3, step: 0.01 },
    { key: "multiply", label: "Multiply", min: 0, max: 3, step: 0.01 },
    { key: "offset", label: "Offset", min: -1, max: 1, step: 0.01 }
  ];

  function gradeControl(control, prefix, channel, node){
    const key = prefix ? `${prefix}${control.key[0].toUpperCase()}${control.key.slice(1)}` : control.key;
    const limit = control.key === "lift"
      ? Math.max(0.1, Math.min(1, Math.ceil(Math.abs(Number(node?.params?.[key]) || 0) * 1000) / 1000))
      : null;
    return {
      k: key,
      type: "range",
      label: control.label,
      min: control.min,
      max: control.max,
      step: control.step,
      ...(limit === null ? {} : { sliderMin: -limit, sliderMax: limit }),
      showIf: { k: "channel", equals: channel }
    };
  }

  return {
    inputs: ["in", "mask"],
    outputs: ["layer"],
    defaults,
    resetChannel: params => {
      const prefix = { Red: "r", Green: "g", Blue: "b" }[params.channel] || "";
      for(const [key, value] of Object.entries(identity)){
        params[prefix ? `${prefix}${key[0].toUpperCase()}${key.slice(1)}` : key] = value;
      }
    },
    icon: "🎚️",
    run: (node, inputs) => {
      const source = inputs.in?.el;
      if(!source) return null;
      return renderColorNodeLayer(source, {
        type: "Grade",
        params: node.params
      }, inputs.mask || null);
    },
    inspector: node => ([
      {
        k: "gradeModel",
        type: "select",
        label: "Model",
        options: [
          { label: "Legacy", value: "legacy" },
          { label: "Standard", value: "standard" }
        ]
      },
      {
        k: "channel",
        type: "options",
        label: "Channel",
        options: [
          { label: "Master", value: "Master" },
          { label: "Red", value: "Red" },
          { label: "Green", value: "Green" },
          { label: "Blue", value: "Blue" }
        ]
      },
      ...controls.map(control => gradeControl(control, "", "Master", node)),
      ...["r", "g", "b"].flatMap((key, index) => {
        const channel = ["Red", "Green", "Blue"][index];
        return controls.map(control => gradeControl(control, key, channel, node));
      }),
      { type: "actionButtons", label: "Reset", buttons: [{ id: "gradeResetChannel", label: "Reset selected channel" }] }
    ])
  };
};
