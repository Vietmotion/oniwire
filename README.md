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

Color adjustments use a reduced-resolution preview while dragging controls, then return to full resolution on release. While dragging, scaling, or editing a layer in the preview, only the edited node and the nodes downstream of it are recomputed each frame; unaffected branches, including Packages, reuse the last full result until release, when a full-quality pass runs. Unmasked chains of color nodes fed by an embedded static PNG or JPEG can reuse recent results; animated, masked, external, or oversized inputs may need to be recomputed. Undo history and Image nodes reuse embedded image data instead of re-copying it on every edit. Performance depends on the scene and device.

A mask connected to Composite with two or more layers limits only the layers stacked above the bottom-most layer; the bottom layer stays visible outside the mask, in the preview and in video/embed rendering. With a single connected layer the mask applies to that layer. Lottie and SVG exports do not support the Composite mask input.

In Curves, left-click the graph to add a point, drag points to adjust them, and right-click an interior point to remove it. Drag the endpoints vertically to change the black and white output levels. Each RGB or individual color channel has its own points; Reset only resets the selected channel. Adjusting a shadow, midtone, or highlight slider restores its corresponding point if it was removed.

Stylize applies its selected effect to the result connected to its input, including color-adjusted layers.

## Package

Use **Add node** in the left panel to create a **Package** from **Operations**, then drag one or more existing nodes onto it. Alternatively, select nodes and choose **Package** using Tab search to pack them immediately. New Packages have one **Out** and no inputs. Include the source of every incoming wire, or disconnect that wire first; multiple outgoing wires are allowed only when they share the same source output. If a selection touches a group, select all its members. Cyclic graphs, bypassed nodes/groups, Output, Generate Image and Generate Video cannot be added.

Double-click a Package, or select it and click **View Package** in the Inspector, to edit it in the Node Editor. Connect a node to **Package Output** to choose its result; this does not change the project's Output. Package Output's **Resolution** can match Main or use a custom width and height in pixels. A custom resolution defines a transparent canvas with its own coordinates and clips anything outside it. If no unambiguous result exists, choose it inside before connecting the Package outside. The breadcrumb's **Main** button saves the edit and returns; **Discard edits** abandons it after confirmation. **Unpack** restores nodes, connections and groups; moving the Package also moves its restored contents. Custom-resolution Packages cannot currently be unpacked or exported as animation JSON, embed JS, SVG or Lottie without first switching to **Match Main**, because those operations cannot yet preserve the custom canvas. Switching to Match Main may change the result. Remove a Package from any outer group before unpacking. Older Packages retain their existing ports and connections; unpack an older Package with connected ports before adding more nodes. Copying, duplicating, nesting, and bypassing Packages are not supported. Embedded image data remains in the project.

Selected nodes can be copied between Main and a Package in the same open tab, including wires between selected nodes. Copying the nodes out does not preserve a Package's custom canvas or clipping. If the tab is reloaded or closed, copy the nodes again.

An automatic, temporary RAM cache reuses eligible static Package results while working, including Color, embedded Image, Transform, ColorCorrect, Grade, Hue, Curves and non-Brutal Stylize. It requires one output, no external inputs or internal masks, and static embedded PNG/JPEG images of at most 64 MiB per data URL. Animation, video, Brutal Stylize, other node types and uncertain or unloaded images are recomputed instead. Relevant graph, image and resolution changes invalidate the result; moving nodes inside the editor does not. The cache holds at most four Packages and an estimated 32 MiB of layers; oversized results are recomputed. It is discarded when the tab closes and does not replace the editable graph or change export formats.

The optional disk cache supports Ramp-only Packages and static layers made from Color, Gradient, Ramp, Reroute, Shape, embedded Image, Clone, unmasked Composite, unmasked Blur and Glow when no external inputs or internal masks are connected. One connected output may feed Output, Glow, Clone, ColorCorrect, Transform or Blur's `in`, or a Composite layer input. Other downstream connections and multiple outputs are recomputed. This layer cache stores image references, not copies of image data; the project must retain the embedded images. Layers whose expanded image references exceed 128 MiB are recomputed.

