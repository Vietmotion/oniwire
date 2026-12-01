window.oniwireShapeGeometry = (() => {
  const MIN_STAR_POINTS = 3;
  const MAX_STAR_POINTS = 256;
  const DEFAULT_STAR_POINTS = 5;
  const MIN_STAR_INNER_RADIUS = 10;
  const MAX_STAR_INNER_RADIUS = 99;
  const DEFAULT_STAR_INNER_RADIUS = 38;

  function normalizeStarPoints(value){
    const points = Number(value);
    if(!Number.isFinite(points)) return DEFAULT_STAR_POINTS;
    return Math.max(MIN_STAR_POINTS, Math.min(MAX_STAR_POINTS, Math.round(points)));
  }

  function normalizeStarInnerRadius(value){
    const radius = Number(value);
    if(!Number.isFinite(radius)) return DEFAULT_STAR_INNER_RADIUS;
    return Math.max(MIN_STAR_INNER_RADIUS, Math.min(MAX_STAR_INNER_RADIUS, Math.round(radius)));
  }

  function normalizeStarParams(params = {}){
    return {
      starPoints: normalizeStarPoints(params.starPoints),
      starInnerRadius: normalizeStarInnerRadius(params.starInnerRadius)
    };
  }

  function getStarPoints(width, height, centerX, centerY, params = {}){
    const w = Math.max(1, Number(width) || 1);
    const h = Math.max(1, Number(height) || 1);
    const cx = Number.isFinite(Number(centerX)) ? Number(centerX) : w / 2;
    const cy = Number.isFinite(Number(centerY)) ? Number(centerY) : h / 2;
    const { starPoints, starInnerRadius } = normalizeStarParams(params);
    const rx = w / 2;
    const ry = h / 2;
    const innerScale = starInnerRadius / 100;
    const result = [];

    for(let i = 0; i < starPoints * 2; i++){
      const angle = -Math.PI / 2 + (Math.PI * i / starPoints);
      const radiusScale = i % 2 === 0 ? 1 : innerScale;
      result.push([
        cx + (Math.cos(angle) * rx * radiusScale),
        cy + (Math.sin(angle) * ry * radiusScale)
      ]);
    }

    return result;
  }

  return Object.freeze({
    DEFAULT_STAR_POINTS,
    DEFAULT_STAR_INNER_RADIUS,
    MIN_STAR_POINTS,
    MAX_STAR_POINTS,
    MIN_STAR_INNER_RADIUS,
    MAX_STAR_INNER_RADIUS,
    normalizeStarPoints,
    normalizeStarInnerRadius,
    normalizeStarParams,
    getStarPoints
  });
})();
