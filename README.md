# Kettu Drop · App

Send files between your phone and an Apple silicon Mac on the same local network. Open Drop in Kettu and scan the code with your phone. A browser is all you need on the phone.

[中文说明](https://github.com/szluyu99/kettu-drop/blob/app/README.zh-CN.md) · [App release](https://github.com/szluyu99/kettu-drop/releases/tag/v0.4.5) · [Plugin-only edition](https://github.com/szluyu99/kettu-drop/tree/main)

![The Mac sidebar and the phone upload page](.kettu/screenshots/01-share.png)

## Installation

Requires Kettu for macOS with native plugin support on Apple silicon. The transfer interface is in Simplified Chinese. This edition runs a native helper on demand from the Kettu sidebar. The helper has no separate window.

- **Marketplace** — Once listed, search for **Kettu Drop · App** and install it. Kettu downloads the matching helper from GitHub.
- **Manual install** — Download [the plugin ZIP](https://github.com/szluyu99/kettu-drop/releases/download/v0.4.5/Kettu-Drop-App-0.4.5-plugin.zip), extract it to a permanent location, then add the **Kettu Drop App** folder in Kettu under **Marketplace → Add → From a folder or file**. The separate `KettuDrop-arm64.zip` is the helper Kettu fetches automatically.

**First launch** — This release is ad-hoc signed and has no Apple notarization. macOS may block the helper. If you trust this build, check **System Settings → Privacy & Security → Open Anyway** for Kettu Drop, then retry from the plugin page. Updates may prompt again. Allow local network and folder access when prompted. If your Mac requires notarized apps, use the plugin-only edition.

## Transfer files

**Phone to Mac** — Open **Kettu Drop · App** in the sidebar. Scan the code and tap **选择文件并发送**. Select one or more files and keep the phone page in the foreground. Tap **继续发送** after delivery to send more with the same link.

Files go to `~/Downloads/Kettu Drop/` by default. While idle, click **更改** to choose a different folder with the macOS folder picker. **打开** reveals it in Finder. Changing folders leaves existing files in place.

**Mac to phone** — Click **发送至手机**. The system picker starts in your receiving folder when available. Select one file anywhere on the Mac and scan the new code to download it. Only that file is shared. Canceling the picker keeps the current code.

**Interrupted uploads** — Leave the page open for automatic retries. If you reopen the link, choose the original file to resume while the same session is active. Choosing a different file discards the partial upload. Reloading the page loses the remaining queue.

**Recent files** — Click a thumbnail to preview it, or reveal a file in Finder. Clearing the list keeps the files. Drop checks matching recent files by content before skipping duplicates. Name collisions get a numbered suffix.

<a href=".kettu/screenshots/02-batch.png"><img src=".kettu/screenshots/02-batch.png" width="49%" alt="Batch progress on both devices"></a>
<a href=".kettu/screenshots/03-recent.png"><img src=".kettu/screenshots/03-recent.png" width="49%" alt="Recent files and a local image preview"></a>

## Privacy and permissions

Use a trusted LAN. File transfers use unencrypted HTTP with no cloud relay. Anyone who can reach the Mac and has the link can use it. Keep codes private. Refresh the code to invalidate the old link or click **关闭服务** to stop the helper and discard unfinished uploads.

The native helper runs outside Kettu’s sandbox. It listens on the LAN, reads selected files, saves uploads and creates previews locally. Drop uses notifications for deliveries and writes a link to the clipboard only when you click Copy.

[Transfer details, troubleshooting and builds](https://github.com/szluyu99/kettu-drop/blob/app/docs/development.md) · [Third-party notices](THIRD_PARTY_NOTICES.txt)
