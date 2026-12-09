import { assert, describe, it } from "@effect/vitest";

import {
  T2_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T2_CODE_ORCHESTRATION_INSTRUCTIONS,
  t2AcpPromptWithInstructions,
  t2OrchestrationPrompt,
  t2OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("T2 device instructions", () => {
  it("reach OpenCode and Cursor only when the session holds device access", () => {
    assert.include(t2OrchestrationSystemPrompt(true, true), T2_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(t2OrchestrationSystemPrompt(true, false), "## T2 Code devices");
    assert.isUndefined(t2OrchestrationSystemPrompt(false, true));

    const firstRun = (hasDeviceTools: boolean) =>
      t2OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT2Mcp: true,
        hasDeviceTools,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      });
    assert.include(firstRun(true), T2_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(firstRun(false), "## T2 Code devices");

    const laterRun = (deviceInstructionsDelivered: boolean) =>
      t2OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT2Mcp: true,
        hasDeviceTools: true,
        orchestrationDelivered: true,
        deviceInstructionsDelivered,
      });
    assert.include(laterRun(false), T2_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(laterRun(false), T2_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(laterRun(true), "Check the login screen.");

    // A provider's own guidance reaches a conversation that already had the rest.
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t2OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT2Mcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T2_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = { interactionMode: "default", hasT2Mcp: true, hasDeviceTools: false } as const;
    const withDevices = t2AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    assert.include(withDevices, T2_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      t2AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(t2AcpPromptWithInstructions({ prompt: "Hi.", state }), "## T2 Code devices");
    const withProxy = t2AcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(t2AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });
});
