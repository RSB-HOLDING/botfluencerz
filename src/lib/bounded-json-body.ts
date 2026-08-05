export class RequestBodyTooLargeError extends Error {
  constructor() {
    super("Request body is too large");
    this.name = "RequestBodyTooLargeError";
  }
}

async function readBoundedBodyText(request: Request, maxBytes: number): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError("maxBytes must be a positive safe integer");
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      throw new SyntaxError("Invalid Content-Length");
    }
    if (parsedLength > maxBytes) throw new RequestBodyTooLargeError();
  }

  if (!request.body) throw new SyntaxError("Missing JSON body");

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytesRead = 0;
  let text = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytesRead += value.byteLength;
      if (bytesRead > maxBytes) {
        await reader.cancel();
        throw new RequestBodyTooLargeError();
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }

  return text;
}

/** Read and parse required JSON without ever buffering more than maxBytes. */
export async function readBoundedJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  return JSON.parse(await readBoundedBodyText(request, maxBytes)) as unknown;
}

/**
 * Read an optional JSON body under the same byte ceiling. A truly empty body
 * returns undefined; malformed non-empty JSON (including whitespace-only
 * input) still throws SyntaxError. This preserves endpoints whose body is
 * intentionally optional without falling back to unbounded request.text().
 */
export async function readOptionalBoundedJsonBody(
  request: Request,
  maxBytes: number,
): Promise<unknown | undefined> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError("maxBytes must be a positive safe integer");
  }
  if (!request.body) {
    const declaredLength = request.headers.get("content-length");
    if (declaredLength === null || declaredLength === "0") return undefined;
    const parsedLength = Number(declaredLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      throw new SyntaxError("Invalid Content-Length");
    }
    if (parsedLength > maxBytes) throw new RequestBodyTooLargeError();
    throw new SyntaxError("Missing JSON body");
  }
  const text = await readBoundedBodyText(request, maxBytes);
  return text.length > 0 ? JSON.parse(text) as unknown : undefined;
}
