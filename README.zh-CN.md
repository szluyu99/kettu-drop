# Kettu Drop · App

在 Mac 的 Kettu 侧边栏打开收件码，手机扫码就能传文件。两台设备连到同一局域网，手机只需浏览器。

[English](https://github.com/szluyu99/kettu-drop/blob/app/README.md) · [App 版下载](https://github.com/szluyu99/kettu-drop/releases/tag/v0.4.5) · [纯插件版](https://github.com/szluyu99/kettu-drop/tree/main)

![Mac 侧边栏收件码与手机发送页](.kettu/screenshots/01-share.png)

## 安装

适用于 Apple 芯片 Mac，需要支持原生插件的 Kettu 桌面版。收发程序随侧边栏按需启动，没有独立窗口。

- **商店安装**　上架后，在 Marketplace 搜索 **Kettu Drop · App** 并安装。Kettu 会从 GitHub 自动下载配套的收发程序。
- **手动安装**　下载 [插件 ZIP](https://github.com/szluyu99/kettu-drop/releases/download/v0.4.5/Kettu-Drop-App-0.4.5-plugin.zip)，解压到固定位置。在 Kettu → Marketplace → 添加 → 从文件夹或文件添加，选择 **Kettu Drop App** 文件夹并保留它。无需手动下载或打开 `KettuDrop-arm64.zip`。

**首次打开**　本版使用临时签名，未经 Apple 公证。若 macOS 拦截，请先确认你信任此版本，再前往「系统设置 → 隐私与安全性」，找到 Kettu Drop 并点「仍要打开」，回到插件详情页重新启动。更新后可能再次提示。按系统提示允许访问本地网络和所选目录。如果设备要求 Apple 公证，可使用纯插件版。

## 收发文件

**手机发给 Mac**　打开侧边栏的 **Kettu Drop · App**，手机扫码，点「选择文件并发送」。可一次多选，文件按顺序上传。传输期间请保持手机页面在前台。送达后点「继续发送」，无需重新扫码。

文件默认保存到 `~/Downloads/Kettu Drop/`。空闲时点「更改」即可用系统选择器切换收件目录，点「打开」可在 Finder 查看。已收到的文件保留在原位置。

**Mac 发给手机**　点「发送至手机」，系统选择器优先打开收件目录，也可以浏览其他位置。选择一个文件后，手机扫新码下载。仅共享所选文件，取消选择会保留原码。

**中断与续传**　短暂掉线时页面会自动重试。重新打开同一链接后，选择原文件可在本次服务内续传。改发其他文件会放弃未完成的进度。刷新页面后，队列中其余文件需要重新选择。

**最近收件**　点击缩略图预览图片，或在 Finder 中定位文件。清空记录会保留文件。重复上传时，Drop 会核对匹配的近期文件内容，确认相同后可跳过。同名新文件自动加序号。

<a href=".kettu/screenshots/02-batch.png"><img src=".kettu/screenshots/02-batch.png" width="49%" alt="多选发送与两端进度"></a>
<a href=".kettu/screenshots/03-recent.png"><img src=".kettu/screenshots/03-recent.png" width="49%" alt="最近收件与本地图片预览"></a>

## 隐私与权限

请在可信局域网使用。文件经明文 HTTP 直传，不经过云端中转。能访问这台 Mac 且持有链接的人都可使用该链接，请妥善保管二维码和链接。刷新二维码可让旧链接失效，点「关闭服务」会退出收发程序并丢弃未完成的上传。

原生收发程序在 Kettu 沙箱外运行，负责监听局域网、读取选中的文件、保存收件和生成本地预览。插件使用通知提醒收件，仅在点击复制时向剪贴板写入链接。

[传输细节、常见问题与构建](https://github.com/szluyu99/kettu-drop/blob/app/docs/development.md) · [第三方许可](THIRD_PARTY_NOTICES.txt)
