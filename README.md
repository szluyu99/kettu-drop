# Kettu Drop

在 Mac 的 Kettu 侧边栏打开收件码，用手机相机扫一扫，把文件直接传到 Mac。反向发送时，先在 Mac 上选一个文件，手机扫码下载。手机只需浏览器。

[下载 macOS 安装包](https://github.com/szluyu99/kettu-drop/releases/latest) · [English instructions](#english)

## 安装

适用于 Apple 芯片的 Mac，需要支持自定义插件页面的 Kettu 桌面版。当前界面为简体中文。

1. 下载并打开 Release 中的 DMG，把 **KettuDrop.app** 拖到 **Applications**。这是按需运行的收发程序，无需单独打开。
2. 把镜像中的 **Kettu Drop** 文件夹复制到本机固定位置。在 Kettu 的 Marketplace 中选择「添加」→「从文件夹或文件添加」，选中刚复制的文件夹。之后可以推出镜像。
3. 从 Kettu 侧边栏或搜索打开 **Kettu Drop**。首次使用时，根据系统提示允许本地网络、下载目录和通知权限。

该构建采用本地签名，未经 Apple 公证，macOS 可能阻止启动。可用 `shasum -a 256` 核对下载文件与 Release 的校验值，或直接从源码构建。插件使用 `process.run` 查找和启动本机程序，并通过 `system.notify` 提示收件。无需登录额外账号或运行模型。

## 收发和续传

- **手机发给 Mac**　扫码后选择一个文件，保持页面在前台，等手机显示「已保存」。文件保存在 `~/Downloads/Kettu Drop/`。同名文件自动加序号。最近 15 条收件记录支持在 Finder 定位，清空记录不删除文件。
- **Mac 发给手机**　点「选择文件发到手机」，选好后让手机扫新码。仅分享所选文件，链接有效期内可以重复下载，支持 HTTP Range。分享期间请勿修改原文件。
- **中断后继续**　短暂掉线自动重试。上传时重新打开同一链接，选择同一文件即可核对已上传部分并继续。单文件上限 8 GiB，从 8 MiB 起步，按网速在 4–64 MiB 间自动调整，上传时预先校验下一块。手机和 Mac 显示上传速度及预计剩余时间，逐块校验 CRC32。ZIP 仅检查目录是否可读，不展开内容。
- **结束**　等待扫码和下载分享有效期为 1 小时。开始收件后，续传期限为 2 小时。收件成功后保留 90 秒确认时间。到期或点击「关闭服务」会退出辅助进程。关闭服务会丢弃未完成的上传。

## 使用边界

仅在可信局域网使用。传输走明文 HTTP，二维码包含临时访问凭证。能连接此地址且持有码的人可上传或下载本次文件，请勿公开分享。CRC32 用于检测传输差错，无法防止主动篡改。无公网中继、云端存储或开机启动项。

扫码打不开时，请检查 Mac 和手机能否互访，Wi-Fi 是否启用了设备隔离，Mac 是否已休眠。切换网络后请关闭并重新开启服务。未使用私有 IPv4 地址的网络暂不支持。

更新前请完成当前传输，关闭服务。替换应用和插件目录后，在 Kettu 插件页面点「重新加载」。使用早期版本的用户也可将应用放在 `~/Applications`，有两份时优先使用系统应用程序目录。卸载时移除 Kettu 插件及收发应用。下载目录中的文件会保留。

## 从源码构建

需要 macOS、Apple 命令行工具、Go 1.22.5 或更高版本。构建 DMG 不需要 Node.js。

```sh
sh scripts/package.sh
```

输出在 `dist/`。仅开发本机程序时运行 `sh build.sh`。可选的 `sh prepare-local.sh` 会把构建产物复制到用户应用程序目录，遇到已有版本会停止。

### 测试

```sh
(cd helper && go vet ./... && go test -race -ldflags=-linkmode=external ./...)
sh scripts/setup-tests.sh
npm run check
node --test
python3 test/lifecycle.py build/KettuDrop.app/Contents/MacOS/KettuDrop
```

插件测试需要 Node.js 22 或更高版本及 Git。测试脚本从 Kettu 官方仓库检出固定版本的插件 API。最后一项需要先构建并连接局域网，会短暂打开测试端口并验证退出。

- `sh.kettu/` 包含插件与桌面界面。
- `helper/main.go` 管理生命周期和文件选择，`transfer.go` 管理监听和二维码，`http.go` 处理收发协议。手机页面内嵌于程序。
- 第三方许可见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。

## English

Kettu Drop moves files between an Apple silicon Mac and a phone browser over a trusted LAN. The interface is in Simplified Chinese.

Open the [latest DMG](https://github.com/szluyu99/kettu-drop/releases/latest). Drag KettuDrop.app to Applications. Copy the Kettu Drop folder to a permanent location and select it in Kettu under Marketplace → Add → From a folder or file. Open Kettu Drop in the sidebar. Scan to upload, or choose a file on the Mac to create a download QR code.

The helper is ad-hoc signed and has no Apple notarization. To build locally, run `sh scripts/package.sh` on macOS with Go and Apple command line tools. Traffic is unencrypted HTTP. Anyone with the temporary link and network access can use it. Stop the service to invalidate the link. Uploads resume only while the same session is running.
