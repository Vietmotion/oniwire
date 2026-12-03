const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const engine = require("../scripts/color-engine");

function imageData(pixels){
  return {
    width: pixels.length,
    height: 1,
    data: new Uint8ClampedArray(pixels.flat())
  };
}

function pixelAt(image, index = 0){
  return Array.from(image.data.slice(index * 4, (index + 1) * 4));
}

test("batched Hue processing matches scalar results for legacy, smooth and masked adjustments", () => {
  const pixels = Array.from({ length: 256 }, (_, i) => [i, (i * 73) % 256, (i * 137) % 256, i % 13 ? 255 : 0]);
  const mask = imageData(pixels.map((_, i) => [i, i, i, i]));
  for(const params of [
    { hueMaster: 35, saturationRed: 140, rangeRedCenter: 355 },
    { rangeBlendMode: "smooth", hueRed: -72, lightnessBlue: 30, rangeBlueWidth: 100 }
  ]){
    for(const useMask of [false, true]){
      const actual = imageData(pixels);
      engine.applyImageData(actual, { type: "Hue", params }, useMask ? { maskData: mask, maskMode: "alpha" } : {});
      pixels.forEach((pixel, index) => {
        if(!pixel[3]) return assert.deepEqual(pixelAt(actual, index), pixel);
        const original = pixel.slice(0, 3).map(value => value / 255);
        const rgb = engine.applyHueRanges(original, params);
        const result = useMask ? rgb.map((value, channel) =>
          original[channel] + ((value - original[channel]) * index / 255)) : rgb;
        assert.deepEqual(pixelAt(actual, index), [...result.map(value => Math.round(Math.max(0, Math.min(1, value)) * 255)), pixel[3]]);
      });
    }
  }
});

function fakeCanvas(width, height, data){
  const canvas = { width, height, data: new Uint8ClampedArray(data) };
  canvas.getContext = () => ({
    drawImage(source){
      canvas.data.set(source.data);
    },
    getImageData(){
      return { width: canvas.width, height: canvas.height, data: canvas.data.slice() };
    },
    putImageData(image){
      canvas.data.set(image.data);
    }
  });
  return canvas;
}

test("color corrector defaults are a pixel identity and preserve alpha", () => {
  const image = imageData([[32, 96, 180, 77], [245, 180, 24, 255]]);
  const original = Array.from(image.data);
  engine.applyImageData(image, { type: "ColorCorrect", params: {} });
  assert.deepEqual(Array.from(image.data), original);
});

test("Grade defaults are an identity and its black and white points normalize the range", () => {
  const neutral = imageData([[0, 64, 255, 91]]);
  engine.applyImageData(neutral, { type: "Grade", params: {} });
  assert.deepEqual(pixelAt(neutral), [0, 64, 255, 91]);

  const normalized = engine.applyGrade([0, 0.75, 1], { blackpoint: 0.25, whitepoint: 0.75 });
  assert.ok(Math.abs(normalized[0]) < 1e-10);
  assert.ok(normalized[1] > 0 && normalized[1] < 1);
  assert.ok(Math.abs(normalized[2] - 1) < 1e-10);
});

test("Grade channel controls adjust only the selected RGB channel", () => {
  const [red, green, blue] = engine.applyGrade([0.5, 0.5, 0.5], { rGain: 2 });
  assert.ok(red > green);
  assert.equal(green, 0.5);
  assert.equal(blue, 0.5);
});

test("standard Grade lift pivots around white and follows the linear grade equation", () => {
  const grade = (value, params) => engine.applyGradeChannel(value, params, "standard");
  assert.ok(Math.abs(grade(0, { lift: 0.2 }) - 0.2) < 1e-12);
  assert.equal(grade(1, { lift: 0.2 }), 1);
  assert.ok(Math.abs(grade(0.5, {
    lift: 0.2, gain: 0.8, multiply: 1.5, offset: 0.1
  }) - 0.75) < 1e-12);
  assert.equal(grade(0.25, { gamma: 2 }), 0.5);
  assert.equal(grade(1.5, { gamma: 2 }), 1.25);
});

