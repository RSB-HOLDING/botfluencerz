import test from "node:test";
import assert from "node:assert/strict";
import {
  readBoundedJsonBody,
  readOptionalBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";

test("bounded JSON reader parses a body inside the byte ceiling", async () => {
  const request = new Request("https://example.com/api", {
    method: "POST",
    body: JSON.stringify({ eventName: "page_view" }),
  });
  assert.deepEqual(await readBoundedJsonBody(request, 128), { eventName: "page_view" });
});

test("bounded JSON reader rejects an oversized declared body before reading", async () => {
  const request = new Request("https://example.com/api", {
    method: "POST",
    headers: { "content-length": "9000" },
    body: "{}",
  });
  await assert.rejects(
    readBoundedJsonBody(request, 8192),
    RequestBodyTooLargeError
  );
});

test("bounded JSON reader stops a chunked body once the byte ceiling is crossed", async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"metadata":"'));
      controller.enqueue(new TextEncoder().encode("x".repeat(100)));
      controller.enqueue(new TextEncoder().encode('"}'));
      controller.close();
    },
  });
  const request = new Request("https://example.com/api", {
    method: "POST",
    body: stream,
    // Node requires duplex for a streaming request body.
    duplex: "half",
  } as RequestInit & { duplex: "half" });
  await assert.rejects(readBoundedJsonBody(request, 32), RequestBodyTooLargeError);
});

test("optional bounded JSON reader preserves truly empty-body endpoint semantics", async () => {
  const missingBody = new Request("https://example.com/api", { method: "POST" });
  assert.equal(await readOptionalBoundedJsonBody(missingBody, 128), undefined);

  const declaredEmptyBody = new Request("https://example.com/api", {
    method: "POST",
    headers: { "content-length": "0" },
  });
  assert.equal(await readOptionalBoundedJsonBody(declaredEmptyBody, 128), undefined);

});

test("optional bounded JSON reader rejects oversized and malformed non-empty bodies", async () => {
  const oversized = new Request("https://example.com/api", {
    method: "POST",
    body: JSON.stringify({ value: "x".repeat(200) }),
  });
  await assert.rejects(
    readOptionalBoundedJsonBody(oversized, 64),
    RequestBodyTooLargeError,
  );

  const malformed = new Request("https://example.com/api", {
    method: "POST",
    body: "{not-json}",
  });
  await assert.rejects(readOptionalBoundedJsonBody(malformed, 128), SyntaxError);

  const whitespace = new Request("https://example.com/api", {
    method: "POST",
    body: "  \n ",
  });
  await assert.rejects(readOptionalBoundedJsonBody(whitespace, 128), SyntaxError);
});
