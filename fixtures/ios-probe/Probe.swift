import AVFoundation
import Foundation
import UIKit
import Darwin

@main
final class Harness: UIResponder, UIApplicationDelegate {
  var window: UIWindow?
  private let speech = OutlineSpeech()
  private let playback = OutlinePlayback()

  func application(_ app: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
    let window = UIWindow(frame: UIScreen.main.bounds)
    let controller = UIViewController()
    controller.view.backgroundColor = .systemBackground
    let label = UILabel()
    label.translatesAutoresizingMaskIntoConstraints = false
    label.text = "OutlineListen 原生验证"
    controller.view.addSubview(label)
    NSLayoutConstraint.activate([
      label.centerXAnchor.constraint(equalTo: controller.view.centerXAnchor),
      label.centerYAnchor.constraint(equalTo: controller.view.centerYAnchor)
    ])
    window.rootViewController = controller
    window.makeKeyAndVisible()
    self.window = window
    Task { @MainActor in
      do {
        if CommandLine.arguments.contains("--resume") {
          try await runResume()
        } else if CommandLine.arguments.contains("--lock") {
          try await runLock()
        } else {
          try await runInitial()
        }
        #if targetEnvironment(macCatalyst)
        exit(EXIT_SUCCESS)
        #endif
      } catch {
        log("FAIL \(error.localizedDescription)")
        #if targetEnvironment(macCatalyst)
        exit(EXIT_FAILURE)
        #endif
      }
    }
    return true
  }

  private var directory: URL {
    if let directory = ProcessInfo.processInfo.environment["OUTLINE_PROBE_DATA"] {
      return URL(fileURLWithPath: directory, isDirectory: true)
    }
    return FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
  }

  private func path(_ name: String) -> URL { directory.appendingPathComponent(name) }

  private func log(_ text: String) {
    let line = "OUTLINE_T0 \(text)"
    print(line)
    fflush(stdout)
    if let data = (line + "\n").data(using: .utf8) {
      let target = path("t0-results.txt")
      if !FileManager.default.fileExists(atPath: target.path) { try? Data().write(to: target) }
      if let file = try? FileHandle(forWritingTo: target) {
        _ = try? file.seekToEnd()
        try? file.write(contentsOf: data)
        try? file.close()
      }
    }
  }

  private func require(_ condition: Bool, _ message: String) throws {
    if !condition { throw OutlineNativeError(message) }
  }