test("legacy Grade stays unchanged and standard preserves highlights between master and channel stages", () => {
  assert.equal(engine.applyGradeChannel(0.5, { lift: 0.2 }), 0.7);
  const params = { gain: 2, rGain: 0.5 };
  const legacy = engine.applyGrade([1, 1, 1], params);
  const standard = engine.applyGrade([1, 1, 1], { ...params, gradeModel: "standard" });
  assert.ok(legacy[0] < 0.75);
  assert.ok(Math.abs(standard[0] - 1) < 1e-12);
  assert.ok(standard.slice(1).every(value => Math.abs(value - 1) < 1e-12));
});

test("Grade pixel lookup matches scalar math across the full byte range", () => {
  const params = {
    blackpoint: 0.08,
    whitepoint: 0.92,
    lift: 0.03,
    gamma: 2.3,
    gain: 1.2,
    multiply: 0.9,
    offset: -0.02,
    rGain: 1.1,
    gGamma: 0.8,
    bLift: 0.04
  };
  const pixels = Array.from({ length: 256 }, (_, value) => [
    value,
    255 - value,
    (value * 73) % 256,
    value % 19 === 0 ? 0 : 255
  ]);
  for(const gradeModel of ["legacy", "standard"]){
    const modelParams = { ...params, gradeModel };
    const image = imageData(pixels);
    engine.applyImageData(image, { type: "Grade", params: modelParams });

    const expected = pixels.flatMap(([red, green, blue, alpha]) => {
      if(alpha === 0) return [red, green, blue, alpha];
      const result = engine.applyGrade([red / 255, green / 255, blue / 255], modelParams);
      return [...result.map(value => Math.round(value * 255)), alpha];
    });
    assert.deepEqual(Array.from(image.data), expected);
  }
});

test("Grade masks blend the lookup result with the original pixel", () => {
  for(const gradeModel of ["legacy", "standard"]){
    const image = imageData([[64, 128, 200, 211]]);
    const mask = imageData([[255, 0, 0, 128]]);
    const original = [64, 128, 200];
    const params = { gradeModel, blackpoint: 0.1, whitepoint: 0.9, lift: 0.1, gamma: 1.8 };
    const graded = engine.applyGrade(original.map(value => value / 255), params);

    engine.applyImageData(image, { type: "Grade", params }, { maskData: mask, maskMode: "alpha" });

    const expected = original.map((value, index) => Math.round(value + (((graded[index] * 255) - value) * (128 / 255))));
    assert.deepEqual(pixelAt(image), [...expected, 211]);
  }
});

test("Hue adjustments affect the selected range and wrap around red", () => {
  const params = {
    hueRed: 35,
    saturationRed: 100,
    lightnessRed: 0,
    rangeRedWidth: 60,
    rangeRedFalloff: 10
  };
  const red = engine.applyHueRanges([1, 0, 0], params);
  const blue = engine.applyHueRanges([0, 0, 1], params);
  assert.ok(red[1] > 0.3);
  assert.deepEqual(blue, [0, 0, 1]);
  assert.deepEqual(engine.rgbToHsl(...red).h, 35);
});

test("Hue master controls apply globally before individual color ranges", () => {
  const green = engine.applyHueRanges([0, 1, 0], {
    hueMaster: 30,
    saturationMaster: 100,
    lightnessMaster: 0
  });
  assert.equal(engine.rgbToHsl(...green).h, 150);
});

test("Hue range centers wrap across red and can move independently of other channels", () => {
  const params = { rangeBlendMode: "smooth", hueRed: 40, rangeRedCenter: 350, rangeRedWidth: 40, rangeRedFalloff: 10 };
  const affected = engine.hslToRgb(355, 1, 0.5);
  const outside = engine.hslToRgb(30, 1, 0.5);
  assert.ok(Math.abs(engine.rgbToHsl(...engine.applyHueRanges(affected, params)).h - 35) < 1e-8);
  assert.deepEqual(engine.applyHueRanges(outside, params), outside);
  assert.deepEqual(engine.applyHueRanges(affected, { ...params, rangeRedCenter: -10 }), engine.applyHueRanges(affected, params));
  const yellow = engine.hslToRgb(60, 1, 0.5);
  const moved = engine.applyHueRanges(yellow, { ...params, rangeRedCenter: 60 });
  assert.ok(Math.abs(engine.rgbToHsl(...moved).h - 100) < 1e-8);
});

