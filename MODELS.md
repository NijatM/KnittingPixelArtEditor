# Models

Every model file shipped in `public/models/`, where it comes from, and its license.

## MediaPipe — Face Landmarker + Selfie Multiclass segmentation (face points, regions, glasses cue)

Shipped in `public/models/mediapipe/` with the Apache 2.0 text as `LICENSE` next to them. Checked 2026-10-11 against Google's model cards.

| File | Source | License | SHA-256 |
|---|---|---|---|
| `face_landmarker.task` (3.8 MB; bundles BlazeFace short-range, Face Mesh V2, Blendshapes V2) | https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task | Apache 2.0 (all three model cards) | `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` |
| `selfie_multiclass_256x256.tflite` (16.4 MB) | https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite | Apache 2.0 (model card "Multiclass Segmentation", May 2023) | `c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0` |

Model cards: `https://storage.googleapis.com/mediapipe-assets/` → *Model Card MediaPipe Face Mesh V2.pdf*, *MediaPipe BlazeFace Model Card (Short Range).pdf*, *Model Card Blendshape V2.pdf*, *Model Card Multiclass Segmentation.pdf*. Their out-of-scope uses are surveillance, identity recognition and life-critical decisions — stylising a portrait on the person's own device is within intended use.

Runtime: `@mediapipe/tasks-vision` (npm, Apache 2.0); its WASM files are copied from `node_modules` into `public/mediapipe/wasm/` at dev/build time (`scripts/copy-runtimes.mjs`), so nothing loads from a CDN.

## FLUX.2 klein 4B — Main · image-driven avatar (not shipped; run by Cloudflare Workers AI)

No model file is shipped. When **draw** is pressed, the portrait's square crop (480 × 480 PNG) goes to the project's
Cloudflare Worker (`server/cloudflare/`), which calls `@cf/black-forest-labs/flux-2-klein-4b` on Workers AI with a
fixed prompt and one of the team's characters as the style reference, and returns a 256 px drawing. Checked
2026-12-12: klein 4B weights are Apache 2.0 (Black Forest Labs' model card; the 9B model is non-commercial and is not
used); the Workers AI model page states zero data retention; Cloudflare's Workers AI data-usage page says customer
content isn't used for training and isn't kept for standard inference. The Worker logs no image and stores neither
the crop nor the drawing.

## Other third-party code and assets

| What | License |
|---|---|
| IBM Plex Mono via `@fontsource/ibm-plex-mono` (bundled, self-hosted) | SIL Open Font License 1.1 |
| three.js (`three`, the 3D views of Knit Grammar) | MIT |
| hairline kernel by Lucas Marques (line figures; vendored in `src/vendor/hairline/` with its license) | MIT |
| Vite (build) · TypeScript (build) · `@types/three` (build) · `@webgpu/types` (build) | MIT · Apache 2.0 · MIT · BSD-3-Clause |
