# Kettu Drop

Scan a QR code to share files between your phone and Mac on the same local network. All you need on your phone is a browser. The transfer pages are in Simplified Chinese.

[中文说明](https://github.com/szluyu99/kettu-drop/blob/main/README.zh-CN.md) · [Plugin ZIP](https://github.com/szluyu99/kettu-drop/releases/latest)

## Get started

1. Install **Kettu Drop** from Kettu Marketplace on your Mac.
2. Choose a receiving folder and enable **Allow from your local network** on the plugin page.
3. Open **Kettu Drop** in the sidebar and scan the code with your phone.

For a manual install, extract the plugin ZIP into a permanent location and add the extracted folder in Marketplace.

## Share files

**Phone to Mac** — Select one or more files, up to 8 GiB each. Keep the page in the foreground. Tap **继续发送** to send more without scanning again.

**Mac to phone** — Click **发送至手机**, choose a file and scan the new code. Only that file is shared. If you use **浏览 Mac…**, keep the plugin panel open during the download.

**Interrupted transfers** — Retry the current file to continue a batch. Cancelling leaves delivered files intact. Reloading the page discards the queue.

**Duplicates** — Drop checks the last 15 receipts for matches in the current folder. It skips verified duplicates. For a single file, tap **仍然发送** to save another copy. Name collisions get a numbered suffix.

## Privacy

Transfers stay on your local network. HTTP is unencrypted. Use a trusted network and keep codes and links private.

The service closes after 10 idle minutes following delivery. Stop it on the Mac at any time, or generate a new code to invalidate the old link.

Drop listens for local connections on demand, reads and writes the authorized folder, and reads files you select. It uses macOS tools to check the local network and reveal files in Finder, and sends a notification on delivery.

[Transfer details and development](https://github.com/szluyu99/kettu-drop/blob/main/docs/development.md) · [Earlier App edition](https://github.com/szluyu99/kettu-drop/tree/app)
