# Video Vocab

看 YouTube 时不开完整字幕，只在视频旁边显示你可能不认识的词。暂停时才显示完整字幕，可以把没反应过来的词挑进生词表，再导出到 [HeronLab](https://github.com/Helexrine/HeronLab) 的 quiz 里复习。

适用于 Edge 和 Chrome（111 以上）。

## 安装

1. 下载这个仓库（Code → Download ZIP）并解压。
2. 打开 `edge://extensions`，开启“开发人员模式”。
3. 点“加载解压缩的扩展”，选择里面的 `extension` 文件夹。
4. 刷新已经打开的 YouTube 页面。

更新时覆盖原来的文件夹，在扩展页面点“重新加载”，再刷新 YouTube。生词表会保留；从浏览器里移除扩展会清空生词表。

## 用法

- **侧边生词**：词说出来前约 1 秒出现，说完后逐渐变暗。`＋` 加入生词表，`认识` 以后不再提示。影院模式和全屏时叠在画面右上角，鼠标移上去才显示按钮。
- **哪些词算生词**：侧栏底部可以快速切换，设置页有说明和例词预览。四种标准任选一种：
  - 词汇量：按认识多少个独立的词，派生词（unusable）和意思明显的合成词（playground）跟着词根走。
  - CEFR 等级：A1 到 C1。词表没有收录的词按常用程度估计。
  - 雅思分数：官方没有按分数划分的词表，这里由 CEFR 对照和词频换算，是近似值。
  - 考试词表：高考、四级、六级、考研、雅思、托福、GRE。
- **不会提示的词**：人名、地名、品牌，以及你标过“认识”的词。暂停时手动挑的词不受限制。
- **词典**：点生词左侧的小三角，在侧栏里展开词典解释。现有剑桥英汉、剑桥英英和柯林斯，设置页可以启用或停用、拖动排序、选择哪些默认展开。展开时视频会暂停，收起后继续播放，也可以在设置里关掉。每本词典都有“原网页”链接。
- **侧栏高度**：上下拖动侧栏底边，拉得越高，一次显示的词越多。
- **暂停**：显示当前句和上一句。点单词加入生词表，按住拖动可以选短语。加入过的词以后总会提示，再常用也会。
- **生词表**：点浏览器工具栏上的扩展图标，或侧栏的“生词表”。可以改释义、搜索、删除、恢复“认识”的词。
- **导出**：默认只导出新词，也可以勾选后导出。在 HeronLab 的 quiz 里打开“导入 / 草案”，选择下载的 JSON 文件。HeronLab 遇到同名单词卡会覆盖，重复导出前请留意。

生词和设置只存在本机浏览器里。只有展开词典时，扩展才会向对应的词典网站请求这个词的网页（不带 cookie），读到的内容不保存。

## 限制

- 只支持 YouTube，并且视频要有英文字幕（人工或自动生成）。
- 人工字幕只有整句的时间，句中每个词的时刻是估算的；自动字幕有逐词时间。
- 生词旁的简短释义来自离线词典，不会按上下文选词义。
- 展开的词典内容读自词典网页，需要联网。网页改版或拒绝读取时会提示，仍可以点“原网页”查看。词条版权归各词典所有。

## 开发

扩展没有构建步骤，`extension/` 就是全部内容。

| 文件 | 作用 |
| --- | --- |
| `src/inject.js` | 在页面环境里取得英文字幕 |
| `src/content.js` | 播放页的侧栏和暂停字幕 |
| `src/dicts.js` | 在线词典：网址和网页解析，每本一个模块 |
| `src/background.js` | 查词典，统一写入生词数据 |
| `src/core.js` | 字幕解析、生词筛选、导出格式（纯逻辑） |
| `pages/wordbook.*` | 生词表和设置页 |
| `data/dict.json` | 由 `tools/build_dict.py` 生成 |

```sh
node --test test/*.test.js              # 单元测试
npm i --no-save playwright && npx playwright install chromium
node test/e2e.js                        # 端到端测试，使用模拟的播放页
```

## 数据来源与许可

代码使用 MIT 许可。`extension/data/dict.json` 由以下数据合并而成，按 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 提供，详见 [NOTICE](extension/data/NOTICE.md)：

- 释义、音标、词形、考试大纲标注：[ECDICT](https://github.com/skywind3000/ECDICT)（MIT）
- 词频：[wordfreq](https://github.com/rspeer/wordfreq)（CC BY-SA 4.0，含 SUBTLEX 等语料）
- CEFR 等级：[CEFR-J Vocabulary Profile 1.5 与 Octanove Vocabulary Profile](https://github.com/openlanguageprofiles/olp-en-cefrj)
- 人名：Names Corpus，Mark Kantrowitz
