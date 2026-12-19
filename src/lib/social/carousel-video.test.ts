import assert from "node:assert/strict";
import test from "node:test";
import { igAdvance, igCreateCarouselVideoItem } from "./meta.ts";

type Call = { method: string; path: string; params: Record<string, string> };

function mockGraph(statuses: Record<string, string>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string, init?: { method?: string; body?: string }) => {
    const url = new URL(input);
    const method = init?.method || "GET";
    const params: Record<string, string> = {};
    if (method === "GET") url.searchParams.forEach((v, k) => (params[k] = v));
    else new URLSearchParams(init?.body || "").forEach((v, k) => (params[k] = v));
    const path = url.pathname.replace(/^\/v[\d.]+/, "");
    calls.push({ method, path, params });
    let body: unknown = {};
    if (method === "GET") body = { status_code: statuses[path.slice(1)] || "IN_PROGRESS" };
    else if (path.endsWith("/media")) body = { id: params.media_type === "CAROUSEL" ? "parent" : "child" };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return calls;
}

test("carousel video child is a VIDEO carousel item with video_url", async () => {
  const calls = mockGraph({});
  await igCreateCarouselVideoItem("ig1", "tok", "https://media.example/a.mp4");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].path, "/ig1/media");
  assert.equal(calls[0].params.media_type, "VIDEO");
  assert.equal(calls[0].params.video_url, "https://media.example/a.mp4");
  assert.equal(calls[0].params.is_carousel_item, "true");
  assert.equal(calls[0].params.image_url, undefined);
});

test("carousel parent waits until every child has FINISHED", async () => {
  const ref = { carousel_children: ["c1", "c2"], caption: "hi", collaborators: [] };
  let calls = mockGraph({ c1: "FINISHED", c2: "IN_PROGRESS" });
  let step = await igAdvance("ig1", "tok", ref);
  assert.deepEqual(step, { state: "processing", ref });
  assert.ok(!calls.some((c) => c.method === "POST"), "no parent made yet");

  calls = mockGraph({ c1: "FINISHED", c2: "FINISHED" });
  step = await igAdvance("ig1", "tok", ref);
  assert.deepEqual(step, { state: "processing", ref: { container_id: "parent" } });
  const parent = calls.find((c) => c.method === "POST")!;
  assert.equal(parent.params.media_type, "CAROUSEL");
  assert.equal(parent.params.children, "c1,c2");
  assert.equal(parent.params.caption, "hi");
});

test("a failed carousel child fails the target", async () => {
  mockGraph({ c1: "ERROR" });
  const step = await igAdvance("ig1", "tok", { carousel_children: ["c1", "c2"], caption: "" });
  assert.equal(step.state, "failed");
});
