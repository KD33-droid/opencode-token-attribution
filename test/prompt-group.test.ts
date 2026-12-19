import { groupStepsByPrompt } from "../src/report/prompt-group.ts";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

describe("groupStepsByPrompt", () => {
  it("groups steps with same promptKey", () => {
    const steps = [
      { sessionID: "s1", assistantMessageID: "m1", stepKey: "s1:m1", promptKey: "p1", at: 1 },
      { sessionID: "s1", assistantMessageID: "m2", stepKey: "s1:m2", promptKey: "p1", at: 2 },
      { sessionID: "s1", assistantMessageID: "m3", stepKey: "s1:m3", promptKey: "p2", at: 3 },
    ];
    const g = groupStepsByPrompt(steps);
    assert.equal(g.length, 2);
    assert.equal(g[0].steps.length, 2);
    assert.equal(g[1].steps.length, 1);
  });
  it("isolates sessions", () => {
    const steps = [
      { sessionID: "s1", assistantMessageID: "m1", stepKey: "s1:m1", promptKey: "p1", at: 1 },
      { sessionID: "s2", assistantMessageID: "m2", stepKey: "s2:m2", promptKey: "p1", at: 2 },
    ];
    const g = groupStepsByPrompt(steps);
    assert.equal(g.length, 2);
  });
  it("handles missing promptKey as own group", () => {
    const steps = [
      { sessionID: "s1", assistantMessageID: "m1", stepKey: "s1:m1", promptKey: null, at: 1 },
      { sessionID: "s1", assistantMessageID: "m2", stepKey: "s1:m2", promptKey: null, at: 2 },
    ];
    const g = groupStepsByPrompt(steps);
    assert.equal(g.length, 2);
  });
});
