import assert from "node:assert/strict";
import test from "node:test";
import {
  isPublicIpAddress,
  isSafeHttpUrl,
  isSafePublicImageUrl,
} from "@/lib/url-validation";

test("isSafeHttpUrl blocks private hosts when required", () => {
  assert.equal(isSafeHttpUrl("https://example.com/asset.png", { requirePublicHost: true }), true);
  assert.equal(isSafeHttpUrl("https://localhost:3000/asset.png", { requirePublicHost: true }), false);
  assert.equal(isSafeHttpUrl("https://127.0.0.1/asset.png", { requirePublicHost: true }), false);
  assert.equal(isSafeHttpUrl("https://10.0.0.5/asset.png", { requirePublicHost: true }), false);
  assert.equal(isSafeHttpUrl("https://internal/asset.png", { requirePublicHost: true }), false);
});

test("isSafePublicImageUrl only allows public https assets", () => {
  assert.equal(isSafePublicImageUrl("https://cdn.example.com/image.jpg"), true);
  assert.equal(isSafePublicImageUrl("http://cdn.example.com/image.jpg"), false);
  assert.equal(isSafePublicImageUrl("https://localhost:3000/image.jpg"), false);
  assert.equal(isSafePublicImageUrl("not-a-url"), false);
});

test("resolved IP validation rejects private, loopback, and link-local addresses", () => {
  assert.equal(isPublicIpAddress("93.184.216.34"), true);
  assert.equal(isPublicIpAddress("10.0.0.7"), false);
  assert.equal(isPublicIpAddress("127.0.0.1"), false);
  assert.equal(isPublicIpAddress("169.254.169.254"), false);
  assert.equal(isPublicIpAddress("192.0.2.1"), false);
  assert.equal(isPublicIpAddress("198.51.100.7"), false);
  assert.equal(isPublicIpAddress("203.0.113.9"), false);
  assert.equal(isPublicIpAddress("224.0.0.1"), false);
  assert.equal(isPublicIpAddress("255.255.255.255"), false);
  assert.equal(isPublicIpAddress("::1"), false);
  assert.equal(isPublicIpAddress("[::1]"), false);
  assert.equal(isPublicIpAddress("fe80::1"), false);
  assert.equal(isPublicIpAddress("2001:db8::1"), false);
  assert.equal(isPublicIpAddress("2001:5::1"), false);
  assert.equal(isPublicIpAddress("2001:100::1"), false);
  assert.equal(isPublicIpAddress("ff02::1"), false);
  assert.equal(isPublicIpAddress("fec0::1"), false);
  assert.equal(isPublicIpAddress("5f00::1"), false);
  assert.equal(isPublicIpAddress("4000::1"), false);
  assert.equal(isPublicIpAddress("2606:4700:4700::1111"), true);
});
