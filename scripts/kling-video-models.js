(function(root){
  const models = {
    "kling-3.0": {
      label: "Kling 3.0", maxDuration: 15, resolutions: ["720p", "1080p", "4k"],
      maxPrompt: 3072, audioSetting: true
    },
    "kling-2.6": {
      label: "Kling 2.6", maxDuration: 10, durations: [5, 10], resolutions: ["720p", "1080p"],
      maxPrompt: 2500, audioSetting: true
    },
    "kling-4.0-flash": {
      label: "Kling 4.0 Flash", maxDuration: 20, resolutions: ["720p"],
      maxPrompt: 11000, audioSetting: false
    },
    "kling-4.0": {
      label: "Kling 4.0", maxDuration: 30, resolutions: ["720p", "1080p", "4k"],
      maxPrompt: 11000, audioSetting: false
    }
  };
  const defaultModel = "kling-3.0";
  function getModel(id){
    if(id === undefined) id = defaultModel;
    return typeof id === "string" && Object.prototype.hasOwnProperty.call(models, id) ? models[id] : null;
  }
  function adjustForModel(params){
    const model = getModel(params.model);
    if(!model) throw new Error("Invalid video model.");
    const changed = [];
    const duration = Number(params.duration);
    if(!Number.isInteger(duration) || duration < 3 || duration > model.maxDuration || (model.durations && !model.durations.includes(duration))){
      params.duration = 5;
      changed.push("duration");
    }
    if(!model.resolutions.includes(params.resolution)){
      params.resolution = "720p";
      changed.push("resolution");
    }
    if(!model.audioSetting || (params.model === "kling-2.6" && params.resolution === "720p" && params.audio === "native")){
      if(params.audio !== "off"){
        params.audio = "off";
        changed.push("audio");
      }
    }
    return changed;
  }
  const api = { models, defaultModel, getModel, adjustForModel };
  if(typeof module !== "undefined" && module.exports) module.exports = api;
  else root.oniwireKlingVideoModels = api;
})(globalThis);
