import assert from "node:assert/strict";
import test from "node:test";
import { parseCollaborators } from "./types.ts";

test("collaborators: empty input means a solo post", () => {
  assert.deepEqual(parseCollaborators(undefined), { ok: true, value: [] });
  assert.deepEqual(parseCollaborators(null), { ok: true, value: [] });
  assert.deepEqual(parseCollaborators(""), { ok: true, value: [] });
  assert.deepEqual(parseCollaborators([]), { ok: true, value: [] });
});

test("collaborators: strips @, profile URLs and case, de-duplicates", () => {
  assert.deepEqual(
    parseCollaborators(["@StudioOne", "https://www.instagram.com/studioone/", "jane.doe"]),
    { ok: true, value: ["studioone", "jane.doe"] }
  );
  assert.deepEqual(parseCollaborators("@studioone, jane_doe"), {
    ok: true,
    value: ["studioone", "jane_doe"],
  });
});

test("collaborators: rejects invalid names and more than 3", () => {
  assert.equal(parseCollaborators(["studio one!"]).ok, false);
  assert.equal(parseCollaborators([42]).ok, false);
  assert.equal(parseCollaborators({ user: "x" }).ok, false);
  assert.equal(parseCollaborators(["a", "b", "c", "d"]).ok, false);
  assert.equal(parseCollaborators(["a", "b", "c"]).ok, true);
});
