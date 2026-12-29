# Kettu Drop · App

[English guide](../README.md) · [中文使用说明](../README.zh-CN.md) · [Release notes](../CHANGELOG.md)

## 连接与续传

- 收发程序只在需要时运行。收件码和下载链接初始有效期为 1 小时。上传确认分块后续传窗口为 2 小时，送达后可在 10 分钟内继续发送。以侧边栏显示的时间为准。
- 手机端一次处理一个文件。分块按速度在 4–64 MiB 间调整，支持提前校验下一块。部分慢速连接会尝试重叠发送两个 4 MiB 的分块。服务端按顺序确认，逐块检查 CRC32。
- 网络短暂中断时，原页面会尝试补发未收到的部分。重新选文件时会核对已确认的分块。停止服务、退出 Kettu 或重载插件后无法恢复。改发其他文件会放弃之前的断点。
- 收件先写入目标目录中的临时文件。当前目录最近收件中同名、同大小的候选文件会进一步比对 SHA-256。单文件可点「仍然发送」保留另一份。ZIP 只检查目录能否读取，不能据此判断包内所有文件完整。
- 侧边栏最多保留 15 条收件记录。当前目录中未变化的图片可按需生成本地预览，源文件上限 12 MiB，支持程度取决于 macOS 解码器。清空记录不会删除文件。
- Mac 分享单个文件时，下载支持 HTTP Range。有效期内可重新下载，期间请勿修改原文件。

## 常见问题

**扫码打不开**　确认两端能通过局域网互访，Mac 没有休眠，系统允许 Kettu Drop 访问本地网络。访客 Wi-Fi 可能隔离设备。连接多个网络时，可从侧边栏选择手机能访问的私有 IPv4 地址。地址变更后请重扫当前码。

**写入慢或失败**　先查看目标卷是否挂载、可写且空间充足。空闲时将收件目录切换到本机磁盘进行对比。手机端「测速」使用合成数据，约传输 10 MiB。「发送至确认」包含网络、重试和 Mac 处理时间，不要与校验、写入时间相加。截图数据仅作界面示例。

**首次启动被拦截**　参阅[安装说明](../README.zh-CN.md)。GitHub 构建证明用于核对来源，Apple 公证属于另一项检查。此版本没有 Apple 公证。

## Build and test

Use an Apple silicon Mac with Xcode Command Line Tools, Go 1.22.5 or newer, Git, Node.js 22+ and Python 3.9+. Run from the repository root on the `app` branch.

```sh
sh scripts/setup-tests.sh
npm run check
npm test
(cd helper && go mod verify && go vet ./... && go test -race -ldflags=-linkmode=external ./...)
sh prepare-local.sh
python3 test/lifecycle.py local-plugin/build/KettuDrop.app/Contents/MacOS/KettuDrop
```

The setup script checks out a pinned Kettu plugin API. The lifecycle test needs a LAN address and briefly opens a listener. Add the generated `local-plugin` folder in Kettu for development. The script refuses to overwrite an existing folder. To stage another build, pass a fresh absolute destination to `prepare-local.sh`. For a self-contained local disk image, run `sh scripts/package.sh`.

- `sh.kettu/` contains the Kettu bridge, sidebar and history view.
- `helper/` contains the native process, embedded phone page and HTTP transfer logic. The program uses stdin/stdout to communicate with Kettu.
- `plugin.json` in source uses a local app path. The Marketplace package instead references an exact release asset with its byte length and SHA-256.

## Public build

The [App workflow](../.github/workflows/app.yml) tests and builds the helper on a GitHub-hosted macOS runner and attests the ZIP. Download the **macos-arm64** artifact for the release commit. Keep the inner ZIP unchanged.

```sh
gh run download "$RUN_ID" -n macos-arm64 -D build/release
gh attestation verify build/release/KettuDrop-arm64.zip --repo szluyu99/kettu-drop --source-digest "$(git rev-parse HEAD)"
python3 scripts/marketplace.py build/release/KettuDrop-arm64.zip
```

Publish the helper ZIP and plugin ZIP together under the matching version tag. Verify the downloaded release asset again before submitting the generated **Kettu Drop App** folder to Marketplace. Use a new version for each new helper. Keep the pure plugin on `main` and its listing separate.
