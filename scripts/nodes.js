window.createOniwireNodeDefsApi = function createOniwireNodeDefsApi(deps){
	const {
		normalizeRampStops,
		ensureMotionStyles,
		measureLayerBounds,
		propagateMotionFlag,
		clamp,
		parseHexColor,
		resolveGradientMetaFromEl,
		resolveMaskMetaFromEl,
		buildRampMaskUrl,
		buildGradientMaskUrl,
		buildShapeMaskUrl,
		hasMotionFlag,
		startLiveMaskUpdate,
		getOutputDuration,
		getCanvasSize,
		renderColorNodeLayer,
		cloneLayerForMotion,
		cloneLayerForStylize,
		getWires
	} = deps;

	const basicNodes = {
		Color: window.createOniwireColorNodeDef(),
		Gradient: window.createOniwireGradientNodeDef({ normalizeRampStops }),
		Particle: window.createOniwireParticleNodeDef({ getCanvasSize, measureLayerBounds }),
		Ramp: window.createOniwireRampNodeDef({ normalizeRampStops })
	};

	const shapeTextNodes = {
		Shape: window.createOniwireShapeNodeDef(),
		Text: window.createOniwireTextNodeDef(),
		Image: window.createOniwireImageNodeDef(),
		GenerateImage: window.createOniwireGenerateImageNodeDef({ getWires }),
		GenerateVideo: window.createOniwireGenerateVideoNodeDef(),
		Pen: window.createOniwirePenNodeDef()
	};

	const motionGlowNodes = {
		MotionIn: window.createOniwireMotionInNodeDef({ cloneLayerForMotion, ensureMotionStyles, measureLayerBounds, clamp, getOutputDuration }),
		Motion: window.createOniwireMotionNodeDef({ cloneLayerForMotion, ensureMotionStyles, measureLayerBounds, clamp, getOutputDuration }),
		MotionOut: window.createOniwireMotionOutNodeDef({ cloneLayerForMotion, ensureMotionStyles, measureLayerBounds, clamp, getOutputDuration }),
		Blur: window.createOniwireBlurNodeDef({
			propagateMotionFlag,
			clamp,
			getCanvasSize,
			normalizeRampStops,
			resolveGradientMetaFromEl,
			resolveMaskMetaFromEl,
			buildRampMaskUrl,
			buildGradientMaskUrl,
			buildShapeMaskUrl,
			hasMotionFlag,
			startLiveMaskUpdate
		}),
		Erode: window.createOniwireErodeNodeDef({ propagateMotionFlag, clamp }),
		Mirror: window.createOniwireKaleiNodeDef({ propagateMotionFlag, getCanvasSize }),
		Kalei: window.createOniwireKaleiNodeDef({ propagateMotionFlag, getCanvasSize }),
		Glow: window.createOniwireGlowNodeDef({ propagateMotionFlag, clamp, parseHexColor }),
		ColorCorrect: window.createOniwireColorCorrectNodeDef({ renderColorNodeLayer }),
		Grade: window.createOniwireGradeNodeDef({ renderColorNodeLayer }),
		Hue: window.createOniwireHueNodeDef({ renderColorNodeLayer }),
		Curves: window.createOniwireCurvesNodeDef({ renderColorNodeLayer }),
		Stylize: window.createOniwireStylizeNodeDef({
			propagateMotionFlag,
			clamp,
			getCanvasSize,
			normalizeRampStops,
			resolveGradientMetaFromEl,
			resolveMaskMetaFromEl,
			buildRampMaskUrl,
			buildGradientMaskUrl,
			buildShapeMaskUrl,
			hasMotionFlag,
			startLiveMaskUpdate,
			cloneLayerForStylize
		})
	};

	return {
		basicNodes,
		shapeTextNodes,
		motionGlowNodes
	};
};
