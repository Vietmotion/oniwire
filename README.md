# Oniwire

Oniwire is a browser-based node editor for creating visual animations. Connect nodes to build scenes, preview them interactively, and export animations for use on the web or in other creative tools.

## Getting Started

Use a recent version of Chrome or Edge. From the repository root, start a local web server:

```powershell
python -m http.server 8000
```

Open <http://localhost:8000/oniwire_v0_2_8.html> to work with the current development version. The app stores settings and saved projects in the browser's local storage, so they are specific to that browser profile.

Some fonts and export-library fallbacks are loaded from external services. A network connection may be needed for those resources.

New Image, Generate Image, Generate Video, and Shape nodes start centered on the current output canvas, at approximately 58% of its size. Existing nodes and saved projects keep their positions and sizes.

## Kling generation (local preview)

These experimental nodes use Kling Image 4.0 and a selection of Kling Video models. They require Node.js 18 or newer, a Kling API Key and an account eligible for the selected model. Image trial credits may not cover video, and video plans and prices can vary by model. In PowerShell, from the repository root:

```powershell
npm.cmd run kling:local
```

Keep this terminal open; closing it stops the local service. Open the printed `http://127.0.0.1:8000/` app URL in Chrome or Edge. On a Generate Image or Generate Video node, click **Add API key**, paste the key into the dialog, and click **Connect**. The local service is checked at this point, but the key itself is not verified until generation. Generate and Download are disabled without a key; existing results remain visible and can be downloaded after reconnecting.

The node connection is shared by Kling nodes in the same tab, stored only in that tab's memory, and removed on **Log out key**, refresh, navigation away, or tab closure. It is not saved in projects or browser storage. Each tab needs its own key. Enter it only on your own machine, never in chat, source code, or screenshots. Logging out does not cancel tasks already sent to Kling; they may still consume credits and their results may need to be checked in Kling.

The older `/kling-setup.html` and `KLING_API_KEY` environment-variable methods remain available for legacy server clients, but they store a separate key in the server process until it stops and do not unlock nodes in the new tab-based UI. Node logout or tab closure does not clear a key configured through those legacy methods. Restart the server without that environment variable to clear it.

1. Add **Generate Image** from Generator or Tab search. Type a prompt in its inspector, or connect a **Text** node's layer output to `prompt`.
2. Optionally connect up to ten **Image** or **Generate Image** nodes directly to `ref1` through `ref10`. A new reference slot appears when needed; removing a reference leaves remaining slot numbers unchanged. Mention them as `@ref1`, `@ref2`, and so on in the prompt. References must be PNG/JPEG, at least 300 pixels in each dimension and between 2:5 and 5:2 in aspect ratio; Kling limits each to 30 MB. Uploaded files or publicly accessible HTTPS image URLs are supported. The local server limits the combined request to 50 MB. Other layer types and transformed/composited images are not reference inputs.
3. Choose resolution and aspect ratio, then click **Generate (uses credit)**. One image is requested per click. This preview limits prompts to 21,000 characters. Generation is asynchronous; errors and the task ID are shown in the inspector. A timeout or connection error does not mean Kling cancelled the task, so check the task before retrying to avoid duplicate charges.
4. Use **Download image** to save the original generated image as a separate file. Connect the result to the rest of the graph and save the project. The generated image is included in the saved project rather than relying on Kling's 30-day result URL. Large images can increase project size and browser storage usage.

For **Generate Video**, add the node from Generator or Tab search. Enter a prompt, or connect a Text node to `prompt`. Optionally connect an Image or Generate Image directly to `firstFrame` to animate that image; it must be PNG/JPEG, at least 300 pixels per side, and between 2:5 and 5:2 in aspect ratio. Public HTTPS image URLs are also supported. The first frame determines the output aspect ratio; the aspect-ratio selector applies only to text-to-video.

Choose a model and its settings, then click **Generate (uses credit)**:

| Model | Duration | Resolution | Original audio setting |
| --- | --- | --- | --- |
| Kling 2.6 | 5 or 10 seconds | 720p, 1080p | Off or native; native requires 1080p |
| Kling 3.0 | 3-15 seconds | 720p, 1080p, 4k | Off or native |
| Kling 4.0 Flash | 3-20 seconds | 720p | No audio toggle in the API |
| Kling 4.0 | 3-30 seconds | 720p, 1080p, 4k | No audio toggle in the API |

Switching models automatically adjusts incompatible settings and reports the changes. Existing video nodes default to Kling 3.0. Prompt limits are 2,500 characters for 2.6, 3,072 for 3.0, and a conservative 11,000 for 4.0 and 4.0 Flash.

Connect `layer` to the graph and use the timeline; the clip loops if the project is longer. MP4 and PNG-sequence exports render the video frames. Graph preview and graph MP4 export are silent, even when the original has audio. Use **Download video** for the original MP4, including any generated audio.

Video generation has not been tested with a real Kling account. Results are limited to MP4 files up to 30 MB and are embedded in saved projects, which can substantially increase project size and memory usage. Save the project and download the original promptly: Kling's result URLs expire. If a submission or download fails, check the shown task ID in Kling before retrying to avoid another charge. Lottie and the separate embed player do not support this node.

Generation is not triggered by rendering or opening a project. No API calls or charges are made by the automated tests. The node can display previously saved results on the static GitHub Pages app, but generating there needs a separately deployed, authenticated backend. The local server is deliberately bound to `127.0.0.1` and is **not** a production/public server; do not expose it to the internet or share its port. Other programs or users on the same machine may be able to access the local service, so only run it on a trusted machine. Projects saved under the local server's origin are separate from those saved on GitHub Pages or a different local port.

Official references: [Image 4.0 API](https://kling.ai/document-api/api/image/4-0/image-generation), [Video 3.0 text-to-video](https://kling.ai/document-api/api/video/3-0-omni/text-to-video), [image-to-video](https://kling.ai/document-api/api/video/3-0-omni/image-to-video), [authentication](https://kling.ai/document-api/api/get-started/authentication), and [Image 4.0 access requirements](https://kling.ai/document-api/api/usage-guide/kling-image-4-0).

## Project Layout

- `oniwire_v0_2_8.html`: current development version of the editor.
- `index.html`: entry point served by GitHub Pages.
- `scripts/` and `scripts/nodes/`: editor behavior, node definitions, and export support.
- `styles.css`: shared editor styles.
- `vendor/`: locally bundled browser libraries used by the editor.
- `embed_player.html` and `WEB_EMBEDDING_GUIDE.md`: animation embed player and integration guide.
- `onirender/`: separate Electron utility for converting PNG sequences to MP4.
- `tests/` and `docs/`: regression fixtures and project notes.

## Checks

Run the core scene smoke test and inspect regression snapshot coverage with:

```powershell
npm run core:smoke
npm run regression:status
npm run test:kling
```

## GitHub Pages

Before publishing a new editor version, run:

```powershell
npm run sync-index
```

This copies the highest numbered root-level `oniwire_v*.html` file to `index.html`. Review the resulting changes before committing. The `npm run deploy-pages` script stages **all** working-tree changes, commits them, and pushes to `main`; do not use it when unrelated or unfinished files are present.

## Third-Party Components

The repository includes or uses third-party libraries and assets. The MIT license in this repository applies to Oniwire's original work only; third-party components remain under their respective licenses. Review and retain each component's license and notices when redistributing it.

## License

Oniwire's original work is licensed under the MIT License. See [LICENSE](LICENSE).
