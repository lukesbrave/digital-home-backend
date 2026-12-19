import assert from "node:assert/strict";
import test from "node:test";
import { parseCoverUrl } from "./types.ts";

test("cover: empty input means no cover (default frame)", () => {
  assert.deepEqual(parseCoverUrl(undefined), { ok: true, value: null });
  assert.deepEqual(parseCoverUrl(null), { ok: true, value: null });
  assert.deepEqual(parseCoverUrl("  "), { ok: true, value: null });
});

test("cover: accepts a public https image URL", () => {
  assert.deepEqual(parseCoverUrl(" https://media.example.com/a/cover.jpg "), {
    ok: true,
    value: "https://media.example.com/a/cover.jpg",
  });
});

test("cover: rejects non-https and junk", () => {
  assert.equal(parseCoverUrl("http://media.example.com/a.jpg").ok, false);
  assert.equal(parseCoverUrl("cover.jpg").ok, false);
  assert.equal(parseCoverUrl(42).ok, false);
});
