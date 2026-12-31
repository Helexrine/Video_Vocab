# PotPlayer 生词侧栏

看本地影片时，侧栏和 PotPlayer 左右分屏，跟着播放进度显示生词。需要 64 位 Windows 10 或 11 和 PotPlayer，不用安装别的东西。Windows 10 可能要先装微软的 [WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。

## 用法

1. 双击 `VideoVocab.cmd`。它用系统自带的编译器编译，然后打开侧栏。
2. 用 PotPlayer 打开影片，再用 `Win+←` 和 `Win+→` 把两个窗口左右分屏，拖动中间的分界线调宽度。
3. PotPlayer 自己的字幕用侧栏的“原字幕”按钮关掉或打开。

- **字幕**：自动找影片旁边（以及 `Subs`、`字幕` 等子文件夹）的 SRT、ASS、VTT，没有时读 MKV 内封的文字字幕。双语字幕用英文挑词，暂停时中文一起显示。右下角可以换一份，也可以把字幕文件拖进侧栏，下次打开同一部影片会继续用。还不支持图片字幕。
- **播放时**：点生词展开词典，点书签加入生词表。
- **暂停时**：显示前后的字幕。点单词或拖选短语加入生词表，点时间从那句开始播放。
- **按键**：侧栏在前面时，空格播放或暂停，左右方向键跳到上一句、下一句。
- **PotPlayer 全屏时**：生词显示在画面右上角，暂停时显示当前句。`Ctrl+Alt+B` 开关生词提示。
- **跳转不准**：在 PotPlayer 的“定位”菜单里取消“以关键帧定位”。
- **和浏览器扩展搬生词**：在一边的“设置 → 备份”里保存备份，在另一边导入。

编译出的程序在仓库旁边的 `build` 文件夹。生词表、设置和日志在旁边的 `data` 文件夹，`video-vocab.json` 是当前数据，`.bak` 是上一份。

## 代码

界面是网页，直接使用扩展里的 `core.js`、`dicts.js`、`background.js` 和生词表页面，所以选词规则和导出格式始终一致。

| 文件 | 作用 |
| --- | --- |
| `src/Pot.cs` | 用 PotPlayer SDK 的窗口消息读取和控制播放 |
| `src/Mkv.cs`、`src/SubtitleFiles.cs` | 读内封字幕，找外挂字幕并识别编码 |
| `src/Overlay.cs` | 全屏时叠在画面上的文字 |
| `src/MainForm.cs`、`src/Store.cs` | 窗口、和网页的通信、数据文件 |
| `web/shim.js` | 用本程序代替扩展的 `chrome` 接口 |
| `web/subtitles.js` | 字幕解析，挑出英文字幕 |
| `web/sidebar.*`、`web/plain.css` | 侧栏界面和简约风格的颜色 |

`lib/` 是微软的 WebView2 SDK 1.0.4443.33，许可见其中的 `LICENSE.txt`。

```sh
node --test test/*.test.js
node test/desktop.e2e.js     # 用假的程序端测试界面
```
