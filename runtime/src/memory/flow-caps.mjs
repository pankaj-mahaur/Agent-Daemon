// The flows presets' caps (flows/tiers.json `presets`), copied so the memory server's flows pack
// carries no flows code (a test keeps it equal to tiers.json; AD_UPDATE_GOLDEN=1 rewrites it).

export default Object.freeze({
  "build": {
    "wave": 3,
    "perRun": 12,
    "rounds": 2,
    "perRound": null,
    "parts": null
  },
  "iterate": {
    "wave": 3,
    "perRun": 26,
    "rounds": 5,
    "perRound": 5,
    "parts": null
  },
  "critique": {
    "wave": 3,
    "perRun": 9,
    "rounds": 1,
    "perRound": null,
    "parts": null
  },
  "parallel": {
    "wave": 3,
    "perRun": 18,
    "rounds": 2,
    "perRound": null,
    "parts": 6
  },
  "fix": {
    "wave": 3,
    "perRun": 8,
    "rounds": 1,
    "perRound": null,
    "parts": null
  },
  "project": {
    "wave": 3,
    "perRun": 24,
    "rounds": 5,
    "perRound": 4,
    "parts": null
  }
});
