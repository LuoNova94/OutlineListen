import BackgroundTasks
import UIKit

// All entry points, including the scheduler's launch handler, run on the main
// queue. Speech and OCR keep using their own queues. No audio session is needed.
final class OutlineSpeechPreparation {
  static let shared = OutlineSpeechPreparation()

  private final class Job {
    let id: String
    let title: String
    let total: Int
    let stopped: (String) -> Void
    var completed = 0
    var page = 0
    var assertion: UIBackgroundTaskIdentifier = .invalid
    var task: BGTask?
    var submitted = false

    init(id: String, title: String, total: Int, stopped: @escaping (String) -> Void) {
      self.id = id
      self.title = title
      self.total = total
      self.stopped = stopped
    }

    var subtitle: String {
      if completed == total { return "语音已就绪 · 共 \(total) 页" }
      if page == 0 { return "正在准备语音 · 共 \(total) 页" }
      return "正在解析第 \(page) 页 · 已完成 \(completed) / \(total) 页"
    }
  }

  private var job: Job?
  private let identifier = (Bundle.main.bundleIdentifier ?? "org.example.outlinelisten") + ".speech.current"
  private var registered = false

  func begin(id: String, title: String, totalPages: Int, stopped: @escaping (String) -> Void) -> Bool {
    if let previous = job { end(id: previous.id, success: false) }
    let current = Job(id: id, title: title, total: max(1, totalPages), stopped: stopped)
    job = current

    // Cover the handoff to BackgroundTasks and offer limited execution on
    // older systems. Once released, UIKit can suspend and resume this process.
    current.assertion = UIApplication.shared.beginBackgroundTask(withName: "准备朗读") { [weak self, weak current] in
      guard let current else { return }
      self?.releaseAssertion(current)
    }
    #if !targetEnvironment(macCatalyst)
    if #available(iOS 26.0, *), UIApplication.shared.applicationState != .background {
      current.submitted = submit(current)
    }
    #endif
    return current.submitted || current.assertion != .invalid
  }

  func update(id: String, completedPages: Int, currentPage: Int) {
    guard let current = job, current.id == id else { return }
    current.completed = min(current.total, max(current.completed, completedPages))
    current.page = currentPage
    #if !targetEnvironment(macCatalyst)
    if #available(iOS 26.0, *) { publish(current) }
    #endif
  }

  func end(id: String, success: Bool) {
    guard let current = job, current.id == id else { return }
    job = nil
    if let task = current.task {
      task.setTaskCompleted(success: success)
    } else if current.submitted {
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
    }
    releaseAssertion(current)
  }

  private func releaseAssertion(_ current: Job) {
    let token = current.assertion
    guard token != .invalid else { return }
    current.assertion = .invalid
    UIApplication.shared.endBackgroundTask(token)
  }

  #if !targetEnvironment(macCatalyst)
  @available(iOS 26.0, *)
  private func submit(_ current: Job) -> Bool {
    // Only one player can prepare at a time. Register a concrete identifier
    // once per process, even across voice changes and React Native reloads.
    if !registered {
      registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { [weak self] task in
        guard let self, let current = self.job, current.submitted, current.task == nil,
              let continued = task as? BGContinuedProcessingTask else {
          task.setTaskCompleted(success: false)
          return
        }
        current.task = continued
        continued.expirationHandler = { [weak self, weak current] in
          DispatchQueue.main.async {
            guard let self, let current, self.job === current else { return }
            let cancelled = (current.task as? BGContinuedProcessingTask)?.progress.isCancelled == true
            // An expired background grant does not prevent foreground preparation.
            let foreground = UIApplication.shared.applicationState == .active
            current.stopped(cancelled ? "cancelled" : (foreground ? "foreground" : "expired"))
            self.end(id: current.id, success: false)
          }
        }
        continued.progress.totalUnitCount = Int64(current.total)
        self.publish(current)
        self.releaseAssertion(current)
      }
    }
    guard registered else { return false }
    let request = BGContinuedProcessingTaskRequest(identifier: identifier, title: current.title, subtitle: current.subtitle)
    request.strategy = .fail
    do {
      try BGTaskScheduler.shared.submit(request)
      return true
    } catch {
      // The caller can still prepare in the foreground or with UIKit's time.
      return false
    }
  }

  @available(iOS 26.0, *)
  private func publish(_ current: Job) {
    guard let task = current.task as? BGContinuedProcessingTask else { return }
    task.progress.completedUnitCount = Int64(current.completed)
    task.updateTitle(current.title, subtitle: current.subtitle)
  }
  #endif
}
