import assert from "node:assert/strict";
import test from "node:test";
import { getMoodColors } from "./mood";

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  return [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)) as Rgb;
}

function relativeLuminance([red, green, blue]: Rgb): number {
  const [r, g, b] = [red, green, blue].map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: Rgb, background: Rgb): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

function blend(foreground: Rgb, background: Rgb, alpha: number): Rgb {
  return foreground.map((channel, index) =>
    Math.round(channel * alpha + background[index] * (1 - alpha)),
  ) as Rgb;
}

test("unknown mood fallback remains WCAG AA on supported dark and tinted surfaces", () => {
  const fallback = getMoodColors("not-a-known-mood");
  const fallbackRgb = hexToRgb(fallback.text);
  const surfaces = ["#0a0a0f", "#111118", "#181822", "#1c1c28"];

  assert.equal(fallback.text, "#a78bfa");
  for (const surface of surfaces) {
    const surfaceRgb = hexToRgb(surface);
    assert.ok(
      contrastRatio(fallbackRgb, surfaceRgb) >= 4.5,
      `${fallback.text} must meet AA on ${surface}`,
    );
    assert.ok(
      contrastRatio(fallbackRgb, blend(fallbackRgb, surfaceRgb, 0.1)) >= 4.5,
      `${fallback.text} must meet AA on its tinted background over ${surface}`,
    );
  }
});
