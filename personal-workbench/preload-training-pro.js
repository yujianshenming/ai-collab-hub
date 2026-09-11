"use strict";

const { installProAutopilotBridge } = require("./training-pro-autopilot-bridge.js");

try {
  installProAutopilotBridge(window);
} catch {
  // Non-Pro pages intentionally continue without the bridge.
}
