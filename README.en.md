# Open Workbench — Open-source AI Desktop Workbench

[简体中文](README.md) | **English**

Keep accounts, reference assets, prompts, and generated results together in one Windows desktop workspace. Connect assets on an infinite canvas, generate videos through your signed-in web accounts, and save the results locally back to the canvas.

[Download for Windows](https://github.com/zhujiu-python/open-workbench/releases) · [User guide (Chinese)](docs/USER_GUIDE.md) · [Release notes (Chinese)](docs/RELEASE_NOTES.md) · [Report an issue](https://github.com/zhujiu-python/open-workbench/issues)

![Open Workbench: an open-source AI desktop workbench with isolated accounts, an infinite canvas, web automation, and video results returned to the canvas](docs/assets/project-overview-bilingual.png)

Current version: **v0.3.2 preview**. Desktop account management, the canvas, and web automation drivers are independently implemented. The application does not require the reference application's activation keys, license files, or proprietary plugins. Source code is open, and user data stays on your computer.

This is the English project documentation. The current application interface is in Chinese; instructions below retain the actual Chinese button labels and provide English translations.

## What it does

| Feature | How you use it |
| --- | --- |
| Multiple desktop accounts | Create, group, filter, and switch accounts, each with its own persistent web session |
| Infinite canvas | Organize text, images, video, audio, generation settings, accounts, and groups; connect references, arrange nodes, and undo or redo edits |
| Web-based video generation | Use signed-in Doubao or Dola accounts to enter prompts, upload image references, check model parameters, and track results |
| Image and text generation | Configure a compatible service URL, API key, and models under “模型渠道” (Model channel), then submit tasks from the canvas |
| Local asset library | Search, open, locate, and import assets; save generated results and export images or videos |
| Proxies and backups | Manage account proxies, test outbound connections, create full login backups, and import or restore compatible formats |

The account manager provides entries for Doubao, Jimeng, Qianwen, Kimi, Dola, Lovart, OiiOii, and custom websites. **A website entry does not mean that automated generation is implemented for that platform.** Current video drivers target Doubao and Dola; other entries can be used as isolated web sessions.

One real Doubao workflow has been completed with **Seedance 2.0 Fast, 15 seconds, 16:9, and an image reference**: automatic web interaction → platform generation → download through the same account → local asset storage → update the original video node → actual playback. The resulting MP4 was 1280×720 and 15.05 seconds long. See the [release notes (Chinese)](docs/RELEASE_NOTES.md) for the process and verification scope.

## Interface preview

**Account workspace:** organize accounts by platform and purpose while keeping each account's login session separate.

![The account workspace showing unsigned-in example accounts for Doubao, Jimeng, Kimi, and Qianwen](docs/assets/account-workspace.png)

**Infinite canvas:** connect reference images, shot prompts, and an account to a video generation node.

![The infinite canvas with an original sunset-dune sample image, a Chinese prompt, and an example account connected to a video node awaiting generation](docs/assets/infinite-canvas.png)

These are screenshots of the actual application with example accounts and original sample artwork. The video node is awaiting generation; the screenshots do not show a fabricated completed task.

## Download and launch

1. Open [Releases](https://github.com/zhujiu-python/open-workbench/releases) and download the Windows x64 application archive.
2. Extract the entire archive to a local folder.
3. Double-click `OpenWorkbench.exe` inside that folder.

Keep the entire application folder. The executable depends on the accompanying runtime files and cannot be copied on its own. The packaged application does not require a separate Node.js installation. This version runs from an extracted folder; an installer, code signing, and automatic updates are not yet provided.

Video generation uses your own platform accounts and their available quotas. Image and text generation use the model services you configure. You complete platform sign-in yourself.

## Generate your first video

1. Click **“＋”** in the main window to create a Doubao account entry. Open its web page and sign in. Make sure automatic use is enabled for that account.
2. Click **“无限画布”** (Infinite canvas) in the top toolbar to open the canvas window.
3. Use **“导入资产”** (Import assets) to add a reference image, then add a video node from the bottom toolbar.
4. Select the video node and click **“组装提示词”** (Compose prompt). Use **“＋”** in the reference strip to select an image, or connect an image node to the video node. Enter your prompt; use `@` to reference connected content.
5. Select **Seedance 2.0 Fast**. Under **“生成参数”** (Generation parameters), choose **“豆包生成”** (Generate with Doubao), **15 seconds**, and **16:9**. This is the configuration covered by the completed real-platform task.
6. Click **“生成”** (Generate), or **“开始生成”** (Start generation) inside the node, once. The workbench operates the corresponding account's web page, tracks the task, saves the completed video, and returns it to the canvas.

Keep the workbench and account page running during generation. Avoid manually changing that task's draft, parameters, or conversation. If you see **“提交结果不明”** (Submission outcome unknown), keep the current task and let the application query its status. Clicking Generate again may create a new request.

To select an account explicitly, add an account node to the canvas and connect it to the video node. Without an explicit selection, the account pool first prefers the manager's current available account, then selects according to platform and account availability.

### What automatic confirmation covers

For the current task, the application can handle the recognized Doubao material-rights **“安全确认”** (Safety confirmation) dialog. It can also reply **“确认”** (Confirm) once when a unique parameter-confirmation message in the same conversation matches the original model, duration, and aspect ratio. Make sure you have the necessary rights to use uploaded material before generating.

Both actions are tied to the original task, recorded, and performed only once. Sign-in, CAPTCHAs, payments, subscriptions, and dialogs with different content require manual action. The application does not click every “Confirm” button it finds on a page.

**“停止接收结果”** (Stop receiving results) stops local tracking only. A task already submitted to the platform may continue running. After a restart, recovery queries the original task without automatically submitting generation again.

## Common canvas operations

| Action | Controls |
| --- | --- |
| Add nodes | Choose text, image, video, settings, or account from the bottom toolbar; add audio through “导入资产” (Import assets) |
| Select multiple nodes | Drag over empty canvas space to box-select, or hold Ctrl while selecting |
| Pan | Hold Space and drag, or drag with the middle mouse button |
| Zoom | Use the mouse wheel or the zoom control at the bottom left |
| Connect references | Drag from a node's connection point, or choose references in “组装提示词” (Compose prompt) |
| Undo and redo | Ctrl+Z and Ctrl+Y, or the bottom toolbar buttons |
| Export a canvas | Canvas menu → “导出当前画布” (Export current canvas) |
| Save images or videos | Select a node → “另存为” (Save as) |

The canvas saves automatically, and window closure waits for pending edits to be saved. The current video generation workflow accepts text and image references. Audio and video nodes can be organized and played, but are not yet supported as reference inputs for this workflow.

## Configure image and text models

Open **“配置”** (Settings) at the top right of the canvas. Under **“模型渠道”** (Model channel), enter the service URL, API key, image model, and text model, then save. Select the corresponding model in the generation node.

The model channel is a global configuration. Image and text generation depend on the interfaces and models supported by your configured service. Video generation uses existing web accounts from the account manager, rather than this API key. Model names, membership-dependent parameters, and available quotas are determined by the account's current platform page.

## Local data and migration

The default data directory is `%APPDATA%\OpenWorkbench`. Account sessions, canvases, tasks, and assets are stored locally. Set `OWB_DATA_DIR` before launch to use another directory.

Model keys, proxy credentials, and persisted copies of session cookies use Windows system encryption. **Login files exported with “完整备份” (Full backup) contain sensitive session data in plaintext.** Keep them private; do not upload them to GitHub, share them in a group, or attach them to an issue. Use the application's backup features when migrating between Windows users. Directly copying system-encrypted data is not guaranteed to work under another user.

## Run from source

Node.js 22 or newer is required. Installing dependencies for the first time requires internet access.

```powershell
git clone https://github.com/zhujiu-python/open-workbench.git
cd open-workbench
npm ci
npm run setup:desktop
npm start
```

You can also double-click `启动桌面版.cmd` in the source folder. The user-facing application is the Windows desktop program; the loopback HTTP service is used for internal desktop communication.

Build and verification commands:

```powershell
npm run check
npm test
npm run test:desktop
npm run test:desktop-ui
npm run package:win
node scripts/package-smoke.mjs
npm run package:source
```

The Windows application folder is written to `dist/OpenWorkbench-win32-x64/`. Local video processing and related media tests require FFmpeg and ffprobe. Install them yourself, or set their absolute paths with `OWB_FFMPEG` and `OWB_FFPROBE`; neither tool is bundled. UI tests also require Playwright and Chromium. By default, `npm test` skips UI suites that require explicit opt-in.

## Verification scope

- v0.3.2 completed the real Doubao video generation and canvas-return workflow described above. Dola, Doubao canvas mode, other models, and other parameter combinations have not all completed real-platform acceptance testing.
- The recorded public-source verification checked 182 JavaScript files. Default tests in a clean directory reported 456 tests: 432 passed, 0 failed, and 24 skipped. Passing the default suite does not substitute for real-platform generation.
- Website changes, account permissions, model quotas, and network conditions may affect the web drivers. The application stops with a reason when controls, task ownership, or parameters cannot be determined reliably.
- This is a preview release. Appearance, interaction, and data compatibility remain under verification; complete feature or pixel-level equivalence with the reference application is not claimed.

## Contribute

Open an [issue](https://github.com/zhujiu-python/open-workbench/issues) with your application version, reproduction steps, expected behavior, and actual behavior. For web automation problems, include the platform, model, duration, aspect ratio, and stage where the task stopped. Hide account identities and private content in screenshots. Do not submit cookies, API keys, or full login backups.

Newly written workbench code is licensed under the **[MIT License](LICENSE)**. Third-party components and web services retain their own terms. The project does not distribute the reference application's proprietary code, license files, original plugins, or user data. See [third-party notices](THIRD_PARTY_NOTICES.md).

## Community and feedback

**AI时代资源网 (AI Era Resource Community) — QQ group: 735241369**

Discuss usage, share creation workflows, and report problems. Scan the QR code below or search for the group number in QQ.

<img src="docs/assets/qq-group.jpg" alt="QR code for the AI时代资源网 QQ community, group number 735241369" width="420">