**User folder** can also cache the final static color-adjustment stage of a compatible chain, including ColorCorrect, Grade, Hue and Curves, as a lossless PNG. For example, Image → Curves → Hue → Motion can reuse the color result while Motion continues to animate. The static stage must have no external inputs or masks and use supported static nodes; it can include Color, Transform and non-Brutal Stylize. Embedded images must be static PNG or JPEG, with a data URL no larger than 64 MiB; APNG, GIF, WebP and external images are not eligible. Changes to the static dependencies or canvas resolution create a new entry, while downstream animation changes can reuse it. Each color-stage entry is limited to 128 MiB. Unsupported stages, video and animation are recomputed; full-animation folder caching is not yet available.

Choose **Browser** or **User folder** in the Package Inspector to use disk cache. **Off** disables disk cache, not the automatic RAM cache. When a Package is eligible for the selected disk cache, it uses that cache rather than RAM; otherwise eligible static results can still use RAM. Browser cache uses IndexedDB, is subject to browser storage quotas, and is not automatically cleaned up. Folder cache requires the File System Access API, a secure context and write permission; choose a dedicated cache folder for each Package and select it again after reopening or recreating the Package. Selecting an existing folder also loads matching entries automatically. Oniwire does not automatically delete or overwrite existing cache entries in that folder: when its 512 MiB cache budget is full, remove unwanted cache files manually. A corrupt existing folder entry is not overwritten; remove that cache file manually or use **Update cache** to allow it to be rebuilt. Missing, inaccessible or corrupt cache is recomputed, with an error shown for access or corruption. Project saves retain the editable Package; supported animation JSON/embed, SVG and Lottie exports expand Match Main Packages to ordinary nodes. Other export-format limitations still apply.

In **User folder** mode the Package Inspector also offers manual cache controls. **Cache** computes the eligible static results now and saves missing entries in the selected folder without overwriting existing ones. **Load cache** reports how many entries for the current Package exist in the folder and reloads from them; missing or corrupt entries are reported and recomputed. **Update cache** removes the entries for the current Package state, recomputes them and saves fresh files, which repairs stale or corrupt entries; entries from earlier Package states remain until cleared. **Clear cache** removes, after confirmation, every `oniwire-package-v1-*.bin` cache file in the selected folder — including entries written by other Packages using the same folder — and never touches other files; while Folder mode stays on, a fresh cache is written on the next evaluation. All four actions require the cache folder to be selected in the current session and keep the Package editable; denied folder permission is reported without changing project data.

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

Video generation has not been tested with a real Kling account. Results are limited to MP4 files up to 30 MB and are embedded in saved projects, which can substantially increase project size and memory usage; cloud projects have a separate 50 MB limit. Save the project and download the original promptly: Kling's result URLs expire. If a submission or download fails, check the shown task ID in Kling before retrying to avoid another charge. Lottie and the separate embed player do not support this node.

Generation is not triggered by rendering or opening a project. No API calls or charges are made by the automated tests. The node can display previously saved results on the static GitHub Pages app, but generating there needs a separately deployed, authenticated backend. The local server is deliberately bound to `127.0.0.1` and is **not** a production/public server; do not expose it to the internet or share its port. Other programs or users on the same machine may be able to access the local service, so only run it on a trusted machine. Projects saved under the local server's origin are separate from those saved on GitHub Pages or a different local port.

