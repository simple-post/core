# Simple Video depth worker

This private Node.js service runs Simple Video’s depth estimator on the CPU. It returns aligned grayscale PNGs for editing and renders MP4 exports for the standalone MCP editor.

With Node 24, run `corepack enable` and `yarn install --immutable` in this directory. Set `VIDEO_DEPTH_TOKEN` to a shared secret and run `yarn start`. The process binds to loopback on port 4300 by default. From a container, keep port 4300 on the private application network and set the service URL and secret in both product servers. Keep `/cache` writable and persistent so weights and depth maps survive startup. The first inference downloads the pinned ONNX weights into `SIMPLE_VIDEO_HOME`. Start with 2 CPUs and 4 GiB RAM.

- `GET /healthz` checks the HTTP process.
- `POST /v1/depth` accepts raw JPEG, PNG, WebP or AVIF bytes up to 16 MiB and requires `Authorization: Bearer <VIDEO_DEPTH_TOKEN>`.
- Successful responses contain `image/png`. Concurrent requests for the same bytes share inference. A different cache miss during inference returns `429` with `Retry-After: 1`.
- The depth endpoint accepts photo bytes. Each product verifies asset access before forwarding a photo. Send the same aligned photo to the browser. Map lookups expire after seven days. The worker prunes expired maps and limits the cache to 2,000 entries when it writes a new result. Intermediate photos are removed after the request.

Run `yarn test` to verify the API and cache with local fixtures.

## Hosted MP4 export

The same private service accepts authenticated `POST /v1/render` requests from the scheduler. The request contains a video project, normalized JPEGs, and optional MP3, WAV or M4A tracks keyed by asset ID. The worker explicitly selects Simple Video’s CPU parallax renderer with the same depth model as the editor. It renders cuts up to 30 seconds, limits concurrent exports to one and streams a validated H.264/AAC MP4. Its Docker image includes FFmpeg and the caption font. Keep the service on the private network and allow enough scratch space for one render.

If the worker is busy, the scheduler keeps the project queued. The scheduler retries queued or interrupted jobs through its existing scheduled dispatch. Run the tests with `yarn test`.

## AI voiceover

To enable script narration, configure `OPENAI_API_KEY` as a runtime secret on this worker. The scheduler checks paid-plan access and monthly audio allowances before calling the worker. It meters successful audio in seconds and uses the same allowance across the web and ChatGPT editors. The worker uses Simple Video’s OpenAI Realtime narration backend with `gpt-realtime-2.1` and streams up to the reserved allowance and returns a WAV of up to 60 seconds. Its authenticated `GET /v1/voiceover` reports availability and `POST /v1/voiceover` generates audio.

## Optional LaMa layers

Deploy this worker before enabling the updated editor. Authenticated `POST /v1/layers` accepts the same photos as `/v1/depth` and returns a private PNG containing two depth fields, a foreground mask and a reconstructed background. The first request or hosted LaMa export downloads and checksum-verifies the 208 MB ONNX model under `SIMPLE_VIDEO_HOME`. Allow outbound Hugging Face model downloads and persistent storage. The atlas contains image data and shares the private seven-day cache limit. A 960-pixel photo can take up to four CPU passes. Cache misses and MP4 exports share a single compute slot. Cache hits remain available during exports.

To avoid the first request waiting for model downloads, run the following command as the service user from the worker directory with the same persistent `SIMPLE_VIDEO_HOME` as the service before sending traffic.

```sh
node_modules/.bin/simple-video setup --lama-only --yes --no-input --json
```

This prepares both ONNX models (about 310 MB). The worker can serve standard depth without LaMa weights.
