import AVFoundation
import CryptoKit
import Foundation
import MediaPlayer
import UIKit

// Expo calls and system callbacks access the queue on the main thread.
final class OutlinePlayback {
  struct SessionOptions {
    let key: String
    let rate: Double
    let title: String
    let resume: Bool
    let isFinal: Bool
    let repeats: Bool
  }

  private struct PreparedClip {
    let clip: OutlineClip
    let url: URL
  }

  private struct QueuePosition: Equatable {
    var index = 0
    var cycle = 1
  }

  private let player = AVQueuePlayer()
  private let session = AVAudioSession.sharedInstance()
  private let defaults = UserDefaults.standard
  private let queueDepth = 6
  private var clips: [PreparedClip] = []
  private var itemPositions: [ObjectIdentifier: QueuePosition] = [:]
  private var nextPosition = QueuePosition()
  private var observedItem: AVPlayerItem?
  private var sessionKey: String?
  private var isFinal = true
  private var repeats = false
  private var itemObservation: NSKeyValueObservation?
  private var statusObservation: NSKeyValueObservation?
  private var transportObservation: NSKeyValueObservation?
  private var timeObserver: Any?
  private var notifications: [NSObjectProtocol] = []
  private var commandTargets: [(MPRemoteCommand, Any)] = []
  private var title = ""
  private var rate: Float = 1
  private var checkpointKey = ""
  private var lastCheckpoint: QueuePosition?
  private var checkpointSecond = -1
  private var seekGeneration = 0
  private var pendingSeek: Int?
  private var deferredSeek = 0
  private var wantsPlayback = false
  private var resumeAfterInterruption = false
  private var sessionActive = false
  private var terminalState: String?

