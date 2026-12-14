import AVFoundation
import SwiftUI

private let documents = URL.documentsDirectory
private let pine = Color(red: 0.06, green: 0.39, blue: 0.32)

struct Passage: Decodable {
  let title: String
  let source: String
  let spoken: String
  let compare: Bool

  var annotated: String {
    // Only amounts remain in Arabic numerals in these samples. The reader
    // has already normalized identifiers, list markers and English initials.
    let numbers = NumberFormatter()
    numbers.locale = Locale(identifier: "zh_CN")
    numbers.numberStyle = .spellOut
    let amount = try! Regex("[0-9]+(?:[.][0-9]+)?")
    return spoken.replacing(amount) { match in
      let digits = String(spoken[match.range])
      return numbers.string(from: NSDecimalNumber(string: digits)) ?? digits
    }
  }

  static let all = try! JSONDecoder().decode([Passage].self,
    from: Data(contentsOf: Bundle.main.url(forResource: "samples", withExtension: "json")!))
}

extension AVSpeechSynthesisVoice {
  var level: String {
    switch quality {
    case .enhanced: return "优化音质"
    case .premium: return "优质音质"
    default: return "标准音质"
    }
  }

  static func mandarin(_ all: [AVSpeechSynthesisVoice], male: Bool) -> AVSpeechSynthesisVoice? {
    let candidates = all.filter { $0.gender == (male ? .male : .female) }
    let preferred = male ? "李牧" : "语舒"
    return candidates.sorted {
      if $0.quality != $1.quality { return $0.quality.rawValue > $1.quality.rawValue }
      if $0.name != $1.name && ($0.name == preferred || $1.name == preferred) { return $0.name == preferred }
      return $0.identifier < $1.identifier
    }.first
  }
}

@MainActor final class Listening: NSObject, ObservableObject, AVAudioPlayerDelegate {
  private let service = OutlineSpeech()
  private var urls = [String: URL]()
  private var pending = Set<String>()
  private var report = [String: [String: String]]()
  private var player: AVAudioPlayer?
  @Published var voices = [AVSpeechSynthesisVoice]()
  @Published var index = 0
  @Published var male = false
  @Published var playing: String?
  @Published var failed = [String: String]()
  @Published var ready = Set<String>()
  @Published var message = ""
  var passage: Passage { Passage.all[index] }
  var voice: AVSpeechSynthesisVoice? { .mandarin(voices, male: male) }
  var systemKey: String { key(male, index, false) }
  var otherKey: String { key(male, index, true) }

  private func key(_ male: Bool, _ index: Int, _ comparison: Bool) -> String {
    let suffix = comparison ? "-compare" : ""
    return (male ? "male-" : "female-") + String(index) + suffix
  }

  private func save<T: Encodable>(_ value: T, _ file: String) {
    try? JSONEncoder().encode(value).write(to: documents.appendingPathComponent(file), options: .atomic)
  }

  func scan() {
    let installed = AVSpeechSynthesisVoice.speechVoices().filter { $0.language == "zh-CN" }
    save(installed.map { ["name": $0.name, "quality": String($0.quality.rawValue),
                          "gender": String($0.gender.rawValue), "id": $0.identifier] }, "voices.json")
    guard voices.map(\.identifier) != installed.map(\.identifier) || ready.isEmpty else { return }
    let old = [false, true].map { AVSpeechSynthesisVoice.mandarin(voices, male: $0)?.identifier }
    voices = installed
    let current = [false, true].map { AVSpeechSynthesisVoice.mandarin(installed, male: $0)?.identifier }
    if old != current { stop() }
    for i in Passage.all.indices {
      let item = Passage.all[i]
      for isMale in [false, true] {
        let label = key(isMale, i, false)
        let other = key(isMale, i, true)
        if item.compare, let url = Bundle.main.url(forResource: label, withExtension: "wav") {
          urls[other] = url
          ready.insert(other)
        }
        guard let voice = AVSpeechSynthesisVoice.mandarin(installed, male: isMale) else { continue }
        prepare(label, voice, item.annotated)
        if !item.compare { prepare(other, voice, item.source) }
      }
    }
  }

  func retry() {
    failed.removeAll()
    voices = []
    scan()
  }

