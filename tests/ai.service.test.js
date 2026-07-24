import test from "node:test";
import assert from "node:assert/strict";
import {
  inferIncidentDescription,
  applyIncidentContextFallback,
  inferAuthorityDecision,
} from "../src/services/ai.service.js";

test("inferIncidentDescription combines image evidence and resident text", () => {
  const description = inferIncidentDescription({
    message: "It is blocking the drains",
    imageAnalysis: {
      summary: "Mixed waste dumped near a roadside drain.",
      blockedDrain: "true",
      floodRisk: "high",
      severity: "high",
    },
  });

  assert.match(description, /Mixed waste dumped near a roadside drain/i);
  assert.match(description, /blocking the drains/i);
  assert.match(description, /high flood risk/i);
});

test("applyIncidentContextFallback fills description and clears missing fields", () => {
  const parsed = applyIncidentContextFallback(
    {
      intent: "REPORT_INCIDENT",
      status: "collecting_information",
      data: {
        location: "Madina near shell station",
      },
      missingFields: ["description"],
      nextQuestion:
        "Please describe the problem in a short sentence so I can complete the report.",
      userResponse:
        "Please describe the problem in a short sentence so I can complete the report.",
    },
    {
      message: "It is causing flooding",
      conversation: {
        data: {
          location: "Madina near shell station",
        },
      },
      imageAnalysis: {
        summary: "Mixed waste dumped near a roadside drain.",
        blockedDrain: "true",
        floodRisk: "high",
        severity: "high",
      },
    },
  );

  assert.ok(parsed.data.description);
  assert.ok(parsed.data.imageReceived === true);
  assert.equal(parsed.missingFields.length, 0);
  assert.equal(parsed.status, "completed");
});

test("inferAuthorityDecision routes flood-risk incidents to NADMO", () => {
  const decision = inferAuthorityDecision({
    message: "It is blocking the drains and causing flooding",
    imageAnalysis: {
      blockedDrain: "true",
      floodRisk: "high",
      severity: "high",
      summary: "Waste is blocking a drain near a public road.",
    },
  });

  assert.equal(decision.action, "ESCALATE");
  assert.equal(decision.authority, "NADMO");
});
