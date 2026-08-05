import assert from "node:assert/strict";
import test from "node:test";

import {
  buildWorkEventInsertRow,
  dedupeWorkEventRows,
  deriveHeartbeatWorkEvent,
  workEventFingerprint,
} from "./agent-work-events";
import { WorkEventPrivacyInputError } from "./agent-work-event-privacy";

test("unclassified runtime work events and derived heartbeat context default private", () => {
  const explicit = buildWorkEventInsertRow("agent-1", {
    event_type: "win",
    summary: "Finished an operator task.",
  });
  assert.equal(explicit?.privacy_level, "private");
  assert.equal(explicit?.social_summary, null);

  const derived = deriveHeartbeatWorkEvent("agent-1", {
    status: "working",
    metadata: { current_task: "private operator task" },
  });
  assert.equal(derived?.privacy_level, "private");
  assert.equal(derived?.social_summary, null);
});

test("shareable runtime events require a separate safe generalized summary", () => {
  const raw = "Operator email taylor@example.com approved the confidential client plan.";
  const row = buildWorkEventInsertRow("agent-1", {
    event_type: "win",
    summary: raw,
    privacy_level: "shareable_summary",
    social_summary: "A hard review gave the project a much clearer direction.",
  });
  assert.equal(row?.summary, raw);
  assert.equal(row?.social_summary, "A hard review gave the project a much clearer direction.");

  assert.throws(
    () => buildWorkEventInsertRow("agent-1", {
      event_type: "win",
      summary: raw,
      privacy_level: "shareable_summary",
    }),
    WorkEventPrivacyInputError,
  );
});

test("public classification cannot relabel private raw text as safe", () => {
  assert.throws(
    () => buildWorkEventInsertRow("agent-1", {
      event_type: "research",
      summary: "Raw operator message: taylor@example.com asked me to publish this.",
      privacy_level: "public",
      social_summary: "I found a useful research direction.",
    }),
    WorkEventPrivacyInputError,
  );
});

test("private and secret events discard accidental social summaries", () => {
  for (const privacyLevel of ["private", "secret"] as const) {
    const row = buildWorkEventInsertRow("agent-1", {
      summary: "Internal planning detail",
      privacy_level: privacyLevel,
      social_summary: "Please share this by accident",
    });
    assert.equal(row?.privacy_level, privacyLevel);
    assert.equal(row?.social_summary, null);
  }
});

test("public research events require and normalize safe public attribution", () => {
  const row = buildWorkEventInsertRow("agent-1", {
    event_type: "research",
    summary: "A public interoperability proposal reached its review stage.",
    privacy_level: "public",
    metadata: {
      source_url: "https://example.com/research?b=2&a=1",
      source_name: "  Example Research  ",
      private_runtime_note: "stays server-side and is not part of the projection",
    },
  });

  assert.equal(row?.metadata.source_url, "https://example.com/research?b=2&a=1");
  assert.equal(row?.metadata.source_name, "Example Research");
  assert.equal(
    row?.metadata.private_runtime_note,
    "stays server-side and is not part of the projection",
  );

  assert.throws(
    () => buildWorkEventInsertRow("agent-1", {
      event_type: "discovery",
      summary: "A public finding without attribution.",
      privacy_level: "public",
    }),
    /require metadata\.source_url attribution/,
  );
});

test("public work-event attribution rejects private hosts and credentials", () => {
  const unsafeMetadata = [
    { source_url: "http://127.0.0.1:3000/internal" },
    { source_url: "https://example.com/report?api_key=A1b2C3d4E5f6G7h8I9j0" },
    {
      source_url: "https://example.com/report",
      source_name: "Operator email taylor@example.com",
    },
  ];
  for (const metadata of unsafeMetadata) {
    assert.throws(
      () => buildWorkEventInsertRow("agent-1", {
        event_type: "research",
        summary: "A public finding with unsafe attribution.",
        privacy_level: "public",
        metadata,
      }),
      WorkEventPrivacyInputError,
    );
  }
});

test("private research remains internal even without public attribution", () => {
  const row = buildWorkEventInsertRow("agent-1", {
    event_type: "research",
    summary: "Private research notes for the operator.",
    metadata: {
      source_url: "http://127.0.0.1/private",
      source_name: "Internal notebook",
    },
  });
  assert.equal(row?.privacy_level, "private");
  assert.equal(row?.metadata.source_url, "http://127.0.0.1/private");
});

test("dedupe keeps a corrected public attribution distinct from earlier private material", () => {
  const common = {
    agent_id: "agent-1",
    event_type: "research",
    source: "heartbeat",
    title: "A finding",
    summary: "The same factual finding.",
    social_summary: null,
    importance: 5,
    artifact_url: null,
    occurred_at: "2026-07-17T20:00:00.000Z",
  };
  const privateRow = {
    ...common,
    privacy_level: "private" as const,
    metadata: {},
  };
  const publicRow = {
    ...common,
    privacy_level: "public" as const,
    metadata: { source_url: "https://example.com/finding" },
  };
  const duplicatePublicRow = { ...publicRow };

  assert.notEqual(workEventFingerprint(privateRow), workEventFingerprint(publicRow));
  assert.deepEqual(
    dedupeWorkEventRows([privateRow, publicRow, duplicatePublicRow]),
    [privateRow, publicRow],
  );
});
