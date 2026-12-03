(function(root, factory){
  if(typeof module === "object" && module.exports) module.exports = factory();
  else {
    root.oniwireColorEngine = factory();
    root.oniwireColorEngineSource = `(${factory.toString()})()`;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(){
  const CHANNEL_NAMES = ["r", "g", "b"];
  const HUE_RANGES = [
    { key: "Red", center: 0 },
    { key: "Yellow", center: 60 },
    { key: "Green", center: 120 },
    { key: "Cyan", center: 180 },
    { key: "Blue", center: 240 },
    { key: "Magenta", center: 300 }
  ];

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const numberOr = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const smoothstep = (a, b, value) => {
    if(b <= a) return value <= a ? 0 : 1;
    const t = clamp((value - a) / (b - a), 0, 1);
    return t * t * (3 - (2 * t));
  };
  const srgbToLinear = value => value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
  const linearToSrgb = value => value <= 0.0031308 ? value * 12.92 : 1.055 * Math.pow(value, 1 / 2.4) - 0.055;
  const SRGB_BYTE_TO_LINEAR = Float64Array.from(
    { length: 256 },
    (_, value) => srgbToLinear(value / 255)
  );

  function rgbToHsl(r, g, b){
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    let h = 0;
    let s = 0;
    const l = (max + min) / 2;

    if(delta > 0){
      s = delta / (1 - Math.abs((2 * l) - 1));
      if(max === r) h = 60 * (((g - b) / delta) % 6);
      else if(max === g) h = 60 * (((b - r) / delta) + 2);
      else h = 60 * (((r - g) / delta) + 4);
    }

    return { h: (h + 360) % 360, s, l };
  }

  function hslToRgb(h, s, l){
    const hue = ((h % 360) + 360) % 360;
    const sat = clamp(s, 0, 1);
    const light = clamp(l, 0, 1);
    const c = (1 - Math.abs((2 * light) - 1)) * sat;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = light - (c / 2);
    let rgb;

    if(hue < 60) rgb = [c, x, 0];
    else if(hue < 120) rgb = [x, c, 0];
    else if(hue < 180) rgb = [0, c, x];
    else if(hue < 240) rgb = [0, x, c];
    else if(hue < 300) rgb = [x, 0, c];
    else rgb = [c, 0, x];

    return rgb.map(value => value + m);
  }

  function applyColorCorrector(rgb, params = {}){
    let [r, g, b] = rgb.map(srgbToLinear);
    const temperature = clamp(numberOr(params.temperature, 0), -100, 100) / 100;
    const tint = clamp(numberOr(params.tint, 0), -100, 100) / 100;
    const brightness = clamp(numberOr(params.brightness, 100), 0, 400) / 100;
    const contrast = clamp(numberOr(params.contrast, 100), 0, 400) / 100;
    const saturation = clamp(numberOr(params.saturation, 100), 0, 400) / 100;
    const hue = numberOr(params.hue, 0);

    r *= 1 + (0.25 * temperature);
    b *= 1 - (0.25 * temperature);
    g *= 1 - (0.2 * tint);
    r *= brightness;
    g *= brightness;
    b *= brightness;

    const pivot = 0.18;
    r = pivot + ((r - pivot) * contrast);
    g = pivot + ((g - pivot) * contrast);
    b = pivot + ((b - pivot) * contrast);

    const hsl = rgbToHsl(
      clamp(linearToSrgb(clamp(r, 0, 1)), 0, 1),
      clamp(linearToSrgb(clamp(g, 0, 1)), 0, 1),
      clamp(linearToSrgb(clamp(b, 0, 1)), 0, 1)
    );
    return hslToRgb(hsl.h + hue, hsl.s * saturation, hsl.l);
  }

  function applyGradeChannel(value, params = {}, model = "legacy"){
    const blackpoint = clamp(numberOr(params.blackpoint, 0), 0, 0.999);
    const whitepoint = clamp(numberOr(params.whitepoint, 1), blackpoint + 0.001, 1);
    const lift = clamp(numberOr(params.lift, 0), -1, 1);
    const gamma = clamp(numberOr(params.gamma, 1), 0.01, 10);
    const gain = clamp(numberOr(params.gain, 1), 0, 10);
    const multiply = clamp(numberOr(params.multiply, 1), 0, 10);
    const offset = clamp(numberOr(params.offset, 0), -1, 1);

    let result = (value - blackpoint) / (whitepoint - blackpoint);
    if(model === "standard"){
      result = Math.max(0, (result * (gain - lift) * multiply) + lift + offset);
      return result < 1 ? Math.pow(result, 1 / gamma) : 1 + ((result - 1) / gamma);
    }
    result = ((result * gain) + lift) * multiply + offset;
    result = Math.pow(Math.max(0, result), 1 / gamma);
    return clamp(result, 0, 1);
  }

  function applyGrade(rgb, params = {}){
    const model = params.gradeModel === "standard" ? "standard" : "legacy";
    const master = {
      blackpoint: Number(params.blackpoint) || 0,
      whitepoint: Number(params.whitepoint ?? 1),
      lift: Number(params.lift) || 0,
      gamma: Number(params.gamma ?? 1),
      gain: Number(params.gain ?? 1),
      multiply: Number(params.multiply ?? 1),
      offset: Number(params.offset) || 0
    };

    return rgb.map((value, index) => {
      const channel = CHANNEL_NAMES[index];
      const masterResult = applyGradeChannel(srgbToLinear(value), master, model);
      const channelParams = {
        blackpoint: params[`${channel}Blackpoint`],
        whitepoint: params[`${channel}Whitepoint`],
        lift: params[`${channel}Lift`],
        gamma: params[`${channel}Gamma`],
        gain: params[`${channel}Gain`],
        multiply: params[`${channel}Multiply`],
        offset: params[`${channel}Offset`]
      };
      const hasChannelAdjustment = Object.values(channelParams).some(value => value !== undefined);
      const output = hasChannelAdjustment
        ? applyGradeChannel(masterResult, channelParams, model)
        : masterResult;
      return clamp(linearToSrgb(output), 0, 1);
    });
  }

  function buildGradeLuts(params = {}){
    const model = params.gradeModel === "standard" ? "standard" : "legacy";
    const master = {
      blackpoint: Number(params.blackpoint) || 0,
      whitepoint: Number(params.whitepoint ?? 1),
      lift: Number(params.lift) || 0,
      gamma: Number(params.gamma ?? 1),
      gain: Number(params.gain ?? 1),
      multiply: Number(params.multiply ?? 1),
      offset: Number(params.offset) || 0
    };

    return CHANNEL_NAMES.map(channel => {
      const channelParams = {
        blackpoint: params[`${channel}Blackpoint`],
        whitepoint: params[`${channel}Whitepoint`],
        lift: params[`${channel}Lift`],
        gamma: params[`${channel}Gamma`],
        gain: params[`${channel}Gain`],
        multiply: params[`${channel}Multiply`],
        offset: params[`${channel}Offset`]
      };
      const hasChannelAdjustment = Object.values(channelParams).some(value => value !== undefined);
      const lut = new Float64Array(256);
      for(let value = 0; value < lut.length; value++){
        let result = applyGradeChannel(SRGB_BYTE_TO_LINEAR[value], master, model);
        if(hasChannelAdjustment) result = applyGradeChannel(result, channelParams, model);
        lut[value] = clamp(linearToSrgb(result), 0, 1);
      }
      return lut;
    });
  }

  function getHueRangeWeight(hue, center, width, falloff, saturation){
    if(saturation < 0.015) return 0;
    const distance = Math.abs((((hue - center) + 540) % 360) - 180);
    const halfWidth = clamp(width, 1, 180) / 2;
    const feather = clamp(falloff, 0, halfWidth);
    const edgeWeight = feather === 0
      ? (distance <= halfWidth ? 1 : 0)
      : 1 - smoothstep(halfWidth - feather, halfWidth, distance);
    return edgeWeight * smoothstep(0.015, 0.12, saturation);
  }

  function createHueProcessor(params = {}){
    const masterHue = clamp(numberOr(params.hueMaster, 0), -180, 180);
    const masterSaturation = clamp(numberOr(params.saturationMaster, 100), 0, 200) / 100;
    const masterLightness = clamp(numberOr(params.lightnessMaster, 0), -100, 100) / 100;
    const hasMasterAdjustment = masterHue !== 0 || masterSaturation !== 1 || masterLightness !== 0;
    const smoothRanges = params.rangeBlendMode === "smooth";
    const ranges = HUE_RANGES.map(range => {
      const suffix = range.key;
      return {
        shift: clamp(numberOr(params[`hue${suffix}`], 0), -180, 180),
        saturation: (clamp(numberOr(params[`saturation${suffix}`], 100), 0, 200) / 100) - 1,
        lightness: clamp(numberOr(params[`lightness${suffix}`], 0), -100, 100) / 100,
        center: ((numberOr(params[`range${suffix}Center`], range.center) % 360) + 360) % 360,
        width: numberOr(params[`range${suffix}Width`], 60),
        falloff: numberOr(params[`range${suffix}Falloff`], 12)
      };
    }).filter(range => !smoothRanges || range.shift !== 0 || range.saturation !== 0 || range.lightness !== 0);

    return rgb => {
      const sourceHsl = rgbToHsl(...rgb);
      const masterHsl = hasMasterAdjustment
        ? hslToRgb(sourceHsl.h + masterHue, sourceHsl.s * masterSaturation, sourceHsl.l + masterLightness)
        : rgb;
      const hsl = rgbToHsl(...masterHsl);
      let totalWeight = 0;
      let hueShift = 0;
      let saturationDelta = 0;
      let lightnessDelta = 0;

      for(const range of ranges){
        const weight = getHueRangeWeight(
          hsl.h,
          range.center,
          range.width,
          range.falloff,
          hsl.s
        );
        if(weight <= 0) continue;

        totalWeight += weight;
        hueShift += weight * range.shift;
        saturationDelta += weight * range.saturation;
        lightnessDelta += weight * range.lightness;
      }

      if(totalWeight <= 0) return masterHsl;
      const divisor = smoothRanges ? Math.max(1, totalWeight) : totalWeight;
      return hslToRgb(
        hsl.h + (hueShift / divisor),
        hsl.s * (1 + (saturationDelta / divisor)),
        hsl.l + (lightnessDelta / divisor)
      );
    };
  }

  function applyHueRanges(rgb, params = {}){
    return createHueProcessor(params)(rgb);
  }

  function normalizeCurvePoints(points){
    const normalized = (Array.isArray(points) ? points : [])
      .map(point => Array.isArray(point)
        ? { x: Number(point[0]), y: Number(point[1]) }
        : { x: Number(point?.x), y: Number(point?.y) })
      .filter(point => Number.isFinite(point.x) && Number.isFinite(point.y))
      .map(point => ({ x: clamp(point.x, 0, 1), y: clamp(point.y, 0, 1) }))
      .sort((a, b) => a.x - b.x);

    const unique = [];
    for(const point of normalized){
      if(unique.length && point.x - unique[unique.length - 1].x < 0.0001){
        unique[unique.length - 1] = point;
      }else{
        unique.push(point);
      }
    }
    if(!unique.length || unique[0].x > 0) unique.unshift({ x: 0, y: 0 });
    if(unique[unique.length - 1].x < 1) unique.push({ x: 1, y: 1 });
    return unique;
  }

  function buildCurveLut(points, sampleCount = 1024){
    const knots = normalizeCurvePoints(points);
    const slopes = knots.map((point, index) => {
      if(index === 0) return (knots[1].y - point.y) / (knots[1].x - point.x);
      if(index === knots.length - 1) return (point.y - knots[index - 1].y) / (point.x - knots[index - 1].x);
      const left = (point.y - knots[index - 1].y) / (point.x - knots[index - 1].x);
      const right = (knots[index + 1].y - point.y) / (knots[index + 1].x - point.x);
      if(left * right <= 0) return 0;
      return (left + right) / 2;
    });

    const lut = new Float32Array(Math.max(2, Math.floor(sampleCount)));
    for(let i = 0; i < lut.length; i++){
      const x = i / (lut.length - 1);
      let segment = 0;
      while(segment < knots.length - 2 && x > knots[segment + 1].x) segment++;
      const a = knots[segment];
      const b = knots[segment + 1];
      const width = b.x - a.x;
      const t = width <= 0 ? 0 : (x - a.x) / width;
      const t2 = t * t;
      const t3 = t2 * t;
      const y = ((2 * t3) - (3 * t2) + 1) * a.y
        + ((t3 - (2 * t2) + t) * width * slopes[segment])
        + ((-2 * t3) + (3 * t2)) * b.y
        + ((t3 - t2) * width * slopes[segment + 1]);
      lut[i] = clamp(y, Math.min(a.y, b.y), Math.max(a.y, b.y));
    }
    return lut;
  }

  function getCurvePoints(params, channel){
    const channelPoints = params.curvePoints?.[channel];
    if(Array.isArray(channelPoints)) return channelPoints;

    const prefix = channel === "rgb" ? "curve" : `${channel}Curve`;
    const shadows = clamp(numberOr(params[`${channel}Shadows`], 0), -100, 100);
    const midtones = clamp(numberOr(params[`${channel}Midtones`], 0), -100, 100);
    const highlights = clamp(numberOr(params[`${channel}Highlights`], 0), -100, 100);
    const shadowX = clamp(numberOr(params[`${prefix}ShadowsX`], 25) / 100, 0.01, 0.97);
    const midtoneX = clamp(numberOr(params[`${prefix}MidtonesX`], 50) / 100, shadowX + 0.01, 0.98);
    const highlightX = clamp(numberOr(params[`${prefix}HighlightsX`], 75) / 100, midtoneX + 0.01, 0.99);
    return [
      [0, 0],
      [shadowX, clamp(0.25 + (shadows / 100), 0, 1)],
      [midtoneX, clamp(0.5 + (midtones / 100), 0, 1)],
      [highlightX, clamp(0.75 + (highlights / 100), 0, 1)],
      [1, 1]
    ];
  }

  function sampleCurve(lut, value){
    const t = clamp(value, 0, 1) * (lut.length - 1);
    const lower = Math.floor(t);
    const upper = Math.min(lut.length - 1, lower + 1);
    const mix = t - lower;
    return lut[lower] + ((lut[upper] - lut[lower]) * mix);
  }

  function applyEffect(rgb, effect){
    const type = effect?.type;
    const params = effect?.params || {};
    if(type === "ColorCorrect") return applyColorCorrector(rgb, params);
    if(type === "Grade") return applyGrade(rgb, params);
    if(type === "Hue") return applyHueRanges(rgb, params);
    return rgb;
  }

  function maskValue(maskData, pixelIndex, mode){
    if(!maskData) return 1;
    const offset = pixelIndex * 4;
    const alpha = maskData[offset + 3] / 255;
    if(mode === "alpha") return alpha;
    const r = SRGB_BYTE_TO_LINEAR[maskData[offset]];
    const g = SRGB_BYTE_TO_LINEAR[maskData[offset + 1]];
    const b = SRGB_BYTE_TO_LINEAR[maskData[offset + 2]];
    return ((0.2126 * r) + (0.7152 * g) + (0.0722 * b)) * alpha;
  }

  function applyImageData(imageData, effect, options = {}){
    if(!imageData?.data || !Number.isFinite(imageData.width) || !Number.isFinite(imageData.height)){
      throw new TypeError("Color processing requires valid ImageData.");
    }
    const data = imageData.data;
    const mask = options.maskData?.data || null;
    if(mask && mask.length !== data.length) throw new RangeError("Color mask dimensions must match the source image.");
    const gradeLuts = effect?.type === "Grade" ? buildGradeLuts(effect.params || {}) : null;
    const hueProcessor = effect?.type === "Hue" ? createHueProcessor(effect.params || {}) : null;
    let curveBytes = null;
    if(effect?.type === "Curves"){
      const params = effect.params || {};
      const composite = buildCurveLut(getCurvePoints(params, "rgb"));
      curveBytes = CHANNEL_NAMES.map(channel => {
        const lut = buildCurveLut(getCurvePoints(params, channel));
        return Float64Array.from({ length: 256 }, (_, value) =>
          sampleCurve(composite, sampleCurve(lut, value / 255)) * 255);
      });
    }

    for(let i = 0, pixel = 0; i < data.length; i += 4, pixel++){
      const alpha = data[i + 3];
      if(alpha === 0) continue;
      if(gradeLuts || curveBytes){
        const red = curveBytes ? curveBytes[0][data[i]] : gradeLuts[0][data[i]] * 255;
        const green = curveBytes ? curveBytes[1][data[i + 1]] : gradeLuts[1][data[i + 1]] * 255;
        const blue = curveBytes ? curveBytes[2][data[i + 2]] : gradeLuts[2][data[i + 2]] * 255;
        if(mask){
          const weight = clamp(maskValue(mask, pixel, options.maskMode), 0, 1);
          data[i] = Math.round(data[i] + ((red - data[i]) * weight));
          data[i + 1] = Math.round(data[i + 1] + ((green - data[i + 1]) * weight));
          data[i + 2] = Math.round(data[i + 2] + ((blue - data[i + 2]) * weight));
        }else{
          data[i] = Math.round(red);
          data[i + 1] = Math.round(green);
          data[i + 2] = Math.round(blue);
        }
        continue;
      }
      const original = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
      let result = hueProcessor ? hueProcessor(original) : applyEffect(original, effect);
      if(mask){
        const weight = clamp(maskValue(mask, pixel, options.maskMode), 0, 1);
        result = original.map((value, channel) => value + ((result[channel] - value) * weight));
      }
      data[i] = Math.round(clamp(result[0], 0, 1) * 255);
      data[i + 1] = Math.round(clamp(result[1], 0, 1) * 255);
      data[i + 2] = Math.round(clamp(result[2], 0, 1) * 255);
    }
    return imageData;
  }

  function applyToCanvas(sourceCanvas, effect, options = {}){
    if(!sourceCanvas || !Number.isFinite(sourceCanvas.width) || !Number.isFinite(sourceCanvas.height)){
      throw new TypeError("Color processing requires a source canvas.");
    }
    const canvas = document.createElement("canvas");
    canvas.width = sourceCanvas.width;
    canvas.height = sourceCanvas.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if(!context) throw new Error("Unable to create a canvas context for color processing.");
    context.drawImage(sourceCanvas, 0, 0);

    const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
    let maskData = null;
    if(options.maskCanvas){
      const maskCanvas = document.createElement("canvas");
      maskCanvas.width = canvas.width;
      maskCanvas.height = canvas.height;
      const maskContext = maskCanvas.getContext("2d", { willReadFrequently: true });
      if(!maskContext) throw new Error("Unable to create a canvas context for the color mask.");
      maskContext.drawImage(options.maskCanvas, 0, 0, canvas.width, canvas.height);
      maskData = maskContext.getImageData(0, 0, canvas.width, canvas.height);
    }
    applyImageData(imageData, effect, { maskData, maskMode: options.maskMode });
    context.putImageData(imageData, 0, 0);
    return canvas;
  }

  function applyPipeline(imageData, effects, options = {}){
    if(!Array.isArray(effects)) throw new TypeError("Color pipeline effects must be an array.");
    for(const effect of effects) applyImageData(imageData, effect, options);
    return imageData;
  }

  return Object.freeze({
    COLOR_SPACE: "sRGB display-referred; exposure and tonal grading are evaluated in linear light.",
    CHANNEL_NAMES: Object.freeze(CHANNEL_NAMES.slice()),
    HUE_RANGES: Object.freeze(HUE_RANGES.map(range => Object.freeze({ ...range }))),
    rgbToHsl,
    hslToRgb,
    normalizeCurvePoints,
    buildCurveLut,
    getCurvePoints,
    applyColorCorrector,
    applyGradeChannel,
    applyGrade,
    applyHueRanges,
    applyImageData,
    applyToCanvas,
    applyPipeline
  });
});
