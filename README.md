# Kettu Drop

Scan a QR code to share files between your phone and Mac on the same local network. All you need on your phone is a browser. The transfer pages are in Simplified Chinese.

[中文说明](https://github.com/szluyu99/kettu-drop/blob/main/README.zh-CN.md) · [Kettu Marketplace](https://kettu.sh/marketplace/@zhenyu/kettu-drop) · [Plugin ZIP](https://github.com/szluyu99/kettu-drop/releases/latest)

![Kettu Drop on Mac next to the phone’s file picker page after scanning the QR code](.kettu/screenshots/01-share.png)

## Get started

1. Install **Kettu Drop** from Kettu Marketplace on your Mac.
2. Choose a receiving folder and enable **Allow from your local network** on the plugin page.
3. Open **Kettu Drop** in the sidebar and scan the code with your phone.

You can also copy the upload or download link next to the QR code. Refreshing the code invalidates the old link immediately. Refresh is disabled during transfers.

Kettu groups clipboard access into one permission. Drop only writes the link when you click Copy and never reads the clipboard.

For a manual install, extract the plugin ZIP into a permanent location and add the extracted folder in Marketplace.

## Share files

**Phone to Mac** — Select one or more files, up to 8 GiB each. Keep the page in the foreground. Tap **继续发送** to send more without scanning again.

**Mac to phone** — Click **发送至手机**, choose a file and scan the new code. Only that file is shared. If you use **浏览 Mac…**, keep the plugin panel open during the download.

**Interrupted transfers** — Retry the current file to continue a batch. Cancelling leaves delivered files intact. Reloading the page discards the queue.

**Duplicates** — Drop checks the last 15 receipts for matches in the current folder. It skips verified duplicates. For a single file, tap **仍然发送** to save another copy. Name collisions get a numbered suffix.

**Recent files** — Click a thumbnail to preview the image. Press Esc to close it. Drop generates still previews locally on demand for JPEG, PNG, WebP, GIF and AVIF files up to 12 MiB and 50 megapixels. Other files show type icons.

<a href=".kettu/screenshots/02-batch.png"><img src=".kettu/screenshots/02-batch.png" width="49%" alt="A batch upload showing the same progress and transfer speed on both devices"></a>
<a href=".kettu/screenshots/03-recent.png"><img src=".kettu/screenshots/03-recent.png" width="49%" alt="Recent files on Mac with thumbnails, Finder shortcuts and a larger image preview"></a>

## Privacy

Transfers stay on your local network. HTTP is unencrypted. Use a trusted network and keep codes and links private.

The service closes after 10 idle minutes following delivery. Stop it on the Mac at any time, or generate a new code to invalidate the old link.

Drop listens for local connections on demand, reads and writes the authorized folder, and reads files you select. It uses macOS tools to check the local network and reveal files in Finder, and sends a notification on delivery.

[Transfer details and development](https://github.com/szluyu99/kettu-drop/blob/main/docs/development.md) · [Earlier App edition](https://github.com/szluyu99/kettu-drop/tree/app)
