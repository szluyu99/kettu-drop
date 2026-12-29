# Kettu Drop

手机和 Mac 连上同一局域网，扫码就能互传文件。手机用浏览器即可，无需安装应用或注册账号。

[Kettu Marketplace](https://kettu.sh/marketplace/@zhenyu/kettu-drop) · [下载安装包](https://github.com/szluyu99/kettu-drop/releases/latest) · [English](https://github.com/szluyu99/kettu-drop#readme)

![Mac 收件二维码与手机扫码后的文件发送页面](.kettu/screenshots/01-share.png)

## 首次使用

1. 在 Kettu Marketplace 安装 **Kettu Drop**。
2. 在插件详情页选择收件目录，开启「允许局域网访问」。
3. 从 Mac 侧边栏打开 **Kettu Drop**，用手机扫码。

不方便扫码时，可复制二维码旁的上传或下载链接。刷新二维码后，旧链接立即失效。传输中无法刷新。

手动安装可从 [GitHub 下载插件 ZIP](https://github.com/szluyu99/kettu-drop/releases/latest)，解压到固定位置，再从 Marketplace 添加解压后的「Kettu Drop」文件夹。

## 收发文件

**手机发到 Mac**　点「选择文件并发送」，可多选，单个文件最大 8 GiB。传输时保持页面在前台。送达后点「继续发送」，无需重新扫码。

**Mac 发到手机**　点「发送至手机」，选好文件后用手机扫码下载。手机只能下载所选文件。使用「浏览 Mac…」选文件时，请保持插件页面打开。

**中断与重试**　批量发送中断时，点「重试当前文件」即可继续。取消剩余发送会保留已送达的文件。刷新页面会丢失待发队列。

**重复文件**　插件从最近 15 条收件记录中核对当前目录的文件。确认内容相同后跳过，单独发送时可点「仍然发送」另存一份。同名文件自动编号，保留原件。

**最近收件**　点图片缩略图可放大预览，按 Esc 关闭。预览在本机按需生成，不单独保存。支持 12 MiB 以内、像素总数不超过 5000 万的 JPEG、PNG、WebP、GIF 和 AVIF 静态预览。其他文件显示分类图标。

<a href=".kettu/screenshots/02-batch.png"><img src=".kettu/screenshots/02-batch.png" width="49%" alt="多选文件后，手机与 Mac 同步显示进度和传输速度"></a>
<a href=".kettu/screenshots/03-recent.png"><img src=".kettu/screenshots/03-recent.png" width="49%" alt="最近收件中的文件图标、图片缩略图和放大预览"></a>

## 连接与隐私

文件在局域网内直传，不经过云端。HTTP 未加密，请仅在可信网络使用，勿转发二维码或链接。

收件后闲置 10 分钟自动关闭，也可随时在 Mac 上关闭服务。

Kettu 将剪贴板读写合为一项权限。插件仅在点击复制时写入当前链接，不读取剪贴板。

插件按需监听局域网，读写授权目录，读取你选中的文件。它调用 macOS 工具检测本机网络、在 Finder 中定位文件，并在收件后发送系统通知。

[使用细节与开发说明](https://github.com/szluyu99/kettu-drop/blob/main/docs/development.md)
