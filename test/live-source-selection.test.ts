/** Session-aware live source selection regression tests. */
import assert from "node:assert/strict";
import test from "node:test";
import { selectLiveSource, type LiveSourceCandidate } from "../src/report/live-source.ts";

const SESSION = "ses_current";
const OTHER = "ses_other";

function candidate(name: string, sessions: string[]): LiveSourceCandidate {
  return {
    attributionPath: `${name}/attribution.jsonl`,
    ledgerPath: `${name}/ledger.jsonl`,
    attributionRecords: sessions.map((sessionID) => ({ kind: "tool", sessionID })),
    ledgerRecords: sessions.map((sessionID) => ({ kind: "step", sessionID })),
  };
}

test("SRC-01: selects the candidate containing the invoking session", () => {
  const stale = candidate("stale-project", [OTHER, OTHER]);
  const live = candidate("live-home", [SESSION]);
  const selected = selectLiveSource([stale, live], SESSION);
  assert.equal(selected?.attributionPath, live.attributionPath);
});

test("SRC-02: explicit first candidate wins only when it has the session", () => {
  const explicit = candidate("explicit", [SESSION]);
  const home = candidate("home", [SESSION, SESSION]);
  const selected = selectLiveSource([explicit, home], SESSION);
  assert.equal(selected?.attributionPath, explicit.attributionPath);
});

test("SRC-03: no candidate with the session returns undefined", () => {
  const stale = candidate("stale", [OTHER]);
  assert.equal(selectLiveSource([stale], SESSION), undefined);
});

test("SRC-04: ties keep caller order", () => {
  const first = candidate("first", [SESSION]);
  const second = candidate("second", [SESSION]);
  assert.equal(selectLiveSource([first, second], SESSION)?.attributionPath, first.attributionPath);
});

test("SRC-05: malformed records never influence selection", () => {
  const malformed: LiveSourceCandidate = {
    attributionPath: "malformed/attribution.jsonl",
    ledgerPath: "malformed/ledger.jsonl",
    attributionRecords: [null, "bad", 7, { kind: "tool", sessionID: OTHER }],
    ledgerRecords: [{ sessionID: OTHER }],
  };
  const live = candidate("live", [SESSION]);
  assert.equal(selectLiveSource([malformed, live], SESSION)?.attributionPath, live.attributionPath);
});
