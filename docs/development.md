# Kettu Drop · 传输与开发

## 使用细节

- **断点续传**　同一收件码只允许一个页面上传。换页面续传时，关闭原页面，等待约 8 秒，再打开原链接并选择原文件。浏览器会复核已确认的分块。退出或重载 Kettu 会结束会话。
- **批量发送**　文件按顺序上传。发送明细会标出重复文件、空文件、超出上限的文件和无效文件名。取消时只清理当前未完成的临时文件。手动关闭服务也会中断传输，异常退出可能留下隐藏的 `.part` 文件。
- **去重**　同名、同大小且首块匹配时，手机会校验其余分块。Mac 核对全部分块摘要和当前文件版本，无法确认时按新文件接收。清空收件记录会清除对应摘要，保留文件。
- **保存位置**　可在设置中选择或新建一级子文件夹。切换目录不会移动已收文件。最近收件支持在 Finder 中定位。
- **有效期**　初次等待扫码和下载分享的有效期为 1 小时。下载链接到期后仅允许当前请求完成。上传首块到达后最多续传 2 小时。每次送达后，原手机页面可继续发送，闲置 10 分钟后自动关闭。
- **ZIP 检查**　插件检查结尾与中央目录结构，不解压或验证压缩包内每个文件。分卷包和超大目录会提示检查限制。
- **测速**　手机发送约 10 MiB 测试数据。Mac 另写入约 16.7 MiB 临时文件，完成后清空再移入废纸篓。网络接收、两端校验和磁盘写入分别计时，分块往返耗时已包含 Mac 处理时间。

## Implementation

Uploads use 656 KiB chunks to stay below the listener’s inline Base64 limit. The phone starts with three requests in flight, increases to four on a stable connection and backs off on retries. Both devices verify each chunk with SHA-256. The Mac acknowledges only contiguous writes. These checks detect transfer errors but do not authenticate HTTP traffic.

Downloads use 512 KiB slices and support single HTTP byte ranges. The browser determines whether it can resume. Drop can prefetch one slice from an authorized file while sending the previous one.

The plugin runs `route` and `ifconfig` to find a local address, `nc` to check its own listening port and `open` to reveal a file or folder on request. A local check cannot rule out firewall restrictions or Wi-Fi client isolation.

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
