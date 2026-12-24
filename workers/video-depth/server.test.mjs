import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { generateNarration, speechModel } from "@simple-post/video/narration";

import { createDepthWorker } from "./server.mjs";

test("the private API deduplicates identical photos and bounds concurrent depth work", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "video-depth-worker-"));
  const entered = Promise.withResolvers();
  const complete = Promise.withResolvers();
  let estimates = 0;
  let installs = 0;
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const server = await createDepthWorker({
    token: "test-token",
    directory,
    provision: async () => { installs++; },
    estimate: async (_file, _root, _progress, lama) => {
      if (lama) return Buffer.concat([png, Buffer.from("layers")]);
      estimates++;
      entered.resolve();
      await complete.promise;
      return png;
    },
  });
  server.listen(0, "127.0.0.1");
  t.after(async () => {
    complete.resolve();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  const post = (body, authorization = "Bearer test-token", type = "image/png") =>
    fetch(url + "/v1/depth", { method: "POST", headers: { authorization, "content-type": type }, body });
  assert.equal((await fetch(url + "/healthz")).status, 204);
  assert.equal((await post("photo", "Bearer other")).status, 401);
  assert.equal((await post("photo", "Bearer test-token", "video/mp4")).status, 415);
  assert.equal((await post("<svg />")).status, 415);
  const photo = Buffer.concat([png, Buffer.from("photo")]);
  const first = post(photo);
  await entered.promise;
  const repeat = post(photo);
  const busy = await post(Buffer.concat([png, Buffer.from("different photo")]));
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get("retry-after"), "1");
  complete.resolve();
  for (const result of [await first, await repeat, await post(photo)]) {
    assert.equal(result.status, 200);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), png);
  }
  assert.equal(estimates, 1);
  assert.equal(installs, 0);
  const layers = () => fetch(url + "/v1/layers", {
    method: "POST",
    headers: { authorization: "Bearer test-token", "content-type": "image/png" },
    body: photo,
  });
  for (const response of [await layers(), await layers()]) {
    assert.equal(response.status, 200);
    assert.equal(Buffer.from(await response.arrayBuffer()).subarray(png.length).toString(), "layers");
  }
  assert.equal(installs, 1);
  assert.deepEqual(Buffer.from(await (await post(photo)).arrayBuffer()), png);
});

test("the render endpoint accepts a parallax cut with audio and bounds inputs before rendering", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "video-render-worker-"));
  const body = JSON.stringify({
    project: {
      shots: [{ assetId: "photo-1", frames: 60, direction: "left" }],
      voiceover: { assetId: "audio-1", gainDb: 0, startSeconds: 0 },
    },
    photos: { "photo-1": Buffer.from([255, 216, 255, 0]).toString("base64") },
    audio: { "audio-1": Buffer.from("RIFF0000WAVEdata").toString("base64") },
  });
  let calls = 0;
  let provisions = 0;
  const server = await createDepthWorker({
    token: "test-token",
    directory,
    provision: async () => { provisions++; },
    render: async (project, options) => {
      calls++;
      assert.equal(project.shots[0].direction, "left");
      assert.equal(options.parallaxEngine, "cpu");
      assert.equal((await readFile(options.files["photo-1"]))[0], 255);
      assert.equal(await readFile(options.files["audio-1"], "utf8"), "RIFF0000WAVEdata");
      const output = join(options.root, "fixture.mp4");
      await writeFile(output, "fixture-mp4");
      return { output };
    },
  });
  server.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const post = (payload, authorization = "Bearer test-token") =>
    fetch(`http://127.0.0.1:${server.address().port}/v1/render`, {
      method: "POST",
      headers: { authorization },
      body: payload,
    });
  assert.equal((await post(body, "Bearer other")).status, 401);
  assert.equal((await post(body.replace('"frames":60', '"frames":901'))).status, 400);
  assert.equal((await post(body.replace('"audio-1":', '"missing":'))).status, 400);
  const successful = await post(body);
  assert.equal(successful.status, 200);
  assert.equal(successful.headers.get("content-type"), "video/mp4");
  assert.equal(await successful.text(), "fixture-mp4");
  assert.equal(calls, 1);
  assert.equal(provisions, 0);
  // Streaming can finish before the worker releases its temporary directory.
  const input = body.replace('"frames":60', '"frames":60,"lama":true');
  let layered = await post(input);
  for (let retry = 0; layered.status === 429 && retry < 10; retry++) {
    await layered.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));
    layered = await post(input);
  }
  assert.equal(layered.status, 200);
  assert.equal(await layered.text(), "fixture-mp4");
  assert.equal(provisions, 1);
  assert.equal(calls, 2);
});

test("the private voiceover endpoint validates access and sends scripts to the narration backend", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "video-voiceover-worker-"));
  const scripts = [];
  const wav = Buffer.alloc(64);
  const server = await createDepthWorker({
    token: "test-token",
    directory,
    narrate: async (script, maxSeconds) => {
      scripts.push({ script, maxSeconds });
      return wav;
    },
  });
  server.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/v1/voiceover";
  const headers = {
    authorization: "Bearer test-token",
    "content-type": "application/json",
    "x-voiceover-max-seconds": "7",
  };
  const submit = (body) => fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers })).status, 204);
  assert.equal((await submit({ text: "Hello", voice: "unsupported" })).status, 400);
  assert.equal((await submit({ text: "a".repeat(17_000), voice: "marin" })).status, 413);
  assert.equal(scripts.length, 0);
  const answer = await submit({ text: "A sunny morning.", voice: "cedar" });
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get("content-type"), "audio/wav");
  assert.deepEqual(Buffer.from(await answer.arrayBuffer()), wav);
  assert.deepEqual(scripts, [{ script: { text: "A sunny morning.", voice: "cedar" }, maxSeconds: 7 }]);
});

test("the full Realtime narrator stops at the remaining audio allowance", async (t) => {
  assert.equal(speechModel, "gpt-realtime-2.1");
  const originalKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test-placeholder";
  t.after(() => {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
  });
  const socket = new EventEmitter();
  let stopped = false;
  socket.terminate = () => { stopped = true; };
  const attached = Promise.withResolvers();
  const take = generateNarration({ text: "Hello.", voice: "marin" }, () => {
    attached.resolve();
    return socket;
  }, 1);
  await attached.promise;
  socket.emit("message", JSON.stringify({
    type: "response.output_audio.delta",
    delta: Buffer.alloc(48_002).toString("base64"),
  }));
  await assert.rejects(take, RangeError);
  assert.equal(stopped, true);
});
