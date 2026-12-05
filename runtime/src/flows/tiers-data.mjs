// Generated from flows/tiers.json (a test checks they match): the tier table as a module, so
// server/flows.mjs needs no JSON file beside it.

export default Object.freeze({
  "families": [
    "haiku",
    "sonnet",
    "opus",
    "fable"
  ],
  "aliases": {
    "haiku": "haiku",
    "sonnet": "sonnet",
    "opus": "opus"
  },
  "efforts": [
    "low",
    "medium",
    "high",
    "xhigh"
  ],
  "tiers": {
    "fast": {
      "effort": "low"
    },
    "balanced": {
      "effort": "medium"
    },
    "deep": {
      "effort": "high"
    },
    "max": {
      "effort": "xhigh"
    },
    "inherit": {
      "effort": null
    }
  },
  "roles": [
    "scout",
    "planner",
    "implementer",
    "implementer-skills",
    "tester",
    "reviewer",
    "validator",
    "evaluator",
    "integrator",
    "researcher"
  ],
  "profiles": {
    "default": {
      "scout": "fast",
      "planner": "deep",
      "implementer": "balanced",
      "tester": "fast",
      "reviewer": "deep",
      "validator": "deep",
      "evaluator": "fast",
      "integrator": "balanced",
      "researcher": "balanced",
      "ceiling": "deep"
    },
    "quality": {
      "scout": "balanced",
      "planner": "max",
      "implementer": "deep",
      "tester": "fast",
      "reviewer": "deep",
      "validator": "deep",
      "evaluator": "balanced",
      "integrator": "deep",
      "researcher": "deep",
      "ceiling": "max"
    },
    "budget": {
      "scout": "fast",
      "planner": "balanced",
      "implementer": "balanced",
      "tester": "fast",
      "reviewer": "balanced",
      "validator": "balanced",
      "evaluator": "fast",
      "integrator": "balanced",
      "researcher": "fast",
      "ceiling": "balanced"
    },
    "inherit": {
      "scout": "inherit",
      "planner": "inherit",
      "implementer": "inherit",
      "tester": "inherit",
      "reviewer": "inherit",
      "validator": "inherit",
      "evaluator": "inherit",
      "integrator": "inherit",
      "researcher": "inherit",
      "ceiling": "inherit"
    }
  },
  "presets": {
    "build": {
      "script": "build-run",
      "wave": 3,
      "perRound": null,
      "perRun": 12,
      "rounds": 2
    },
    "iterate": {
      "script": "iterate-run",
      "wave": 3,
      "perRound": 5,
      "perRun": 26,
      "rounds": 5
    },
    "critique": {
      "script": "critique-run",
      "wave": 3,
      "perRound": null,
      "perRun": 9,
      "rounds": 1
    },
    "parallel": {
      "script": "parallel-run",
      "wave": 3,
      "perRound": null,
      "perRun": 18,
      "rounds": 2,
      "parts": 6
    },
    "fix": {
      "script": "fix-run",
      "wave": 3,
      "perRound": null,
      "perRun": 8,
      "rounds": 1
    },
    "project": {
      "script": "project-run",
      "wave": 3,
      "perRound": 4,
      "perRun": 24,
      "rounds": 5
    }
  }
});
