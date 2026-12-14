# 本地验证样例

- 「序号与起点.pdf」由生成脚本创建。选第 3 页第二段后，队列应有三项正文，分别用阿拉伯数字加点、括号和顿号标记。男女声各生成三个片段。每段先读序号，稍停再读正文，序号和正文共享播放位置。切到第 4 页准备只保留后两项，第 1、2 页无需识别。

- `学习资料.md` 包含重复段落、嵌套列表、表格和代码块。导入后可核对原文顺序。
- `文字识别.png` 为自制 OCR 样图。应识别「离线朗读」「跟读停顿 5 秒」「不要跳过未识别页面」。
- T0 的中文语音使用验证页内置文本实时合成。
- 在 macOS 运行 `swift fixtures/generate-pdf.swift <输出目录>` 生成「文字与扫描.pdf」「标题与正文.pdf」「封面目录与正文.pdf」「重点与折行.pdf」和含章节书签的「300页.pdf」。输出目录可选临时目录。
- 「重点与折行.pdf」有 2 页。全文朗读只读正文，跳过书名、章名、节名和单独的「【重点】」「（次重点）」标记。第 1 页的「会计以货币作为」和「主要计量单位。」应连读成一句。下一行跳过「重点：」前缀，读出「每笔业务都要有相应的凭证。」。第 2 页应读出「归集费用时，应先确定核算对象。」和完整的「本节的重点是核算方法。」。
- 「封面目录与正文.pdf」有 4 页。全文朗读应跳过封面、目录及点线页码和各章标题，只读第 3、4 页的正文，从「会计以货币作为主要计量单位。」开始。PDF 书签分别指向第 3、4 页。
- 「标题与正文.pdf」共 3 页。全文朗读应从「成本需要按实际发生额计算。」开始，只读每页两行正文，跳过章名、重复页眉页脚、页码、题注、脚注及带数字的四列表格。
- 「配图与扫描正文.pdf」第一页配图中的独立「CPA」应保留在识别结果中。全文朗读跳过各章标题，从「会计以货币作为主要计量单位。」开始。第二页为整页扫描，正文中的「CPA」应逐字母朗读。第三页为纯文字，朗读应衔接至「接下来学习成本核算」。

## iPhone 普通话试听

在根目录用 Node 24 和 Xcode 运行 `bash fixtures/ios-voices/build.sh /tmp/VoicePreview.app /path/to/your-development.app`。第一个参数是尚未占用的输出路径，第二个参数是使用开发通配描述文件的本地 iOS 应用。第三个参数可指定实机导出的对照 WAV 所在目录。对照文件缺失时，使用同一系统声音直读原文。样文见 `ios-voices/samples.mjs`，在构建时复用正式应用的分句和编号转换。

运行 `xcrun devicectl device install app --device "$DEVICE" /tmp/VoicePreview.app` 和 `xcrun devicectl device process launch --device "$DEVICE" org.example.outlinelisten.voicepreview`。启动静默生成，没有自动播放。每次返回前台重查系统声音，同性别优先更高音质。查看界面显示的名称和音质，再点击两条试听按钮切换。前两组使用相同的教材原句，第三组比较词组读音和数值展开。用 `xcrun devicectl device copy from --device "$DEVICE" --domain-type appDataContainer --domain-identifier org.example.outlinelisten.voicepreview --source Documents --destination "$DEST"` 取回测试报告和样音。测试应用与正式应用的书架互相独立。
