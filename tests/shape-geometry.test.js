const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const window = {};
vm.runInNewContext(fs.readFileSync(require.resolve("../scripts/shape-geometry.js"), "utf8"), { window });
const geometry = window.oniwireShapeGeometry;
const plain = value => JSON.parse(JSON.stringify(value));

test("star geometry defaults to five points and the regular-star inner radius", () => {
  const params = geometry.normalizeStarParams({});
  const points = geometry.getStarPoints(100, 100, 50, 50, params);
  assert.deepEqual(plain(params), { starPoints: 5, starInnerRadius: 38 });
  assert.equal(points.length, 10);
  assert.ok(Math.abs(points[0][0] - 50) < 1e-10);
  assert.ok(Math.abs(points[0][1]) < 1e-10);
  assert.ok(Math.abs(Math.hypot(points[1][0] - 50, points[1][1] - 50) - 19) < 1e-10);
});

test("star geometry uses the configured point count and inner radius", () => {
  const points = geometry.getStarPoints(200, 100, 100, 50, { starPoints: 8, starInnerRadius: 60 });
  assert.equal(points.length, 16);
  const normalizedInnerRadius = Math.hypot((points[1][0] - 100) / 100, (points[1][1] - 50) / 50);
  assert.ok(Math.abs(normalizedInnerRadius - 0.6) < 1e-10);
});

test("star settings are rounded and clamped to supported ranges", () => {
  assert.deepEqual(plain(geometry.normalizeStarParams({ starPoints: 2, starInnerRadius: 120 })), {
    starPoints: 3,
    starInnerRadius: 99
  });
  assert.deepEqual(plain(geometry.normalizeStarParams({ starPoints: 300, starInnerRadius: 5 })), {
    starPoints: 256,
    starInnerRadius: 10
  });
  assert.equal(geometry.getStarPoints(100, 100, 50, 50, { starPoints: 256 }).length, 512);
});
