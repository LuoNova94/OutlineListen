import Foundation
import ImageIO
import PDFKit
import UIKit
import Vision

enum OutlineDocuments {
  private static let preferredLanguages = ["zh-Hans", "en-US"]

  static func supportsOCR() -> Bool {
    guard let supported = try? VNRecognizeTextRequest().supportedRecognitionLanguages() else { return false }
    return preferredLanguages.allSatisfy(supported.contains)
  }

  static func recognizeImage(_ uri: String) throws -> [[String: Any]] {
    let url = try outlineFileURL(uri)
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else {
      throw OutlineNativeError("无法读取这张图片。")
    }
    let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
    let orientation = (properties?[kCGImagePropertyOrientation] as? UInt32)
      .flatMap(CGImagePropertyOrientation.init(rawValue:)) ?? .up

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    let supported = try request.supportedRecognitionLanguages()
    request.recognitionLanguages = preferredLanguages.filter(supported.contains)
    guard !request.recognitionLanguages.isEmpty else {
      throw OutlineNativeError("当前系统不支持中文或英文识别。")
    }
    try VNImageRequestHandler(url: url, orientation: orientation).perform([request])

    return (request.results ?? []).compactMap { result in
      guard let candidate = result.topCandidates(1).first else { return nil }
      return makeBlock(text: candidate.string, confidence: Double(candidate.confidence), bounds: result.boundingBox)
    }
  }

  static func pdfInfo(_ uri: String) throws -> [String: Any] {
    let document = try openPDF(outlineFileURL(uri))
    var chapters: [[String: Any]] = []
    func visit(_ outline: PDFOutline, level: Int) {
      for index in 0..<outline.numberOfChildren {
        guard let child = outline.child(at: index) else { continue }
        let destination = child.destination ?? (child.action as? PDFActionGoTo)?.destination
        if let title = child.label, let page = destination?.page {
          let index = document.index(for: page)
          if (0..<document.pageCount).contains(index) {
            chapters.append(["title": title, "page": index, "level": level])
          }
        }
        visit(child, level: level + 1)
      }
    }
    if let outline = document.outlineRoot { visit(outline, level: 1) }
    return ["pageCount": document.pageCount, "chapters": chapters]
  }

  static func inspectPage(_ uri: String, index: Int, renderURI: String) throws -> [String: Any] {
    let input = try outlineFileURL(uri)
    let output = try outlineFileURL(renderURI)
    guard input.resolvingSymlinksInPath() != output.resolvingSymlinksInPath() else {
      throw OutlineNativeError("页面图像需要单独的输出路径。")
    }

    let document = try openPDF(input)
    guard index >= 0, index < document.pageCount, let page = document.page(at: index), let pageRef = page.pageRef else {
      throw OutlineNativeError("PDF 页码超出范围。")
    }
    let crop = pageRef.getBoxRect(.cropBox)
    let longSide = max(crop.width, crop.height)
    guard longSide.isFinite, longSide > 0, min(crop.width, crop.height) > 0 else {
      throw OutlineNativeError("PDF 页面尺寸无效。")
    }
    let scale = 2000 / longSide
    let rotated = pageRef.rotationAngle % 180 != 0
    let width = max(1, ((rotated ? crop.height : crop.width) * scale).rounded())
    let height = max(1, ((rotated ? crop.width : crop.height) * scale).rounded())
    let canvas = CGRect(x: 0, y: 0, width: width, height: height)
    let transform = pageRef.getDrawingTransform(.cropBox, rect: canvas, rotate: 0, preserveAspectRatio: true)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    let image = UIGraphicsImageRenderer(size: canvas.size, format: format).pngData { renderer in
      let context = renderer.cgContext
      context.setFillColor(UIColor.white.cgColor)
      context.fill(canvas)
      context.translateBy(x: 0, y: height)
      context.scaleBy(x: 1, y: -1)
      context.clip(to: canvas)
      context.concatenate(transform)
      context.drawPDFPage(pageRef)
    }
    try FileManager.default.createDirectory(at: output.deletingLastPathComponent(), withIntermediateDirectories: true)
    try image.write(to: output, options: [.atomic])

    let blocks = textLines(in: page).compactMap { line -> [String: Any]? in
      guard let text = line.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
      let pixels = line.bounds(for: page).applying(transform).intersection(canvas)
      guard !pixels.isEmpty, !pixels.isNull else { return nil }
      let normalized = CGRect(
        x: pixels.minX / width,
        y: pixels.minY / height,
        width: pixels.width / width,
        height: pixels.height / height
      )
      return makeBlock(text: text, confidence: 1, bounds: normalized)
    }
    var result: [String: Any] = ["width": Int(width), "height": Int(height), "blocks": blocks]
    if blocks.isEmpty { result["needsOcr"] = true }
    else if let needsOCR = pageNeedsOCR(pageRef) { result["needsOcr"] = needsOCR }
    return result
  }

  private static func openPDF(_ url: URL) throws -> PDFDocument {
    guard let document = PDFDocument(url: url), !document.isLocked else {
      throw OutlineNativeError("无法打开 PDF，文件可能损坏或已加密。")
    }
    return document
  }

  private static func textLines(in page: PDFPage) -> [PDFSelection] {
    guard page.numberOfCharacters > 0 else { return [] }
    return page.selection(for: NSRange(location: 0, length: page.numberOfCharacters))?.selectionsByLine() ?? []
  }

  private static func pageNeedsOCR(_ page: CGPDFPage) -> Bool? {
    guard let dictionary = page.dictionary else { return nil }
    var localResources: CGPDFDictionaryRef?
    // If the page inherits its resources, leave the OCR choice to the caller.
    guard CGPDFDictionaryGetDictionary(dictionary, "Resources", &localResources), let localResources else { return nil }
    var externalObject: CGPDFObjectRef?
    if CGPDFDictionaryGetObject(localResources, "XObject", &externalObject) ||
       CGPDFDictionaryGetObject(localResources, "Pattern", &externalObject) {
      return true
    }

    var content: CGPDFStreamRef?
    if CGPDFDictionaryGetStream(dictionary, "Contents", &content), let content {
      return containsInlineImage(in: [content])
    }
    var contents: CGPDFArrayRef?
    guard CGPDFDictionaryGetArray(dictionary, "Contents", &contents), let contents else { return nil }
    var streams: [CGPDFStreamRef] = []
    for index in 0..<CGPDFArrayGetCount(contents) {
      var stream: CGPDFStreamRef?
      guard CGPDFArrayGetStream(contents, index, &stream), let stream else { return nil }
      streams.append(stream)
    }
    return containsInlineImage(in: streams)
  }

  private static func containsInlineImage(in streams: [CGPDFStreamRef]) -> Bool? {
    guard !streams.isEmpty else { return nil }
    let marker = Data("BI".utf8)
    var previousEndsWithB = false
    for stream in streams {
      var format: CGPDFDataFormat = .raw
      guard let bytes = CGPDFStreamCopyData(stream, &format) as Data?, format == .raw else { return nil }
      // BI begins an inline image. Treat even a possible token as a reason to keep OCR.
      if bytes.range(of: marker) != nil || (previousEndsWithB && bytes.first == 0x49) { return true }
      if let final = bytes.last { previousEndsWithB = final == 0x42 }
    }
    return false
  }

  private static func makeBlock(text: String, confidence: Double, bounds: CGRect) -> [String: Any] {
    ["text": text, "confidence": confidence, "x": Double(bounds.minX), "y": Double(1 - bounds.maxY),
     "width": Double(bounds.width), "height": Double(bounds.height)]
  }
}
