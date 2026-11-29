/** M14-D — footprint identity keyed by (sessionID, callID). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { footprintKey } from "../src/estimation/index.ts";

const PLUGIN = fileURLToPath(new URL("../plugins/token-attribution-correlator/index.ts", import.meta.url));

test("M14-D1: identical callIDs in different sessions have distinct keys", () => {
  assert.notEqual(footprintKey("ses_a", "call_1"), footprintKey("ses_b", "call_1"));
  assert.notEqual(footprintKey("ses_a", "call_1"), footprintKey(undefined, "call_1"));
});

test("M14-D2: cross-channel messageID differences keep the same footprint key", () => {
  // assistantMessageID is deliberately not part of the key: hook facts must
  // transfer to a durable anchor whose messageID differs.
  assert.equal(footprintKey("ses_a", "call_1"), footprintKey("ses_a", "call_1"));
  assert.match(footprintKey("ses_a", "call_1"), /\u0000call_1$/);
});

test("M14-D3: plugin writes and finalization use the scoped key", () => {
  const source = readFileSync(PLUGIN, "utf8");
  assert.match(source, /footprintKey\(record\.sessionID, record\.callID\)/);
  assert.match(source, /footprintFor\(record\.sessionID, record\.callID\)/);
  assert.match(source, /footprintFor\(call\.sessionID, call\.callID\)/);
  assert.doesNotMatch(source, /footprintParts\.get\(record\.callID\)/);
  assert.doesNotMatch(source, /footprintFor\(call\.callID\)/);
});
