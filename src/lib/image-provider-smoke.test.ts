import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";

import {
  buildImageProviderSmokeProbeArgs,
  classifyImageProviderSmokeCommandFailure,
  createDiagnosticReference,
  ImageProviderSmokeError,
  runSmoke,
} from "../../scripts/image-provider-smoke-test";

test("image provider smoke covers bounded generate and canonical-reference edit paths", () => {
  const args = buildImageProviderSmokeProbeArgs({
    model: "openai/gpt-image-2",
    size: "512x512",
    format: "jpeg",
    timeoutMs: 30_000,
    referencePath: "/tmp/reference.png",
    generateOutputPath: "/tmp/generate.jpg",
    editOutputPath: "/tmp/edit.jpg",
  });

  assert.deepEqual(args.generate.slice(0, 3), ["infer", "image", "generate"]);
  assert.deepEqual(args.edit.slice(0, 3), ["infer", "image", "edit"]);
  assert.equal(args.edit[args.edit.indexOf("--file") + 1], "/tmp/reference.png");
  assert.equal(args.generate.includes("--file"), false);
  assert.equal(args.edit[args.edit.indexOf("--timeout-ms") + 1], "30000");
  assert.match(args.edit[args.edit.indexOf("--prompt") + 1] || "", /Preserve exactly one cyan circle/);
  assert.match(args.edit[args.edit.indexOf("--prompt") + 1] || "", /Change the scene, camera framing, surface, and lighting/);
  assert.doesNotMatch(
    Object.values(args).flat().join(" "),
    /botfluencerz\.com|\/api\/|upload|post\b/i,
  );
});

test("smoke failure output shares pulse quota classes without leaking raw child output", () => {
  const secret = "sk-private-value-never-log";
  const prompt = "private diagnostic prompt never log";
  const quota = classifyImageProviderSmokeCommandFailure({
    message: `Command failed: openclaw --prompt ${prompt}`,
    stderr: `429 insufficient_quota Authorization: Bearer ${secret}`,
  }, "edit");
  const rateLimit = classifyImageProviderSmokeCommandFailure({
    stderr: `rate_limit_exceeded prompt=${prompt} token=${secret}`,
  }, "generate");

  assert.equal(quota, "edit:quota_exhausted");
  assert.equal(rateLimit, "generate:rate_limited");
  assert.doesNotMatch(`${quota} ${rateLimit}`, new RegExp(`${secret}|${prompt}`));
});

test("diagnostic reference is a valid local PNG with the canonical geometry canvas", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "botfluencerz-smoke-reference-test-"));
  const path = join(workspace, "reference.png");
  try {
    await createDiagnosticReference(path);
    const metadata = await sharp(path).metadata();
    assert.equal(metadata.format, "png");
    assert.equal(metadata.width, 512);
    assert.equal(metadata.height, 512);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("smoke removes all local reference and output artifacts after both probes", async () => {
  const validImage = await sharp({
    create: {
      width: 32,
      height: 32,
      channels: 3,
      background: "#11dbe8",
    },
  }).jpeg().toBuffer();
  const touchedPaths: string[] = [];
  const probes: string[] = [];
  let tick = 1_000;

  const result = await runSmoke({
    now: () => {
      tick += 25;
      return tick;
    },
    createReference: async (path) => {
      touchedPaths.push(path);
      writeFileSync(path, validImage);
    },
    executeOpenClaw: (args) => {
      const probe = args[2] || "unknown";
      const outputPath = args[args.indexOf("--output") + 1];
      assert.ok(outputPath);
      probes.push(probe);
      touchedPaths.push(outputPath);
      writeFileSync(outputPath, validImage);
    },
  });

  assert.deepEqual(probes, ["generate", "edit"]);
  assert.equal(result.generate.durationMs, 25);
  assert.equal(result.edit.durationMs, 25);
  assert.equal(result.generate.outputBytes, validImage.length);
  assert.equal(result.edit.outputBytes, validImage.length);
  for (const path of touchedPaths) assert.equal(existsSync(path), false);
});

test("smoke also removes its private workspace when a provider command fails", async () => {
  const validImage = await sharp({
    create: {
      width: 32,
      height: 32,
      channels: 3,
      background: "#ec2f8f",
    },
  }).png().toBuffer();
  const touchedPaths: string[] = [];

  await assert.rejects(
    runSmoke({
      createReference: async (path) => {
        touchedPaths.push(path);
        writeFileSync(path, validImage);
      },
      executeOpenClaw: (args) => {
        const outputPath = args[args.indexOf("--output") + 1];
        assert.ok(outputPath);
        touchedPaths.push(outputPath);
        throw {
          stderr: "429 insufficient_quota prompt=must-not-escape token=must-not-escape",
        };
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof ImageProviderSmokeError);
      assert.equal(error.code, "generate:quota_exhausted");
      assert.doesNotMatch(error.message, /must-not-escape/);
      return true;
    },
  );

  for (const path of touchedPaths) assert.equal(existsSync(path), false);
});
