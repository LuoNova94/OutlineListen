import AppKit
import CoreGraphics
import CoreText
import Foundation
import PDFKit

let args = CommandLine.arguments
guard args.count == 2 else {
  fputs("用法：swift fixtures/generate-pdf.swift <输出目录>\n", stderr)
  exit(2)
}
let output = URL(fileURLWithPath: args[1], isDirectory: true)
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
let sample = NSImage(contentsOf: root.appendingPathComponent("文字识别.png"))!
var imageBounds = CGRect(origin: .zero, size: sample.size)
let image = sample.cgImage(forProposedRect: &imageBounds, context: nil, hints: nil)!

func line(_ text: String, in context: CGContext, y: CGFloat, x: CGFloat = 34, size: CGFloat = 17) {
  let font = CTFontCreateWithName("PingFangSC-Regular" as CFString, size, nil)
  let text = NSAttributedString(string: text, attributes: [
    NSAttributedString.Key(rawValue: kCTFontAttributeName as String): font,
  ])
  context.textPosition = CGPoint(x: x, y: y)
  CTLineDraw(CTLineCreateWithAttributedString(text), context)
}

func pdf(_ name: String, pages: Int, sectionEvery: Int, chapterTitles: [Int: String]? = nil,
         draw: (CGContext, Int) -> Void) throws {
  let url = output.appendingPathComponent(name)
  var mediaBox = CGRect(x: 0, y: 0, width: 595, height: 842)
  let context = CGContext(url as CFURL, mediaBox: &mediaBox, nil)!
  for page in 1...pages {
    context.beginPDFPage(nil)
    draw(context, page)
    context.endPDFPage()
  }
  context.closePDF()
  guard let doc = PDFDocument(url: url), doc.pageCount == pages else { throw CocoaError(.fileReadCorruptFile) }
  let outline = PDFOutline()
  for index in stride(from: 0, to: pages, by: sectionEvery) {
    if let chapterTitles, chapterTitles[index + 1] == nil { continue }
    let entry = PDFOutline()
    entry.label = chapterTitles?[index + 1] ?? "第 \(index + 1) 页 · 章节"
    entry.destination = PDFDestination(page: doc.page(at: index)!, at: .zero)
    outline.insertChild(entry, at: outline.numberOfChildren)
  }
  doc.outlineRoot = outline
  guard doc.write(to: url) else { throw CocoaError(.fileWriteUnknown) }
  let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
  print("\(name) \(pages) 页 \(size) 字节")
}

try pdf("文字与扫描.pdf", pages: 3, sectionEvery: 1) { context, page in
  if page != 2 {
    line("第 \(page) 页 · 原文与跟读", in: context, y: 760)
    line("部门边际贡献＝部门销售收入－部门变动成本总额。", in: context, y: 716)
  }
  if page != 1 { context.draw(image, in: CGRect(x: 24, y: 400, width: 545, height: 251)) }
}

try pdf("标题与正文.pdf", pages: 3, sectionEvery: 1) { context, page in
  line("成本会计 · 学习讲义", in: context, y: 810, size: 10)
  line(["第一章 基础概念", "第二章 核算方法", "第三章 复习要点"][page - 1], in: context, y: 725, size: 23)
  line("成本需要按实际发生额计算。", in: context, y: 675, size: 13)
  line("图\(page) 产品成本示意", in: context, y: 570, size: 10)
  line("数据来源：内部演示数据", in: context, y: 548, size: 9)
  line("表\(page) 各期计算结果", in: context, y: 450, size: 10)
  for (index, row) in [["方式", "成功", "失败", "占比"], ["预读", "40", "10", "80%"], ["直读", "20", "30", "40%"]].enumerated() {
    for (column, cell) in row.enumerated() {
      line(cell, in: context, y: CGFloat(420 - index * 22), x: CGFloat(36 + column * 84), size: 10)
    }
  }
  line("示例中的项目数量合计为五个。", in: context, y: 290, size: 13)
  line("脚注：详见附表。", in: context, y: 82, size: 9)
  line("内部学习资料", in: context, y: 37, size: 8)
  line("第 \(page) 页", in: context, y: 25, x: 510, size: 8)
}

