import test from "node:test";
import assert from "node:assert/strict";
import {
  inferCaptionFinalFromRtms,
  inferCaptionIsFinalHeuristic,
} from "../src/caption-final.js";

const MIN = 24;

test("SDK boolean is_final wins", () => {
  assert.equal(inferCaptionFinalFromRtms({ is_final: false, text: "Hi" }, "Hi", MIN), false);
  assert.equal(inferCaptionFinalFromRtms({ is_final: true, text: "Hi" }, "Hi", MIN), true);
});

test("SDK numeric 1/0", () => {
  assert.equal(inferCaptionFinalFromRtms({ final: 0, text: "x" }, "x", MIN), false);
  assert.equal(inferCaptionFinalFromRtms({ final: 1, text: "x" }, "x", MIN), true);
});

test("SDK string flags", () => {
  assert.equal(inferCaptionFinalFromRtms({ is_final: "partial", text: "x" }, "x", MIN), false);
  assert.equal(inferCaptionFinalFromRtms({ is_final: "final", text: "x" }, "x", MIN), true);
});

test("heuristic: sentence-ending punctuation", () => {
  assert.equal(inferCaptionFinalFromRtms(null, "Hello?", MIN), true);
  assert.equal(inferCaptionIsFinalHeuristic("OK。", MIN), true);
});

test("heuristic: long text without punctuation", () => {
  const long = "a".repeat(30);
  assert.equal(inferCaptionFinalFromRtms(null, long, MIN), true);
  assert.equal(inferCaptionFinalFromRtms(null, "short", MIN), false);
});