test("smooth Hue ranges feather adjustments while old projects retain their legacy behavior", () => {
  const params = { hueRed: 40, rangeRedWidth: 60, rangeRedFalloff: 20 };
  const color = engine.hslToRgb(25, 1, 0.5);
  const legacy = engine.rgbToHsl(...engine.applyHueRanges(color, params)).h;
  const smooth = engine.rgbToHsl(...engine.applyHueRanges(color, { ...params, rangeBlendMode: "smooth" })).h;
  assert.ok(legacy > smooth);
  assert.ok(smooth > 25 && smooth < 65);
  const unchanged = { ...params, rangeRedCenter: 0 };
  assert.deepEqual(engine.applyHueRanges(color, params), engine.applyHueRanges(color, unchanged));
});

test("curves preserve endpoints and smoothly remap the middle tonal range", () => {
  const lut = engine.buildCurveLut([[0, 0], [0.5, 0.8], [1, 1]]);
  assert.equal(lut.length, 1024);
  assert.equal(lut[0], 0);
  assert.equal(lut[lut.length - 1], 1);
  assert.ok(lut[512] > 0.75);
});

test("legacy Curves controls keep their defaults and lift the selected channel smoothly", () => {
  const image = imageData([[128, 128, 128, 255]]);
  engine.applyImageData(image, { type: "Curves", params: {} });
  assert.deepEqual(pixelAt(image), [128, 128, 128, 255]);

  const lifted = imageData([[128, 128, 128, 255]]);
  engine.applyImageData(lifted, {
    type: "Curves",
    params: { rgbMidtones: 30, curveShadowsX: 25, curveMidtonesX: 50, curveHighlightsX: 75 }
  });
  assert.ok(pixelAt(lifted)[0] > 128);
  assert.ok(pixelAt(lifted)[1] > 128);
  assert.ok(pixelAt(lifted)[2] > 128);
});

test("Curves channel points are independent of the RGB and other color curves", () => {
  const baseline = { rgbMidtones: 15, curveMidtonesX: 43 };
  const baseImage = imageData([[85, 128, 180, 203]]);
  engine.applyImageData(baseImage, { type: "Curves", params: baseline });
  for(const [channel, index] of [["r", 0], ["g", 1], ["b", 2]]){
    const adjusted = imageData([[85, 128, 180, 203]]);
    engine.applyImageData(adjusted, {
      type: "Curves",
      params: { ...baseline, [`${channel}Midtones`]: 25, [`${channel}CurveMidtonesX`]: 38 }
    });
    const before = pixelAt(baseImage);
    const after = pixelAt(adjusted);
    assert.notEqual(after[index], before[index]);
    for(let i = 0; i < 4; i++){
      if(i !== index) assert.equal(after[i], before[i]);
    }
    assert.deepEqual(engine.getCurvePoints(baseline, "rgb"), engine.getCurvePoints({
      ...baseline, [`${channel}CurveMidtonesX`]: 38
    }, "rgb"));
  }
});