let chapters = [3: "第一章 会计基础", 4: "第二章 成本核算"]
try pdf("封面目录与正文.pdf", pages: 4, sectionEvery: 1, chapterTitles: chapters) { context, page in
  switch page {
  case 1:
    line("会计基础与成本核算", in: context, y: 520, x: 153, size: 32)
  case 2:
    line("目录", in: context, y: 725, x: 272, size: 26)
    for (index, number) in chapters.keys.sorted().enumerated() {
      line("\(chapters[number]!) ……………………………… \(number)", in: context, y: CGFloat(652 - index * 42), x: 105)
    }
  default:
    line(chapters[page]!, in: context, y: 725, x: 72, size: 24)
    let body = page == 3
      ? ["会计以货币作为主要计量单位。", "每笔业务都要有相应的凭证。"]
      : ["核算成本时，先确定核算对象。", "再按对象归集生产费用。"]
    for (index, text) in body.enumerated() {
      line(text, in: context, y: CGFloat(658 - index * 34), x: 72)
    }
  }
}

try pdf("序号与起点.pdf", pages: 4, sectionEvery: 1, chapterTitles: chapters) { context, page in
  if page < 3 {
    line("第 \(page) 页在所选范围之前，不应参与准备。", in: context, y: 658, x: 72)
  } else {
    line(chapters[page]!, in: context, y: 725, x: 72, size: 24)
    let body = page == 3
      ? ["下面列举三个例子。", "1. 银行存款属于资产吗？"]
      : ["（2）核对应付账款的金额。", "3、重分类时，应当注意哪些问题？"]
    for (index, text) in body.enumerated() {
      line(text, in: context, y: CGFloat(658 - index * 34), x: 72)
    }
  }
}

let sections = [1: "第一章 会计基础", 2: "第二节 成本核算"]
try pdf("重点与折行.pdf", pages: 2, sectionEvery: 1, chapterTitles: sections) { context, page in
  if page == 1 {
    line("会计基础与成本核算", in: context, y: 778, x: 162, size: 30)
    line(sections[page]!, in: context, y: 712, x: 72, size: 24)
    line("【重点】", in: context, y: 664, x: 72)
    line("会计以货币作为", in: context, y: 630, x: 72)
    line("主要计量单位。", in: context, y: 606, x: 72)
    line("重点：每笔业务都要有相应的凭证。", in: context, y: 556, x: 72)
  } else {
    line(sections[page]!, in: context, y: 725, x: 72, size: 22)
    line("（次重点）", in: context, y: 677, x: 72)
    line("归集费用时，应先确定核算对象。", in: context, y: 643, x: 72)
    line("本节的重点是核算方法。", in: context, y: 599, x: 72)
  }
}

var seed: UInt64 = 20261211
try pdf("300页.pdf", pages: 300, sectionEvery: 30) { context, page in
  line("第 \(page) 页 · 逐页解析验证", in: context, y: 760)
  line("只有准备好的页面才能进入收听范围。", in: context, y: 716)
  // Each page carries a unique grayscale image to exercise file I/O at about 6 MB.
  var pixels = Data(count: 144 * 144)
  pixels.withUnsafeMutableBytes { buffer in
    for offset in buffer.indices {
      seed = seed &* 6364136223846793005 &+ 1
      buffer[offset] = UInt8(truncatingIfNeeded: seed >> 32)
    }
  }
  let provider = CGDataProvider(data: pixels as CFData)!
  let grayscale = CGImage(width: 144, height: 144, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: 144,
    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: [], provider: provider, decode: nil,
    shouldInterpolate: false, intent: .defaultIntent)!
  context.draw(grayscale, in: CGRect(x: 35, y: 480, width: 96, height: 96))
}

try pdf("题干与识别选项.pdf", pages: 1, sectionEvery: 1) { context, _ in
  line("下列哪些项目属于流动资产？", in: context, y: 757, x: 82, size: 18)
  // Only the question and the closing sentences have a text layer.
  let raster = CGContext(data: nil, width: 1440, height: 1500, bitsPerComponent: 8, bytesPerRow: 0,
                         space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  raster.scaleBy(x: 3, y: 3)
  raster.setFillColor(gray: 1, alpha: 1)
  raster.fill(CGRect(x: 0, y: 0, width: 480, height: 500))
  raster.setFillColor(gray: 0, alpha: 1)
  line("CPA", in: raster, y: 466, x: 376, size: 19)
  let rows = ["A. 现金", "B. 银行存款", "C. 固定资产", "D. 应收账款", "1. 资产", "2. 负债", "编号：123456"]
  for (index, row) in rows.enumerated() {
    line(row, in: raster, y: CGFloat(414 - index * 60), x: 42, size: 20)
  }
  context.draw(raster.makeImage()!, in: CGRect(x: 40, y: 215, width: 480, height: 500))
  line("本期应收账款为123456。", in: context, y: 150, x: 82, size: 18)
  line("通过CPA考试后，会计师应当如实记录销售收入。", in: context, y: 100, x: 82, size: 18)
}