Official references: [Image 4.0 API](https://kling.ai/document-api/api/image/4-0/image-generation), [Video 3.0 text-to-video](https://kling.ai/document-api/api/video/3-0-omni/text-to-video), [image-to-video](https://kling.ai/document-api/api/video/3-0-omni/image-to-video), [authentication](https://kling.ai/document-api/api/get-started/authentication), and [Image 4.0 access requirements](https://kling.ai/document-api/api/usage-guide/kling-image-4-0).

## Online projects (experimental private test)

See the [2026-11-29 devlog and reusable backend recipe](docs/DEV_LOG_2026-11-29.md) for the Auth/SMTP, RLS, private Storage, revision checks, migration order, and launch checklist.

`scripts/cloud-config.js` points to the Supabase test project using its **publishable** key. These values are public browser configuration; never put a secret or service-role key, password, or email code in the app, repository, or chat. Two test accounts signed in, saved and loaded projects, and each saw only its own project in the app. A direct read test confirmed that one account could read its own project but not the other account's project row or file; an unauthenticated public-file request was also rejected. A live conflict test rejected a stale update and preserved the newer version. A simulated upload network failure reported an error and did not create a project. Not all failure or storage operations have been tested live; do not use online storage for important or sensitive projects yet.

For a new Supabase project, use the schema in `supabase/oniwire-cloud-setup.sql`. For an existing installation without folders, apply `supabase/oniwire-cloud-folders.sql` once; existing projects stay in the root. The existing partially configured project was completed with `supabase/oniwire-cloud-complete-existing.sql`; do not rerun it or the new-project script on that project. Email authentication, public signups, and custom SMTP are required for new users. Both the Confirm sign up and Magic link or OTP email templates must contain `{{ .Token }}` instead of a confirmation link so new and existing users can enter a code. Supabase's default email service is rate-limited and only supports eligible team addresses. See [email OTP](https://supabase.com/docs/guides/auth/auth-email-passwordless), [email templates](https://supabase.com/docs/guides/auth/auth-email-templates), and [custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp).

Use the account icon to open the project browser, request a code and sign in; a new account is created for a new email address. The account email and sign-out action sit in the header. The Load browser supports loading, moving, or deleting projects; Move reveals a destination picker only when requested. Save as opens a separate save view for a new snapshot in the selected folder, replacing a selected cloud project after confirmation, or copying a selected local save. Icon buttons have tooltips and accessible labels. Folder names are unique per account; project names remain unique across all folders. Deleting a folder offers a choice to move its projects to another folder or root, or permanently delete them. The operation processes projects individually; if it fails partway, the status reports progress and the folder remains if it still contains projects. Local and online projects are separate: signing in does not migrate local saves, and an online save does not update a local save. Loading replaces the current canvas after confirmation; save current work locally first. Concurrent online updates are rejected rather than silently overwriting a newer version.

The left panel groups actions from the bottom upward: support, Add node, account / cloud Save and Save as, layout / undo / redo, New project, collapsible Local projects, then Help / Settings / Clear cache. The circular account icon lights up when signed in and opens the Load browser. Save opens the save view the first time; after successfully saving or loading a cloud project, Save updates that same project without another confirmation. Save as always opens the save view for a new copy; cancelling it leaves the current Save target unchanged. Merely selecting a project or copying a local save does not change the current canvas's Save target. New, loading a local project, importing, signing out, or changing accounts clears the target. The target belongs to the current open canvas and is not restored blindly after refreshing the page. Concurrent edits still reject stale saves; refreshing the browser list does not grant permission to overwrite a newer revision. Save success and failure notifications appear even when the browser is closed. Local controls remain in the Local projects section. Ctrl/Cmd + S uses the same action as the cloud Save button, including while editing input fields; it prevents the browser's Save Page dialog and ignores held-key repeats. Where cloud controls are unavailable, it retains the local named-save behavior.

The preview header shows the current project name after a successful local or cloud save or load. New projects show `Untitled`. Long names are visually truncated with an ellipsis; hovering reveals the full name. Selecting or copying a different project does not rename the current canvas.

Sign-in uses the email code, not session tokens supplied in a URL. Imported and loaded projects must use node and group IDs containing only letters, digits, underscores, or hyphens; projects with other IDs are rejected before replacing the current canvas.

Each serialized online project is limited to 50,000,000 bytes, including embedded images and fonts. Larger projects use resumable upload above 6,000,000 bytes. Upload or network failures may leave unreferenced files that count toward storage; cleanup failures are reported. Supabase plan quotas and inactivity restrictions also apply. Keep independent backups, as online saves are not a backup or version-history system.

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
npm run test:cloud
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