test("Curves compose the RGB and channel curves and blend masks without quantizing early", () => {
  const params = {
    curvePoints: {
      rgb: [[0, 0], [0.5, 0.7], [1, 1]],
      r: [[0, 0], [0.5, 0.6], [1, 1]]
    }
  };
  const rgb = engine.buildCurveLut(engine.getCurvePoints(params, "rgb"));
  const red = engine.buildCurveLut(engine.getCurvePoints(params, "r"));
  const sample = (lut, value) => {
    const t = value * (lut.length - 1);
    const lo = Math.floor(t);
    return lut[lo] + (lut[Math.min(lo + 1, lut.length - 1)] - lut[lo]) * (t - lo);
  };
  const pixels = Array.from({ length: 256 }, (_, value) => [value, value, value, value === 0 ? 0 : 211]);
  const image = imageData(pixels);
  const mask = imageData(pixels.map(() => [255, 0, 0, 128]));
  engine.applyImageData(image, { type: "Curves", params }, { maskData: mask, maskMode: "alpha" });
  for(let value = 1; value < 256; value++){
    const expectedRed = sample(rgb, sample(red, value / 255)) * 255;
    const expectedOther = sample(rgb, value / 255) * 255;
    assert.deepEqual(pixelAt(image, value), [
      Math.round(value + (expectedRed - value) * 128 / 255),
      Math.round(value + (expectedOther - value) * 128 / 255),
      Math.round(value + (expectedOther - value) * 128 / 255),
      211
    ]);
  }
  assert.deepEqual(pixelAt(image, 0), [0, 0, 0, 0]);
});

test("mask blends between the original and corrected pixel without changing alpha", () => {
  const image = imageData([[80, 120, 160, 211], [80, 120, 160, 212]]);
  const mask = imageData([[255, 255, 255, 255], [0, 0, 0, 255]]);
  engine.applyImageData(image, {
    type: "ColorCorrect",
    params: { brightness: 200 }
  }, { maskData: mask, maskMode: "luminance" });
  assert.ok(pixelAt(image, 0)[0] > 80);
  assert.deepEqual(pixelAt(image, 1), [80, 120, 160, 212]);
  assert.equal(pixelAt(image, 0)[3], 211);
});

test("alpha masks blend using opacity rather than mask color", () => {
  const image = imageData([[80, 120, 160, 211]]);
  const mask = imageData([[255, 0, 0, 128]]);
  engine.applyImageData(image, {
    type: "ColorCorrect",
    params: { brightness: 200 }
  }, { maskData: mask, maskMode: "alpha" });
  assert.ok(pixelAt(image)[0] > 80);
  assert.ok(pixelAt(image)[0] < 160);
  assert.equal(pixelAt(image)[3], 211);
});

test("canvas processing uses the same pixel transform as ImageData processing", () => {
  const previousDocument = globalThis.document;
  globalThis.document = { createElement: () => fakeCanvas(1, 1, [0, 0, 0, 0]) };
  try{
    const source = fakeCanvas(1, 1, [80, 120, 160, 211]);
    const result = engine.applyToCanvas(source, {
      type: "ColorCorrect",
      params: { brightness: 150 }
    });
    const expected = imageData([[80, 120, 160, 211]]);
    engine.applyImageData(expected, { type: "ColorCorrect", params: { brightness: 150 } });
    assert.deepEqual(Array.from(result.data), Array.from(expected.data));
  }finally{
    if(previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("standalone embed source initializes the same shared color engine", () => {
  const context = vm.createContext({});
  const source = fs.readFileSync(path.join(__dirname, "../scripts/color-engine.js"), "utf8");
  vm.runInContext(source, context);
  const embeddedEngine = vm.runInContext(context.oniwireColorEngineSource, context);
  assert.equal(typeof embeddedEngine.applyToCanvas, "function");
  assert.equal(embeddedEngine.COLOR_SPACE, engine.COLOR_SPACE);
  const effect = { type: "Grade", params: { gradeModel: "standard", lift: 0.2, rGain: 0.7 } };
  const local = imageData([[20, 128, 255, 180]]);
  const embedded = imageData([[20, 128, 255, 180]]);
  engine.applyImageData(local, effect);
  embeddedEngine.applyImageData(embedded, effect);
  assert.deepEqual(pixelAt(embedded), pixelAt(local));
  const hue = { type: "Hue", params: { rangeBlendMode: "smooth", hueRed: 35, rangeRedCenter: 350 } };
  const localHue = imageData([[255, 0, 40, 211]]);
  const embeddedHue = imageData([[255, 0, 40, 211]]);
  engine.applyImageData(localHue, hue);
  embeddedEngine.applyImageData(embeddedHue, hue);
  assert.deepEqual(pixelAt(embeddedHue), pixelAt(localHue));
});
