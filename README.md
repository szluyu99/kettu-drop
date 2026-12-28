# Kettu Drop

Scan a QR code to move a file between a phone browser and a Mac on the same trusted local network. Kettu runs the transfer service on demand. The phone needs no app or account. The transfer pages are in Simplified Chinese.

[中文使用说明](README.zh-CN.md) · [Plugin downloads](https://github.com/szluyu99/kettu-drop/releases/latest) · [Standalone App edition](https://github.com/szluyu99/kettu-drop/tree/app)

## Install

The default branch now contains the plugin edition. Its first public version is 0.2.2. The older [App edition v0.3.0](https://github.com/szluyu99/kettu-drop/releases/tag/v0.3.0) uses a separate version series and requires a macOS helper.

1. Download the Kettu Drop plugin ZIP from GitHub Releases, extract it into a permanent folder and add that folder in Kettu’s Marketplace. If installed from the Marketplace catalog, skip the ZIP.
2. On the plugin page, choose a receiving folder and enable **Allow from your local network**. Use a dedicated folder for incoming files.
3. Open **Kettu Drop** in the sidebar. Scan the code on the Mac with the phone and open the link in a browser.

## Transfer files

- **Phone to Mac** — Choose a file up to 8 GiB. Keep the browser in the foreground until the Mac confirms the save. Existing files are preserved with a numbered filename. One page at a time can upload. To resume in a different tab, close the original page, wait about eight seconds, open the same link and select the original file. The browser verifies the received portion in parallel when supported, with sequential verification as a fallback.
- **Mac to phone** — Select **发送至手机**, pick a file, keep the panel open and scan the new code. For large files, use **目录直发** to browse the authorized folder on the Mac, select a file and generate a download code. This streams the file directly from Kettu without passing file bytes through the panel. The phone cannot browse the folder. Only the selected file is shared. Repeated downloads and HTTP byte ranges are supported.
- **Settings** — Select or create a subfolder inside the authorized folder. To change the parent folder or LAN permission, use the plugin page. Finder actions and clearing recent history leave your files in place.
- **Diagnostics** — The speed test sends about 10 MiB of generated data over the LAN and measures network receive, both endpoints’ SHA-256 verification and sustained writes to a temporary file. The per-block round trip includes processing on the Mac. Incoming ZIP files are checked for directory structure only.
- **Stop** — Idle upload codes and download links last one hour. Uploads have two hours from the first block to finish, followed by a 90-second confirmation window. Closing the service discards incomplete uploads. Quitting or reloading Kettu ends the session.

## Privacy and permissions

Use only a trusted LAN. HTTP traffic is unencrypted. Anyone with the temporary link and network access can use this transfer. Do not forward the link. No public relay, cloud upload, analytics or background daemon is included.

Kettu's listener receives HTTP requests. File access uses the folder and optional file you authorize. The plugin reads macOS network information with route and ifconfig, checks its own local address and port with nc, and opens Finder with open on request. System notifications announce completed uploads. A local check cannot detect Wi-Fi client isolation or every firewall rule.

## Development

Use Node.js 22 or later, Git and Python 3. The setup script installs the test harness from a pinned Kettu revision.

```sh
sh scripts/setup-tests.sh
npm run build
npm run check
npm test
npm run package
```

Edit controller.js (event routing), src/ (transfer and session logic), phone.html, hash-worker.js, resume.js and sh.kettu/ui. The build embeds the phone page and a readable SHA-256 browser fallback in sh.kettu/main.js. Packaging writes the installable ZIP and checksum to dist. To benchmark a fresh upload session, run `python3 bench.py 64 --inbox "/path/to/receiving/folder"` and provide the temporary URL on standard input. It generates test bytes and removes the verified test file.

Third-party code and licenses are listed in THIRD_PARTY_NOTICES.txt.
