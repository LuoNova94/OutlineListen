import ExpoModulesCore
import Foundation
import NaturalLanguage

public final class OutlineNativeModule: Module {
  private lazy var playback = OutlinePlayback()
  private let speech = OutlineSpeech()
  @MainActor private lazy var voicePreview = OutlineVoicePreview()
  public func definition() -> ModuleDefinition {
    Name("OutlineNative")
    Events("onSpeechPreparationStopped")

    AsyncFunction("beginSpeechPreparation") { (id: String, title: String, totalPages: Int) -> Bool in
      OutlineSpeechPreparation.shared.begin(id: id, title: title, totalPages: totalPages) { [weak self] reason in
        self?.sendEvent("onSpeechPreparationStopped", ["id": id, "reason": reason])
      }
    }.runOnQueue(.main)

    AsyncFunction("updateSpeechPreparation") { (id: String, completedPages: Int, currentPage: Int) in
      OutlineSpeechPreparation.shared.update(id: id, completedPages: completedPages, currentPage: currentPage)
    }.runOnQueue(.main)

    AsyncFunction("endSpeechPreparation") { (id: String, success: Bool) in
      OutlineSpeechPreparation.shared.end(id: id, success: success)
    }.runOnQueue(.main)

    AsyncFunction("capabilities") { () -> [String: Any] in
      ["voices": OutlineSpeech.voices(), "ocr": OutlineDocuments.supportsOCR()]
    }

    AsyncFunction("previewAppleVoice") { (voiceID: String, text: String, promise: Promise) in
      do {
        try MainActor.assumeIsolated {
          try self.voicePreview.start(voiceID, text: self.speech.readingText(text)) {
            promise.resolve(nil)
          }
        }
      } catch {
        promise.reject("ERR_OUTLINE_PREVIEW", error.localizedDescription)
      }
    }.runOnQueue(.main)

    AsyncFunction("stopAppleVoicePreview") {
      MainActor.assumeIsolated { self.voicePreview.stop() }
    }.runOnQueue(.main)

    AsyncFunction("synthesize") { (text: String, voiceID: String?, outputURI: String, promise: Promise) in
      self.speech.enqueue(text: self.speech.readingText(text), voiceID: voiceID, outputURI: outputURI) { result in
        switch result {
        case .success:
          promise.resolve(nil)
        case .failure(let error):
          promise.reject("ERR_OUTLINE_SYNTHESIS", error.localizedDescription)
        }
      }
    }.runOnQueue(.main)

    // JS only sends a short window around a necessary cut. Return UTF-16
    // indices so supplementary Han characters keep the same offsets in JS.
    Function("speechWordEnds") { (text: String) -> [Int] in
      let tokenizer = NLTokenizer(unit: .word)
      tokenizer.setLanguage(.simplifiedChinese)
      tokenizer.string = text
      return tokenizer.tokens(for: text.startIndex..<text.endIndex).map { $0.upperBound.utf16Offset(in: text) }
    }

    AsyncFunction("recognizeImage") { (uri: String) in
      try autoreleasepool { try OutlineDocuments.recognizeImage(uri) }
    }

    AsyncFunction("pdfInfo") { (uri: String) in
      try autoreleasepool { try OutlineDocuments.pdfInfo(uri) }
    }

    AsyncFunction("inspectPdfPage") { (uri: String, pageIndex: Int, renderURI: String) in
      try autoreleasepool { try OutlineDocuments.inspectPage(uri, index: pageIndex, renderURI: renderURI) }
    }

    AsyncFunction("preparePlayback") { (clips: [OutlineClip], rate: Double, title: String, resume: Bool) in
      try self.playback.prepare(clips: clips, rate: rate, title: title, resume: resume)
    }.runOnQueue(.main)

    AsyncFunction("beginPlaybackSession") { (clips: [OutlineClip], options: OutlineSessionOptions) in
      try self.playback.beginSession(clips: clips, options: OutlinePlayback.SessionOptions(
        key: options.key, rate: options.rate, title: options.title, resume: options.resume,
        isFinal: options.isFinal, repeats: options.repeat
      ))
    }.runOnQueue(.main)

    AsyncFunction("appendPlaybackSession") { (key: String, clips: [OutlineClip], isFinal: Bool) in
      try self.playback.appendSession(key: key, clips: clips, isFinal: isFinal)
    }.runOnQueue(.main)

    AsyncFunction("playbackCheckpoint") { (key: String) in
      self.playback.checkpoint(for: key)
    }.runOnQueue(.main)

    AsyncFunction("seekPlayback") { (index: Int, positionMs: Int) in
      try self.playback.seekPlayback(index: index, positionMs: positionMs)
    }.runOnQueue(.main)

    AsyncFunction("stepParagraph") { (direction: Int) in
      try self.playback.stepParagraph(direction: direction)
    }.runOnQueue(.main)

    AsyncFunction("setPlaybackRate") { (key: String, rate: Double) in
      try self.playback.setPlaybackRate(key: key, value: rate)
    }.runOnQueue(.main)

    AsyncFunction("play") {
      try self.playback.play()
    }.runOnQueue(.main)

    AsyncFunction("pause") {
      self.playback.pause()
    }.runOnQueue(.main)

    AsyncFunction("stop") {
      self.playback.stop()
    }.runOnQueue(.main)

    AsyncFunction("skipPause") {
      self.playback.skipPause()
    }.runOnQueue(.main)

    AsyncFunction("playbackStatus") {
      self.playback.status()
    }.runOnQueue(.main)
  }
}

struct OutlineSessionOptions: Record {
  @Field var key: String = ""
  @Field var rate: Double = 1
  @Field var title: String = ""
  @Field var resume: Bool = false
  @Field var isFinal: Bool = false
  @Field var `repeat`: Bool = false
}

struct OutlineClip: Record {
  @Field var uri: String = ""
  @Field var paragraphId: String = ""
  @Field var kind: String = ""
  @Field var round: Int = 0
}

struct OutlineNativeError: LocalizedError {
  let message: String

  init(_ message: String) {
    self.message = message
  }

  var errorDescription: String? { message }
}

func outlineFileURL(_ uri: String) throws -> URL {
  if uri.hasPrefix("/") {
    return URL(fileURLWithPath: uri)
  }
  guard let url = URL(string: uri), url.isFileURL, !url.path.isEmpty else {
    throw OutlineNativeError("需要本地文件路径。")
  }
  return url
}