  private func prepare(_ label: String, _ selected: AVSpeechSynthesisVoice, _ text: String) {
    let token = label + "-" + selected.identifier
    if report[label]?["voice"] == selected.identifier && ready.contains(label) { return }
    guard pending.insert(token).inserted else { return }
    ready.remove(label)
    failed[label] = nil
    let url = documents.appendingPathComponent(token + ".wav")
    service.enqueue(text: text, voiceID: selected.identifier, outputURI: url.path) { [weak self] result in
      guard let self else { return }
      self.pending.remove(token)
      let now = AVSpeechSynthesisVoice.mandarin(self.voices, male: label.hasPrefix("male-"))
      guard now?.identifier == selected.identifier else { return }
      do {
        try result.get()
        let audio = try AVAudioPlayer(contentsOf: url)
        guard audio.duration > 1, audio.prepareToPlay() else { throw OutlineNativeError("语音文件无法播放") }
        self.report[label] = ["voice": selected.identifier, "name": selected.name, "quality": selected.level,
                              "input": text, "file": url.lastPathComponent, "duration": String(audio.duration)]
        self.urls[label] = url
        self.ready.insert(label)
      } catch {
        self.failed[label] = error.localizedDescription
        self.report[label] = ["error": error.localizedDescription]
      }
      self.save(self.report, "report.json")
    }
  }

  func stop() {
    player?.stop()
    player = nil
    playing = nil
    message = ""
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  func listen(_ key: String) {
    let wasPlaying = playing == key
    stop()
    guard !wasPlaying, let url = urls[key] else { return }
    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playback, mode: .spokenAudio)
      try session.setActive(true)
      let next = try AVAudioPlayer(contentsOf: url)
      player = next
      next.delegate = self
      guard next.play() else { throw OutlineNativeError("播放失败，请重试") }
      playing = key
    } catch {
      stop()
      message = error.localizedDescription
    }
  }

  nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    let id = ObjectIdentifier(player)
    Task { @MainActor in
      if let current = self.player, ObjectIdentifier(current) == id { self.stop() }
    }
  }
}

struct VoiceTrial: View {
  @StateObject private var model = Listening()
  @Environment(\.scenePhase) private var phase

  private func listen(_ key: String, primary: Bool) -> some View {
    let isPlaying = model.playing == key
    let title = primary ? "试听苹果声音" : model.passage.compare ? "对比翻页听原声" : "对比苹果原读"
    return Button {
      model.listen(key)
    } label: {
      HStack(spacing: 10) {
        if model.ready.contains(key) {
          Label(isPlaying ? "停止试听" : title, systemImage: isPlaying ? "stop.fill" : "play.fill")
        } else if model.failed[key] != nil || model.voice == nil {
          Text("声音暂不可用")
        } else {
          ProgressView().tint(primary ? .white : pine)
          Text("正在准备")
        }
      }
      .font(.headline)
      .frame(maxWidth: .infinity, minHeight: 54)
      .foregroundStyle(primary ? Color.white : Color.primary)
      .background(primary ? pine : Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16))
    }.buttonStyle(.plain).disabled(!model.ready.contains(key))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 19) {
      HStack {
        Label("翻页听", systemImage: "waveform").font(.headline).foregroundStyle(.tint)
        Spacer()
        Text("设备端试听").font(.subheadline).foregroundStyle(.secondary)
      }
      Text("比较朗读效果").font(.title.bold())
      Picker("试听内容", selection: $model.index) {
        ForEach(Passage.all.indices, id: \.self) { i in Text(Passage.all[i].title).tag(i) }
      }.pickerStyle(.segmented)
      ScrollView {
        Text(model.passage.source)
          .font(.title3).lineSpacing(8)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(19).background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18))
      }.id(model.index).scrollBounceBehavior(.basedOnSize)
      VStack(spacing: 14) {
        HStack {
          Picker("音色", selection: $model.male) {
            Text("女声").tag(false)
            Text("男声").tag(true)
          }.pickerStyle(.segmented).frame(width: 140)
          Spacer()
          if let voice = model.voice {
            Text(voice.name + " · " + voice.level).font(.subheadline).foregroundStyle(.secondary)
          }
        }
        if let problem = model.failed[model.systemKey] ?? model.failed[model.otherKey] {
          Text(problem).font(.footnote)
          Button("重新准备") { model.retry() }
        } else if !model.message.isEmpty {
          Text(model.message).font(.footnote)
        } else if model.voice == nil {
          Button("重新检查系统声音") { model.scan() }
        }
        listen(model.systemKey, primary: true)
        listen(model.otherKey, primary: false)
        Text(model.passage.compare ? "两段使用同一份原文，点按可切换试听。" : "苹果声音使用本地读音词典，原读直接朗读原文。")
          .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
      }
    }
    .padding(.horizontal, 21).padding(.vertical, 16)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color(uiColor: .systemGroupedBackground))
    .tint(pine)
    .onAppear { model.scan() }
    .onChange(of: phase) { _, value in
      if value == .active { model.scan() }
      if value == .background { model.stop() }
    }
    .onReceive(NotificationCenter.default.publisher(for: AVSpeechSynthesizer.availableVoicesDidChangeNotification)) { _ in model.scan() }
    .onChange(of: model.male) { model.stop() }
    .onChange(of: model.index) { model.stop() }
  }
}

@main struct VoicePreview: App {
  var body: some Scene { WindowGroup { VoiceTrial() } }
}
