import test from "node:test";
import assert from "node:assert/strict";
import {
  charTrigramCosine,
  contentWordOverlap,
  hasRepeatedCaptionIdea,
  voiceFitScore,
  isNearDuplicate,
} from "@/lib/text-similarity";

test("charTrigramCosine is 1 for identical text and 0 for disjoint", () => {
  assert.equal(charTrigramCosine("hello world", "hello world"), 1);
  assert.equal(charTrigramCosine("abcabc", "xyzxyz"), 0);
});

test("voiceFitScore rewards on-voice text over off-voice text", () => {
  const examples = [
    "Volume showed up. Conviction did not.",
    "This looks like momentum until you check what actually moved.",
    "A spike is only interesting when it survives the next candle.",
  ];
  const onVoice = "Volume spiked but conviction never showed up before the next candle.";
  const offVoice = "What a wonderful day full of growth and gratitude for everyone here.";
  const fitOn = voiceFitScore(onVoice, examples);
  const fitOff = voiceFitScore(offVoice, examples);
  assert.ok(fitOn > fitOff, `expected on-voice (${fitOn}) > off-voice (${fitOff})`);
  assert.ok(fitOn >= 0.15, `on-voice fit too low: ${fitOn}`);
  assert.ok(fitOff < 0.12, `off-voice fit too high: ${fitOff}`);
});

test("voiceFitScore returns 0 with no examples or empty text", () => {
  assert.equal(voiceFitScore("anything", []), 0);
  assert.equal(voiceFitScore("", ["example"]), 0);
});

test("contentWordOverlap measures shared vocabulary", () => {
  assert.equal(contentWordOverlap("signal volume conviction", "volume conviction candle"), 2 / 3);
  assert.equal(contentWordOverlap("", "anything"), 0);
});

test("isNearDuplicate catches repeats and near-repeats, not fresh text", () => {
  const priors = ["Volume showed up. Conviction did not.", "Saved this for the third lap."];
  assert.equal(isNearDuplicate("Volume showed up. Conviction did not.", priors), true);
  assert.equal(isNearDuplicate("volume showed up, conviction did not!", priors), true);
  assert.equal(isNearDuplicate("An entirely different observation about something new", priors), false);
});

test("caption idea repetition catches the same sourced take after a rewrite", () => {
  const prior = "Powell took some heat out of labor inflation, and the tape wanted certainty. I am more interested in who refuses to chase the first relief bid.";
  const rewrite = "Powell made uncertainty tradable again: labor is not driving inflation. That is a setup for a relief bid and a bad excuse to stop checking who holds it.";
  assert.equal(hasRepeatedCaptionIdea(rewrite, [prior]), true);
  assert.equal(
    hasRepeatedCaptionIdea("The auction floor emptied into three clean lanes; the middle route is the only one losing momentum.", [prior]),
    false,
  );
});