  init() {
    player.actionAtItemEnd = .advance
    player.automaticallyWaitsToMinimizeStalling = false
    itemObservation = player.observe(\.currentItem, options: [.new]) { [weak self] _, _ in
      DispatchQueue.main.async { self?.refreshQueue() }
    }
    transportObservation = player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
      DispatchQueue.main.async { self?.updateNowPlaying() }
    }
    timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { [weak self] _ in
      self?.writeCheckpoint()
    }
    observeSystemEvents()
  }

  deinit {
    if let timeObserver { player.removeTimeObserver(timeObserver) }
    for notification in notifications { NotificationCenter.default.removeObserver(notification) }
    for (command, target) in commandTargets { command.removeTarget(target) }
  }

  func prepare(clips: [OutlineClip], rate: Double, title: String, resume: Bool) throws {
    guard !clips.isEmpty else {
      throw OutlineNativeError("播放队列或倍速无效。")
    }
    let prepared = try validateClips(clips)
    let key = try makeCheckpointKey(clips: prepared, rate: rate)
    try replaceQueue(
      prepared, key: key,
      options: SessionOptions(key: "", rate: rate, title: title, resume: resume, isFinal: true, repeats: false)
    )
  }

  func beginSession(clips: [OutlineClip], options: SessionOptions) throws {
    guard !options.key.isEmpty, !clips.isEmpty || !options.isFinal else {
      throw OutlineNativeError("播放会话或队列无效。")
    }
    try replaceQueue(validateClips(clips), key: sessionCheckpointKey(options.key), options: options)
  }

  func appendSession(key: String, clips: [OutlineClip], isFinal: Bool) throws {
    guard sessionKey == key else { return }
    guard !self.isFinal else {
      if clips.isEmpty && isFinal { return }
      throw OutlineNativeError("播放队列已准备完成。")
    }
    let prepared = try validateClips(clips)
    self.clips.append(contentsOf: prepared)
    self.isFinal = isFinal
    refreshQueue()
  }

  func checkpoint(for key: String) -> [String: Int]? {
    if sessionKey == key { writeCheckpoint(force: true) }
    guard let stored = defaults.dictionary(forKey: sessionCheckpointKey(key)),
          let index = stored["index"] as? Int,
          let position = stored["positionMs"] as? Int else { return nil }
    return ["index": index, "positionMs": position, "cycle": stored["cycle"] as? Int ?? 1]
  }

  func seekPlayback(index: Int, positionMs: Int) throws {
    guard clips.indices.contains(index), positionMs >= 0 else {
      throw OutlineNativeError("目标播放片段尚未准备，或播放位置无效。")
    }
    let cycle = currentPosition?.cycle ?? nextPosition.cycle
    terminalState = nil
    player.pause()
    clearPlayerQueue()
    nextPosition = QueuePosition(index: index, cycle: cycle)
    deferredSeek = positionMs
    refreshQueue()
  }

  func stepParagraph(direction: Int) throws {
    guard direction == -1 || direction == 1 else {
      throw OutlineNativeError("段落跳转方向无效。")
    }
    guard let index = stepTarget(direction: direction) else { return }
    try seekPlayback(index: index, positionMs: 0)
  }

  private func replaceQueue(_ prepared: [PreparedClip], key: String, options: SessionOptions) throws {
    let rate = Float(options.rate)
    guard rate > 0, rate.isFinite else {
      throw OutlineNativeError("播放队列或倍速无效。")
    }
    stop()
    clips = prepared
    self.rate = rate
    title = options.title
    checkpointKey = key
    sessionKey = options.key.isEmpty ? nil : options.key
    isFinal = options.isFinal
    repeats = options.repeats
    if !options.resume { defaults.removeObject(forKey: key) }
    let checkpoint = options.resume ? defaults.dictionary(forKey: key) : nil
    let savedIndex = checkpoint?["index"] as? Int ?? 0
    if savedIndex >= 0 && (!isFinal || clips.indices.contains(savedIndex)) {
      nextPosition = QueuePosition(index: savedIndex, cycle: max(1, checkpoint?["cycle"] as? Int ?? 1))
      deferredSeek = max(0, checkpoint?["positionMs"] as? Int ?? 0)
    }
    player.defaultRate = rate
    refreshQueue()
  }

  private func validateClips(_ input: [OutlineClip]) throws -> [PreparedClip] {
    try input.map { clip in
      guard clip.kind == "speech" || clip.kind == "pause" else {
        throw OutlineNativeError("无法识别播放片段类型。")
      }
      let url = try outlineFileURL(clip.uri)
      guard FileManager.default.isReadableFile(atPath: url.path) else {
        throw OutlineNativeError("还有播放片段未准备完成。")
      }
      return PreparedClip(clip: clip, url: url)
    }
  }

  func setPlaybackRate(key: String, value: Double) throws {
    guard sessionKey == key else { throw OutlineNativeError("播放会话已切换。") }
    guard (0.75...2).contains(value) else { throw OutlineNativeError("播放倍速无效。") }
    rate = Float(value)
    player.defaultRate = rate
    if wantsPlayback && player.rate != 0 && pendingSeek == nil { player.rate = rate }
    updateNowPlaying()
  }

  func play() throws {
    guard terminalState == nil, player.currentItem != nil || (sessionKey != nil && !isFinal) else {
      throw OutlineNativeError("请先准备可播放的音频。")
    }
    if player.currentItem != nil { try activateSession() }
    installRemoteCommands()
    wantsPlayback = true
    if player.currentItem != nil && pendingSeek == nil { player.play() }
    updateNowPlaying()
  }

  func pause() {
    resumeAfterInterruption = false
    suspend()
  }

  func stop() {
    pause()
    clips.removeAll()
    checkpointKey = ""
    lastCheckpoint = nil
    checkpointSecond = -1
    sessionKey = nil
    isFinal = true
    repeats = false
    terminalState = nil
    nextPosition = QueuePosition()
    deferredSeek = 0
    clearPlayerQueue()
    removeRemoteCommands()
    deactivateSession()
  }

  func skipPause() {
    guard let position = currentPosition, clips[position.index].clip.kind == "pause", terminalState == nil else { return }
    cancelSeek()
    player.advanceToNextItem()
    refreshQueue()
    startIfRequested()
  }

  func status() -> [String: Any] {
    refreshQueue()
    let position = currentPosition
    let state: String
    if let terminalState {
      state = terminalState
    } else if let position {
      if !wantsPlayback {
        state = "paused"
      } else if pendingSeek != nil || player.timeControlStatus != .playing {
        state = "buffering"
      } else {
        state = clips[position.index].clip.kind == "pause" ? "waiting" : "playing"
      }
    } else if sessionKey != nil {
      state = wantsPlayback ? "buffering" : "paused"
    } else {
      state = "idle"
    }
    let index = position?.index ?? (terminalState == "completed" ? max(0, clips.count - 1) : nextPosition.index)
    var result: [String: Any] = ["state": state, "index": index, "positionMs": positionMs, "durationMs": durationMs]
    if sessionKey != nil { result["cycle"] = position?.cycle ?? nextPosition.cycle }
    return result
  }

  private var currentPosition: QueuePosition? {
    guard let item = player.currentItem else { return nil }
    return itemPositions[ObjectIdentifier(item)]
  }

  private var positionMs: Int {
    if let pendingSeek { return pendingSeek }
    guard let item = player.currentItem else { return deferredSeek }
    return milliseconds(item.currentTime())
  }
  private var durationMs: Int { milliseconds(player.currentItem?.duration) }

  private func milliseconds(_ time: CMTime?) -> Int {
    guard let seconds = time?.seconds, seconds.isFinite, seconds >= 0, seconds < Double(Int.max) / 1000 else { return 0 }
    return Int(seconds * 1000)
  }

  private func seek(to position: Int) {
    seekGeneration += 1
    let generation = seekGeneration
    let duration = durationMs
    let clamped = duration > 0 ? min(position, duration - 1) : position
    pendingSeek = clamped
    let target = CMTime(value: Int64(clamped), timescale: 1000)
    player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] finished in
      DispatchQueue.main.async {
        guard let self, self.seekGeneration == generation else { return }
        self.pendingSeek = nil
        if !finished {
          self.fail()
          return
        }
        self.writeCheckpoint(force: true)
        self.startIfRequested()
        self.updateNowPlaying()
      }
    }
  }

  private func cancelSeek() {
    seekGeneration += 1
    pendingSeek = nil
    player.currentItem?.cancelPendingSeeks()
  }

  private func clearPlayerQueue() {
    cancelSeek()
    statusObservation = nil
    observedItem = nil
    itemPositions.removeAll()
    player.removeAllItems()
  }

  private func refreshQueue() {
    guard !checkpointKey.isEmpty, terminalState == nil else { return }
    let wasEmpty = player.currentItem == nil
    let queued = player.items()
    let queuedIDs = Set(queued.map(ObjectIdentifier.init))
    itemPositions = itemPositions.filter { queuedIDs.contains($0.key) }

    // Keep future audio (including the next cycle when ready) queued in AVFoundation.
    for _ in 0..<max(0, queueDepth - queued.count) {
      if nextPosition.index == clips.count && isFinal && repeats && !clips.isEmpty {
        nextPosition = QueuePosition(index: 0, cycle: nextPosition.cycle + 1)
      }
      guard clips.indices.contains(nextPosition.index) else { break }
      let item = AVPlayerItem(url: clips[nextPosition.index].url)
      item.audioTimePitchAlgorithm = .timeDomain
      itemPositions[ObjectIdentifier(item)] = nextPosition
      player.insert(item, after: nil)
      nextPosition.index += 1
    }

    let item = player.currentItem
    if item == nil && isFinal {
      complete()
      return
    }
    if wasEmpty && item != nil {
      let position = deferredSeek
      deferredSeek = 0
      if position > 0 { seek(to: position) }
      else { startIfRequested() }
    }
    if item !== observedItem {
      observeCurrentItem(item)
      updateNowPlaying()
    }
    writeCheckpoint()
  }

  private func observeCurrentItem(_ item: AVPlayerItem?) {
    observedItem = item
    statusObservation = item?.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
      DispatchQueue.main.async {
        guard let self, self.player.currentItem === item else { return }
        if item.status == .failed { self.fail() }
        else if item.status == .readyToPlay { self.updateNowPlaying() }
      }
    }
  }

  private func complete() {
    wantsPlayback = false
    terminalState = "completed"
    defaults.removeObject(forKey: checkpointKey)
    observeCurrentItem(nil)
    removeRemoteCommands()
    deactivateSession()
  }

  private func startIfRequested() {
    guard wantsPlayback, player.currentItem != nil, pendingSeek == nil else { return }
    do {
      try activateSession()
      player.play()
    } catch {
      fail()
    }
  }

  private func stepTarget(direction: Int) -> Int? {
    let cursor = currentPosition?.index ?? nextPosition.index
    if direction == 1 {
      guard clips.indices.contains(cursor), cursor + 1 < clips.count else { return nil }
      return ((cursor + 1)..<clips.count).first { clips[$0].clip.kind == "speech" && !sameParagraph($0, cursor) }
    }
    guard let last = (0..<min(cursor, clips.count)).last(where: {
      clips[$0].clip.kind == "speech" && !sameParagraph($0, cursor)
    }) else { return nil }
    var first = last
    while first > 0 && sameParagraph(first - 1, last) { first -= 1 }
    return (first...last).first { clips[$0].clip.kind == "speech" }
  }

  private func sameParagraph(_ first: Int, _ second: Int) -> Bool {
    guard clips.indices.contains(first), clips.indices.contains(second) else { return false }
    return clips[first].clip.paragraphId == clips[second].clip.paragraphId && clips[first].clip.round == clips[second].clip.round
  }

  private func suspend() {
    wantsPlayback = false
    player.pause()
    writeCheckpoint(force: true)
    updateNowPlaying()
  }

  private func fail() {
    suspend()
    terminalState = "error"
    removeRemoteCommands()
    deactivateSession()
  }

  private func activateSession() throws {
    guard !sessionActive else { return }
    try session.setCategory(.playback, mode: .spokenAudio)
    try session.setActive(true)
    sessionActive = true
  }

  private func deactivateSession() {
    guard sessionActive else { return }
    try? session.setActive(false, options: .notifyOthersOnDeactivation)
    sessionActive = false
  }

  private func makeCheckpointKey(clips: [PreparedClip], rate: Double) throws -> String {
    let home = URL(fileURLWithPath: NSHomeDirectory()).resolvingSymlinksInPath().path
    let identity = clips.map { item in
      let clip = item.clip
      let file = item.url.resolvingSymlinksInPath().path
      let path = file.hasPrefix(home + "/") ? String(file.dropFirst(home.count + 1)) : file
      return [clip.paragraphId, clip.kind, String(clip.round), path]
    }
    let data = try JSONEncoder().encode(identity + [[String(rate)]])
    return "outline-native.playback.\(digest(data))"
  }

  private func sessionCheckpointKey(_ key: String) -> String {
    "outline-native.session.\(digest(Data(key.utf8)))"
  }

  private func digest(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  private func writeCheckpoint(force: Bool = false) {
    guard !checkpointKey.isEmpty, terminalState == nil else { return }
    guard let cursor = currentPosition ?? (sessionKey == nil ? nil : nextPosition) else { return }
    let position = positionMs
    let second = position / 1000
    guard force || lastCheckpoint != cursor || checkpointSecond != second else { return }
    // A checkpoint at the exact end of a clip should resume just before its transition.
    let storedPosition = durationMs > 0 ? min(position, durationMs - 1) : position
    defaults.set(["index": cursor.index, "positionMs": storedPosition, "cycle": cursor.cycle], forKey: checkpointKey)
    lastCheckpoint = cursor
    checkpointSecond = second
  }

  private func observeSystemEvents() {
    let center = NotificationCenter.default
    notifications.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) {
      [weak self] notification in self?.handleInterruption(notification)
    })
    notifications.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) {
      [weak self] notification in
      if notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
        self?.pause()
      }
    })
    notifications.append(center.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: nil, queue: .main) {
      [weak self] notification in
      guard let self, let item = notification.object as? AVPlayerItem, self.player.currentItem === item else { return }
      self.fail()
    })
    notifications.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) {
      [weak self] _ in self?.writeCheckpoint(force: true)
    })
  }

  private func handleInterruption(_ notification: Notification) {
    guard let value = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
          let type = AVAudioSession.InterruptionType(rawValue: value) else { return }
    switch type {
    case .began:
      sessionActive = false
      resumeAfterInterruption = wantsPlayback
      suspend()
    case .ended:
      let options = AVAudioSession.InterruptionOptions(rawValue: notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
      let shouldResume = resumeAfterInterruption && options.contains(.shouldResume)
      resumeAfterInterruption = false
      if shouldResume {
        do { try play() } catch { fail() }
      }
    @unknown default:
      break
    }
  }

  private func installRemoteCommands() {
    guard commandTargets.isEmpty else { return }
    let center = MPRemoteCommandCenter.shared()
    addCommand(center.playCommand) { try $0.play() }
    addCommand(center.pauseCommand) { $0.pause() }
    addCommand(center.togglePlayPauseCommand) { playback in
      if playback.wantsPlayback { playback.pause() } else { try playback.play() }
    }
    addCommand(center.stopCommand) { $0.stop() }
    addCommand(center.nextTrackCommand) { playback in
      if let position = playback.currentPosition, playback.clips[position.index].clip.kind == "pause" {
        playback.skipPause()
      } else if playback.sessionKey != nil {
        try playback.stepParagraph(direction: 1)
      }
    }
    if sessionKey != nil {
      addCommand(center.previousTrackCommand) { try $0.stepParagraph(direction: -1) }
    }
  }

  private func addCommand(_ command: MPRemoteCommand, perform: @escaping (OutlinePlayback) throws -> Void) {
    command.isEnabled = true
    let target = command.addTarget { [weak self] _ in
      let execute = {
        guard let self, !self.checkpointKey.isEmpty, self.terminalState == nil else {
          return MPRemoteCommandHandlerStatus.noSuchContent
        }
        do {
          try perform(self)
          return MPRemoteCommandHandlerStatus.success
        } catch {
          return MPRemoteCommandHandlerStatus.commandFailed
        }
      }
      return Thread.isMainThread ? execute() : DispatchQueue.main.sync(execute: execute)
    }
    commandTargets.append((command, target))
  }

  private func removeRemoteCommands() {
    guard !commandTargets.isEmpty else { return }
    for (command, target) in commandTargets {
      command.removeTarget(target)
      command.isEnabled = false
    }
    commandTargets.removeAll()
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
  }

  private func updateNowPlaying() {
    guard !commandTargets.isEmpty else { return }
    let commands = MPRemoteCommandCenter.shared()
    let onPause = currentPosition.map { clips[$0.index].clip.kind == "pause" } ?? false
    commands.nextTrackCommand.isEnabled = onPause || (sessionKey != nil && stepTarget(direction: 1) != nil)
    if sessionKey != nil { commands.previousTrackCommand.isEnabled = stepTarget(direction: -1) != nil }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = [
      MPMediaItemPropertyTitle: title,
      MPMediaItemPropertyPlaybackDuration: Double(durationMs) / 1000,
      MPNowPlayingInfoPropertyElapsedPlaybackTime: Double(positionMs) / 1000,
      MPNowPlayingInfoPropertyDefaultPlaybackRate: rate,
      MPNowPlayingInfoPropertyPlaybackRate: wantsPlayback && pendingSeek == nil ? player.rate : 0,
    ]
  }
}
