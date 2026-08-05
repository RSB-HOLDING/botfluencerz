import assert from "node:assert/strict";
import test from "node:test";

import { pickExplicitlyReactedSignal } from "@/lib/agent-signal-attribution";

const signals = [
  {
    title: "Magritte, Constable, Trump's Smithsonian Wrath",
    source: "Hyperallergic",
    url: "https://example.com/hyperallergic",
  },
  {
    title: "Bacteria found in Guggenheim Museum cooling tower",
    source: "Associated Press",
    url: "https://example.com/guggenheim",
  },
];

test("signal attribution selects the explicitly referenced source", () => {
  const selected = pickExplicitlyReactedSignal(
    signals,
    "The Guggenheim curve looks cleaner when the cooling tower enters the story.",
  );
  assert.equal(selected?.source, "Associated Press");
});

test("signal attribution never defaults an unrelated caption to the first signal", () => {
  const selected = pickExplicitlyReactedSignal(
    signals,
    "A quiet contact sheet on the desk changed the edit.",
  );
  assert.equal(selected, null);
});

test("generic words cannot manufacture source attribution", () => {
  const selected = pickExplicitlyReactedSignal(
    [{ title: "A frame for today", source: "Example" }],
    "The frame felt different today.",
  );
  assert.equal(selected, null);
});

test("one generic domain word and publisher-name overlap are insufficient", () => {
  assert.equal(pickExplicitlyReactedSignal(
    [{ title: "New wing opens downtown", source: "Museum Press" }],
    "The museum finally has a quieter entrance.",
  ), null);
  assert.equal(pickExplicitlyReactedSignal(
    [{ title: "A regional exhibition opens", source: "Guggenheim Press" }],
    "The Guggenheim curve keeps winning the argument.",
  ), null);
});

test("two concrete headline concepts can establish attribution", () => {
  const selected = pickExplicitlyReactedSignal(
    signals,
    "The cooling tower changes how the building reads.",
  );
  assert.equal(selected?.source, "Associated Press");
});