  private func renderDocuments() throws {
    let text = "原文朗读　听纲"
    let attrs: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 72), .foregroundColor: UIColor.black]
    let bounds = CGRect(x: 0, y: 0, width: 1000, height: 320)
    let image = UIGraphicsImageRenderer(size: bounds.size).pngData { ctx in
      ctx.cgContext.setFillColor(UIColor.white.cgColor)
      ctx.cgContext.fill(bounds)
      (text as NSString).draw(at: CGPoint(x: 90, y: 55), withAttributes: attrs)
      ("Outline Listen 123" as NSString).draw(at: CGPoint(x: 90, y: 155), withAttributes: attrs)
    }
    try image.write(to: path("ocr.png"))
    let recognized = try OutlineDocuments.recognizeImage(path("ocr.png").absoluteString)
    let observed = recognized.compactMap { $0["text"] as? String }.joined(separator: " | ")
    log("OCR output=\(observed) lines=\(recognized.count)")
    try require(observed.contains("原文朗读") && observed.contains("Outline Listen 123"), "Vision expected Chinese and English text")
    let pdf = UIGraphicsPDFRenderer(bounds: bounds).pdfData { ctx in
      ctx.beginPage()
      ("Outline Listen 123" as NSString).draw(at: CGPoint(x: 90, y: 155), withAttributes: attrs)
      ctx.beginPage()
      UIImage(data: image)?.draw(in: CGRect(x: 10, y: 10, width: 500, height: 160))
      ("PDF text" as NSString).draw(at: CGPoint(x: 90, y: 180), withAttributes: attrs)
    }
    try pdf.write(to: path("sample.pdf"))
    let info = try OutlineDocuments.pdfInfo(path("sample.pdf").absoluteString)
    let page = try OutlineDocuments.inspectPage(path("sample.pdf").absoluteString, index: 0, renderURI: path("page.png").absoluteString)
    let mixed = try OutlineDocuments.inspectPage(path("sample.pdf").absoluteString, index: 1, renderURI: path("mixed.png").absoluteString)
    let blocks = page["blocks"] as? [[String: Any]] ?? []
    log("PDF pages=\(info["pageCount"] ?? "?") rendered=\(page["width"] ?? "?")×\(page["height"] ?? "?") textNeedsOcr=\(page["needsOcr"] ?? "?") mixedNeedsOcr=\(mixed["needsOcr"] ?? "?") blocks=\(blocks)")
    try require(info["pageCount"] as? Int == 2 && blocks.contains(where: { ($0["text"] as? String)?.contains("Outline Listen 123") == true }), "PDF expected two pages and a text layer")
    try require(page["needsOcr"] as? Bool == false && mixed["needsOcr"] as? Bool == true, "PDF must keep OCR for a mixed page")
  }

  @MainActor
  private func synthesize(_ text: String, file: String) async throws {
    let output = path(file)
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      speech.enqueue(text: text, voiceID: nil, outputURI: output.absoluteString) { continuation.resume(with: $0) }
    }
    let audio = try AVAudioFile(forReading: output)
    let frames = AVAudioFrameCount(audio.length)
    let buffer = AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: frames)!
    try audio.read(into: buffer)
    let peak = UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength)).reduce(Float(0)) { max($0, abs($1)) }
    log("TTS file=\(file) frames=\(frames) durationMs=\(Int(Double(frames) * 1000 / audio.processingFormat.sampleRate)) peak=\(peak)")
    try require(frames > 0 && peak > 0.01, "TTS WAV must contain speech samples")
  }

  private func silence(seconds: Double, file: String = "pause.wav") throws {
    let format = AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1)!
    let length = AVAudioFrameCount(format.sampleRate * seconds)
    let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: length)!
    buffer.frameLength = length
    memset(buffer.floatChannelData![0], 0, Int(length) * MemoryLayout<Float>.size)
    let wave = try AVAudioFile(forWriting: path(file), settings: [
      AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: format.sampleRate,
      AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16
    ])
    try wave.write(from: buffer)
  }

  private func clips() -> [OutlineClip] {
    [
      OutlineClip(uri: path("one.wav").absoluteString, paragraphId: "one", kind: "speech", round: 1),
      OutlineClip(uri: path("pause.wav").absoluteString, paragraphId: "one", kind: "pause", round: 1),
      OutlineClip(uri: path("one.wav").absoluteString, paragraphId: "one", kind: "speech", round: 2),
      OutlineClip(uri: path("pause.wav").absoluteString, paragraphId: "one", kind: "pause", round: 2),
      OutlineClip(uri: path("two.wav").absoluteString, paragraphId: "two", kind: "speech", round: 2),
    ]
  }

  @MainActor
  private func runInitial() async throws {
    let voices = OutlineSpeech.voices()
    let chinese = voices.filter { ($0["language"] as? String)?.hasPrefix("zh") == true }
    log("capabilities voices=\(voices.count) Chinese=\(chinese.count) VisionChineseEnglish=\(OutlineDocuments.supportsOCR())")
    try renderDocuments()
    try await synthesize("先听原文，然后跟读五遍。", file: "one.wav")
    try await synthesize("这是下一段中文，朗读结束后可以继续复习。", file: "two.wav")
    try silence(seconds: 2)
    let missing = OutlineClip(uri: path("missing.wav").absoluteString, paragraphId: "missing", kind: "speech", round: 1)
    var rejectedMissing = false
    do {
      try playback.prepare(clips: [missing], rate: 2, title: "听纲原生验证", resume: false)
    } catch {
      rejectedMissing = true
      log("queue rejected missing audio: \(error.localizedDescription)")
    }
    try require(rejectedMissing, "unprepared audio must not enter the queue")
    let start = Date()
    try playback.prepare(clips: clips(), rate: 2, title: "听纲原生验证", resume: false)
    try playback.play()
    var last = ""
    var observed: [String] = []
    var pauseTested = false
    for _ in 0..<240 {
      let status = playback.status()
      let state = status["state"] as? String ?? ""
      let index = status["index"] as? Int ?? -1
      let key = "\(index):\(state)"
      if last != key {
        last = key
        observed.append(key)
        log("queue observed=\(key) elapsed=\(Date().timeIntervalSince(start)) position=\(status["positionMs"] ?? "?") duration=\(status["durationMs"] ?? "?")")
      }
      if key == "1:waiting", !pauseTested {
        try await Task.sleep(nanoseconds: 125_000_000)
        playback.pause()
        let before = playback.status()["positionMs"] as? Int ?? -1000
        try await Task.sleep(nanoseconds: 450_000_000)
        let after = playback.status()["positionMs"] as? Int ?? 1000
        log("wait freeze beforeMs=\(before) afterMs=\(after)")
        try require(before > 0 && abs(after - before) < 80, "pausing must freeze silent clip")
        try playback.play()
        pauseTested = true
      }
      if key == "3:waiting" { playback.skipPause() }
      if state == "completed" { break }
      if state == "error" { throw OutlineNativeError("queue reached error") }
      try await Task.sleep(nanoseconds: 75_000_000)
    }
    try require(["0:playing","1:waiting","2:playing","3:waiting","4:playing","4:completed"].allSatisfy(observed.contains), "expected queue observations")
    try playback.prepare(clips: clips(), rate: 2, title: "听纲原生验证", resume: false)
    try playback.play()
    try await Task.sleep(nanoseconds: 500_000_000)
    playback.pause()
    log("checkpoint saved=\(playback.status())")
    try require((playback.status()["positionMs"] as? Int ?? 0) > 0, "expected a positive checkpoint")
    try await Task.sleep(nanoseconds: 500_000_000)
    log("PASS original foreground checks")
  }

  @MainActor
  private func runResume() async throws {
    try playback.prepare(clips: clips(), rate: 2, title: "听纲原生验证", resume: true)
    try await Task.sleep(nanoseconds: 500_000_000)
    let resumed = playback.status()
    log("checkpoint after relaunch=\(resumed)")
    try require(resumed["state"] as? String == "paused" && (resumed["positionMs"] as? Int ?? 0) > 0, "restored checkpoint should remain paused")
    log("PASS restarted checkpoint")
  }

  @MainActor
  private func runLock() async throws {
    let start = Date()
    try silence(seconds: 45, file: "pause-45.wav")
    try silence(seconds: 10, file: "pause-10.wav")
    var queue = clips()
    queue[1].uri = path("pause-45.wav").absoluteString
    queue[3].uri = path("pause-10.wav").absoluteString
    try playback.prepare(clips: queue, rate: 1, title: "听纲锁屏验证", resume: false)
    try playback.play()
    log("Lock probe started; press the side button during the first silent clip.")
    var latest = ""
    var backgroundSpeechStarted = false
    var protectionUnavailable = false
    for _ in 0..<375 {
      let app = UIApplication.shared
      let background = app.applicationState == .background
      let protected = app.isProtectedDataAvailable
      let status = playback.status()
      let state = status["state"] as? String ?? ""
      let index = status["index"] as? Int ?? -1
      let observation = "\(index):\(state) background=\(background) protectedDataAvailable=\(protected)"
      if observation != latest {
        latest = observation
        log("lock \(observation) elapsed=\(Date().timeIntervalSince(start))")
      }
      if background && state == "playing" && index >= 2 { backgroundSpeechStarted = true }
      if background && !protected { protectionUnavailable = true }
      if state == "completed" {
        try require(background && backgroundSpeechStarted, "queue needs to advance and finish in the background")
        log("PASS background queue protectionUnavailable=\(protectionUnavailable)")
        return
      }
      if state == "error" { throw OutlineNativeError("background queue reached error") }
      try await Task.sleep(nanoseconds: 200_000_000)
    }
    throw OutlineNativeError("background queue did not finish in the probe interval")
  }
}
