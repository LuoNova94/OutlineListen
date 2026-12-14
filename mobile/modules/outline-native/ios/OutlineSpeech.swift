import AVFoundation
import Foundation

final class OutlineSpeech {
  private var pending: [SpeechWrite] = []
  private var active: SpeechWrite?

  private let numbers: NumberFormatter = {
    let formatter = NumberFormatter()
    formatter.locale = Locale(identifier: "zh_CN")
    formatter.numberStyle = .spellOut
    return formatter
  }()
  private let amount = try! NSRegularExpression(
    pattern: #"(?<![0-9.])(?:0|[1-9][0-9]{0,11})(?:\.[0-9]+)?(?![0-9]|\.[0-9])"#
  )

  // Identifiers and ordinals have already been spelled out by the reader.
  // Limit expansion to quantities so dates, versions and phone numbers keep
  // their context. Spell the fraction digit by digit, including trailing zeros.
  func readingText(_ text: String) -> String {
    let result = NSMutableString(string: text)
    for match in amount.matches(in: text, range: NSRange(location: 0, length: result.length)).reversed() {
      let before = result.substring(to: match.range.location)
      let after = result.substring(from: NSMaxRange(match.range))
      let labelled = before.range(of: #"(?:金额|余额|账款|收入|利润|费用|成本|总额|数量|资产|负债|增加|减少|合计|人民币|百分之|[￥¥])(?:为|是|达|约|[:：\s])*$"#, options: .regularExpression)
      let unit = after.range(of: #"^\s*(?:[万亿]?元|美元|港币|人民币|件|笔|股|吨)"#, options: .regularExpression)
      guard unit != nil || labelled != nil else { continue }
      let digits = result.substring(with: match.range).components(separatedBy: ".")
      guard var words = numbers.string(from: NSDecimalNumber(string: digits[0])) else { continue }
      words = words.replacingOccurrences(of: "〇", with: "零")
      if digits.count == 2 {
        let names = Array("零一二三四五六七八九")
        words += "点" + String(digits[1].compactMap { digit in digit.wholeNumberValue.map { names[$0] } })
      }
      result.replaceCharacters(in: match.range, with: words)
    }
    return result as String
  }

  static func voices() -> [[String: Any]] {
    AVSpeechSynthesisVoice.speechVoices().map { voice in
      // The system does not expose a per-voice offline guarantee.
      ["id": voice.identifier, "name": voice.name, "language": voice.language, "offline": NSNull(),
       "gender": voice.gender == .female ? "female" : voice.gender == .male ? "male" : "unknown",
       "quality": voice.quality.rawValue]
    }
  }

  func enqueue(
    text: String,
    voiceID: String?,
    outputURI: String,
    completion: @escaping (Result<Void, Error>) -> Void
  ) {
    do {
      let request = try SpeechWrite(text: text, voiceID: voiceID, outputURI: outputURI, completion: completion)
      pending.append(request)
      startNext()
    } catch {
      completion(.failure(error))
    }
  }

  private func startNext() {
    guard active == nil, !pending.isEmpty else { return }
    let request = pending.removeFirst()
    active = request
    request.start { [weak self, weak request] result in
      guard let request else { return }
      request.completion(result)
      guard let self, self.active === request else { return }
      self.active = nil
      self.startNext()
    }
  }
}

private final class SpeechWrite {
  let completion: (Result<Void, Error>) -> Void
  private let synthesizer = AVSpeechSynthesizer()
  private let utterance: AVSpeechUtterance
  private let output: URL
  private let temporary: URL
  private let lock = NSLock()
  private var file: AVAudioFile?
  private var finished = false

  init(text: String, voiceID: String?, outputURI: String, completion: @escaping (Result<Void, Error>) -> Void) throws {
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw OutlineNativeError("没有可合成的文字。")
    }
    let voice = voiceID.map { AVSpeechSynthesisVoice(identifier: $0) } ?? AVSpeechSynthesisVoice(language: "zh-CN")
    guard let voice else { throw OutlineNativeError("系统未提供所选语音。") }

    self.completion = completion
    utterance = AVSpeechUtterance(string: text)
    utterance.voice = voice
    output = try outlineFileURL(outputURI)
    let parent = output.deletingLastPathComponent()
    temporary = parent.appendingPathComponent(".speech-\(UUID().uuidString).wav")
  }

  func start(completion: @escaping (Result<Void, Error>) -> Void) {
    synthesizer.usesApplicationAudioSession = false
    synthesizer.write(utterance) { [weak self] buffer in
      guard let self, let result = self.consume(buffer) else { return }
      DispatchQueue.main.async {
        if case .failure = result { self.synthesizer.stopSpeaking(at: .immediate) }
        completion(result)
      }
    }

    DispatchQueue.main.asyncAfter(deadline: .now() + 60) { [weak self] in
      guard let self else { return }
      self.lock.lock()
      guard !self.finished else {
        self.lock.unlock()
        return
      }
      let result = self.finish(.failure(OutlineNativeError("系统语音合成超时，请检查语音资源。")))
      self.lock.unlock()
      self.synthesizer.stopSpeaking(at: .immediate)
      completion(result)
    }
  }

  private func consume(_ buffer: AVAudioBuffer) -> Result<Void, Error>? {
    lock.lock()
    defer { lock.unlock() }
    guard !finished else { return nil }

    do {
      guard let samples = buffer as? AVAudioPCMBuffer else {
        throw OutlineNativeError("系统返回了不支持的语音格式。")
      }
      // Some OS versions terminate a write with a single empty sample.
      if samples.frameLength <= 1 {
        guard file != nil else {
          throw OutlineNativeError("系统未生成音频，请检查所选语音是否已下载。")
        }
        file = nil
        if FileManager.default.fileExists(atPath: output.path) {
          _ = try FileManager.default.replaceItemAt(output, withItemAt: temporary)
        } else {
          try FileManager.default.moveItem(at: temporary, to: output)
        }
        return finish(.success(()))
      }
      if file == nil {
        try FileManager.default.createDirectory(at: output.deletingLastPathComponent(), withIntermediateDirectories: true)
        file = try AVAudioFile(
          forWriting: temporary,
          settings: [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: samples.format.sampleRate,
            AVNumberOfChannelsKey: samples.format.channelCount,
            AVLinearPCMBitDepthKey: 16,
          ],
          commonFormat: samples.format.commonFormat,
          interleaved: samples.format.isInterleaved
        )
      }
      try file?.write(from: samples)
      return nil
    } catch {
      return finish(.failure(error))
    }
  }

  private func finish(_ result: Result<Void, Error>) -> Result<Void, Error> {
    finished = true
    file = nil
    if case .failure = result { try? FileManager.default.removeItem(at: temporary) }
    return result
  }
}
