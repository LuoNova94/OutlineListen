import AVFoundation
import Foundation

// The sample must not take ownership of the book's queue or checkpoint.
// All commands run on the main queue. Only the current utterance may finish it.
@MainActor final class OutlineVoicePreview: NSObject, AVSpeechSynthesizerDelegate {
  private let synthesizer = AVSpeechSynthesizer()
  private var current: AVSpeechUtterance?
  private var completion: (() -> Void)?

  override init() {
    super.init()
    synthesizer.delegate = self
    synthesizer.usesApplicationAudioSession = false
  }

  func start(_ voiceID: String, text: String, completion: @escaping () -> Void) throws {
    guard let voice = AVSpeechSynthesisVoice(identifier: voiceID), voice.language == "zh-CN" else {
      throw OutlineNativeError("这个声音已不可用，请重新选择。")
    }
    stop()
    let utterance = AVSpeechUtterance(string: text)
    utterance.voice = voice
    current = utterance
    self.completion = completion
    synthesizer.speak(utterance)
  }

  func stop() {
    guard let current else { return }
    synthesizer.stopSpeaking(at: .immediate)
    finish(ObjectIdentifier(current))
  }

  private func finish(_ id: ObjectIdentifier) {
    guard current.map(ObjectIdentifier.init) == id else { return }
    let done = completion
    current = nil
    completion = nil
    done?()
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    let id = ObjectIdentifier(utterance)
    DispatchQueue.main.async { self.finish(id) }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    let id = ObjectIdentifier(utterance)
    DispatchQueue.main.async { self.finish(id) }
  }
}
