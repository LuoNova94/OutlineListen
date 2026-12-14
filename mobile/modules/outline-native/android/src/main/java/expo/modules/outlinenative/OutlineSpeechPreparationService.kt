package expo.modules.outlinenative

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull

// The existing Expo queue owns the local OCR and synthesis calls. This service
// gives that process foreground execution while the screen is off, without
// acquiring audio focus or changing the Media3 playback session.
class OutlineSpeechPreparationService : Service() {
  private class Job(
    val owner: Any, val id: String, val title: String, val total: Int, val onStop: (String) -> Unit
  ) {
    val ready = CompletableDeferred<Boolean>()
    val cancelUri = Uri.fromParts("outline-speech", id, System.identityHashCode(owner).toString())
    var completed = 0
    var current = 0
  }

  // All commands and lifecycle callbacks run on the main thread. The owner
  // protects a new Expo runtime from a previous runtime's delayed teardown.
  companion object {
    private const val CHANNEL = "outline_speech_preparation"
    private const val NOTIFICATION = 0x5350
    private const val CANCEL = "expo.modules.outlinenative.CANCEL_PREPARATION"
    private const val WAKE_TIMEOUT_MS = 30 * 60 * 1000L
    private var job: Job? = null
    private var running: OutlineSpeechPreparationService? = null

    internal suspend fun begin(
      context: Context, owner: Any, id: String, title: String, total: Int, onStop: (String) -> Unit
    ): Boolean {
      if (id.isBlank() || total < 1) return false
      val previous = job
      if (previous?.owner === owner && previous.id == id) return previous.ready.await()
      val next = Job(owner, id, title, total, onStop)
      job = next
      previous?.ready?.complete(false)
      running?.let {
        it.refresh()
        next.ready.complete(true)
        return true
      }

      // A pending service start will pick up the latest job in onStartCommand.
      if (previous == null) {
        val started = try {
          context.startForegroundService(Intent(context, OutlineSpeechPreparationService::class.java))
        } catch (_: IllegalStateException) {
          null // Background starts can be restricted. Foreground preparation can still proceed.
        } catch (_: SecurityException) {
          null
        }
        if (started == null) {
          end(owner, id)
          return false
        }
      }
      var acquired = false
      return try {
        acquired = withTimeoutOrNull(6000L) { next.ready.await() } ?: false
        acquired
      } finally {
        if (job === next && !acquired) end(owner, id)
      }
    }

    internal fun update(owner: Any, id: String, completed: Int, current: Int) {
      val task = job ?: return
      if (task.owner !== owner || task.id != id || completed < task.completed) return
      if (task.current == current && task.completed == completed) return
      task.current = current
      task.completed = completed.coerceAtMost(task.total)
      running?.refresh()
    }

    internal fun end(owner: Any, id: String? = null) {
      val task = job ?: return
      if (task.owner !== owner || (id != null && task.id != id)) return
      job = null
      task.ready.complete(false)
      running?.finish()
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val notifications by lazy { checkNotNull(getSystemService(NotificationManager::class.java)) }
  private val wakeLock by lazy {
    checkNotNull(getSystemService(PowerManager::class.java))
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OutlineListen:SpeechPreparation")
      .apply { setReferenceCounted(false) }
  }
  private var publishPending = false
  private val publish = Runnable {
    publishPending = false
    val task = job ?: return@Runnable
    if (Build.VERSION.SDK_INT >= 33 &&
      checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) return@Runnable
    notifications.notify(NOTIFICATION, notification(task))
  }

  private fun refresh() {
    // Renew on page progress. A stalled engine cannot hold the CPU indefinitely.
    wakeLock.acquire(WAKE_TIMEOUT_MS)
    if (!publishPending) publishPending = main.postDelayed(publish, 500L)
  }

  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val task = job
    if (intent?.action == CANCEL) {
      if (task == null) stopSelf(startId)
      else if (task.cancelUri == intent.data) finish("cancelled")
      return START_NOT_STICKY
    }
    try {
      notifications.createNotificationChannel(
        NotificationChannel(CHANNEL, "语音解析", NotificationManager.IMPORTANCE_LOW).apply {
          setSound(null, null)
          enableVibration(false)
          setShowBadge(false)
        }
      )
      // Even an immediate cancellation can race a pending foreground start.
      startForeground(NOTIFICATION, notification(task))
      if (task == null) {
        finish()
      } else {
        wakeLock.acquire(WAKE_TIMEOUT_MS)
        running = this
        task.ready.complete(true)
      }
    } catch (_: RuntimeException) {
      finish()
    }
    return START_NOT_STICKY
  }

  private fun notification(task: Job?): Notification {
    val builder = Notification.Builder(this, CHANNEL)
      .setSmallIcon(R.drawable.outline_speech_preparation)
      .setContentTitle(task?.title?.takeIf { it.isNotBlank() } ?: "语音解析")
      .setShowWhen(false)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_PROGRESS)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE))
    }
    if (task != null) {
      val pages = "已完成 ${task.completed} / ${task.total} 页"
      val detail = if (task.current > 0 && task.completed < task.total) "正在解析第 ${task.current} 页" else "语音解析"
      val cancel = Intent(this, javaClass).setAction(CANCEL).setData(task.cancelUri)
      val action = PendingIntent.getService(this, 0, cancel, PendingIntent.FLAG_IMMUTABLE)
      builder.setContentText("$detail · $pages")
        .setProgress(task.total, task.completed, false)
        .addAction(Notification.Action.Builder(null, "取消准备", action).build())
    }
    return builder.build()
  }

  private fun finish(reason: String? = null) {
    val task = job
    job = null
    running = null
    main.removeCallbacks(publish)
    publishPending = false
    if (wakeLock.isHeld) wakeLock.release()
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
    task?.ready?.complete(false)
    if (reason != null) task?.onStop?.invoke(reason)
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    if (running === this) finish("expired") else stopSelf(startId)
  }

  override fun onDestroy() {
    if (running === this) finish("expired")
    super.onDestroy()
  }
}
