package expo.modules.outlinenative

import android.content.SharedPreferences
import android.net.Uri
import android.os.Bundle
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer

internal const val PREPARE_OUTLINE_PLAYBACK = "outline.preparePlayback"
internal const val APPEND_OUTLINE_PLAYBACK = "outline.appendPlayback"
internal const val STOP_OUTLINE_PLAYBACK = "outline.stopPlayback"
internal const val OUTLINE_PLAYBACK_STATUS = "outline.playbackStatus"
internal const val OUTLINE_PLAYBACK_CHECKPOINT = "outline.playbackCheckpoint"
internal const val SEEK_OUTLINE_PLAYBACK = "outline.seekPlayback"
internal const val STEP_OUTLINE_PLAYBACK = "outline.stepParagraph"
internal const val RATE_OUTLINE_PLAYBACK = "outline.setPlaybackRate"
internal const val SKIP_OUTLINE_PAUSE = "outline.skipPause"

internal const val OUTLINE_QUEUE_ID = "queueId"
internal const val OUTLINE_QUEUE_URIS = "uris"
internal const val OUTLINE_QUEUE_KINDS = "kinds"
internal const val OUTLINE_QUEUE_PARAGRAPHS = "paragraphs"
internal const val OUTLINE_QUEUE_ROUNDS = "rounds"
internal const val OUTLINE_QUEUE_TITLE = "title"
internal const val OUTLINE_QUEUE_RATE = "rate"
internal const val OUTLINE_QUEUE_RESUME = "resume"
internal const val OUTLINE_QUEUE_FINAL = "final"
internal const val OUTLINE_QUEUE_REPEAT = "repeat"
internal const val OUTLINE_QUEUE_SESSION = "session"
internal const val OUTLINE_INDEX = "index"
internal const val OUTLINE_POSITION = "positionMs"
internal const val OUTLINE_DURATION = "durationMs"
internal const val OUTLINE_CYCLE = "cycle"
internal const val OUTLINE_STATE = "state"
internal const val OUTLINE_DIRECTION = "direction"
private const val CLIP_KIND = "kind"
private const val CLIP_PARAGRAPH = "paragraph"
private const val CLIP_ROUND = "round"

@OptIn(UnstableApi::class)
internal class OutlinePlaybackQueue(
  private val player: ExoPlayer,
  private val checkpoints: SharedPreferences
) {
  private var active: Session? = null

  val waitingForAppend: Boolean
    get() = active?.isFinal == false &&
      player.mediaItemCount > 0 &&
      player.playbackState == Player.STATE_ENDED

  private data class Session(
    val key: String,
    val storageKey: String,
    val title: String,
    var isFinal: Boolean,
    val repeat: Boolean,
    var cycle: Int
  )

  private data class Checkpoint(val index: Int, val position: Long, val cycle: Int) {
    fun toBundle() = Bundle().apply {
      putInt(OUTLINE_INDEX, index)
      putLong(OUTLINE_POSITION, position)
      putInt(OUTLINE_CYCLE, cycle)
    }
  }

  fun prepare(args: Bundle) {
    val key = requireNotNull(args.getString(OUTLINE_QUEUE_ID))
    val title = requireNotNull(args.getString(OUTLINE_QUEUE_TITLE))
    val rate = args.getFloat(OUTLINE_QUEUE_RATE)
    val isSession = args.getBoolean(OUTLINE_QUEUE_SESSION)
    val isFinal = args.getBoolean(OUTLINE_QUEUE_FINAL, true)
    val repeat = args.getBoolean(OUTLINE_QUEUE_REPEAT)
    val resume = args.getBoolean(OUTLINE_QUEUE_RESUME)
    require(key.isNotBlank() && rate.isFinite() && rate > 0)

    val storageKey = if (isSession) sessionStorageKey(key) else key
    val items = mediaItems(args, key, title, 0)
    require(items.isNotEmpty() || !isFinal)

    saveCheckpoint()
    val saved = if (resume) readCheckpoint(storageKey) else null
    require(saved == null || saved.index in items.indices) { "尚未准备到保存的播放位置" }
    player.pause()
    active = null
    val index = saved?.index ?: 0
    val position = saved?.position ?: 0L
    player.setMediaItems(items, index, position)
    active = Session(key, storageKey, title, isFinal, repeat, saved?.cycle ?: 1)
    updateRepeatMode()
    player.setPlaybackSpeed(rate)
    player.prepare()
    saveCheckpoint()
  }

  fun append(args: Bundle) {
    val current = checkNotNull(active) { "当前没有播放会话" }
    require(current.key == args.getString(OUTLINE_QUEUE_ID)) { "播放会话已切换" }
    check(!current.isFinal) { "当前队列已结束准备" }
    val isFinal = args.getBoolean(OUTLINE_QUEUE_FINAL)
    val firstAdded = player.mediaItemCount
    val items = mediaItems(args, current.key, current.title, firstAdded)
    require(!isFinal || firstAdded + items.size > 0)
    val reachedEnd = waitingForAppend
    current.isFinal = isFinal
    if (items.isNotEmpty()) player.addMediaItems(items)
    updateRepeatMode()

    if (reachedEnd && items.isNotEmpty()) {
      player.seekTo(firstAdded, 0)
    } else if (reachedEnd && isFinal && current.repeat) {
      current.cycle += 1
      player.seekTo(0, 0)
    }
    if (player.mediaItemCount > 0 && player.playbackState == Player.STATE_IDLE && player.playerError == null) {
      player.prepare()
    }
    saveCheckpoint()
  }

  fun updateRate(args: Bundle) {
    require(active?.key == args.getString(OUTLINE_QUEUE_ID)) { "播放会话已切换。" }
    val value = args.getFloat(OUTLINE_QUEUE_RATE)
    require(value in 0.75f..2f) { "播放倍速无效。" }
    player.setPlaybackSpeed(value)
  }

  fun play() {
    val current = active ?: return
    if (player.mediaItemCount > 0) {
      if (current.isFinal && player.playbackState == Player.STATE_ENDED) {
        current.cycle = 1
        player.seekTo(0, 0)
      }
      if (player.playbackState == Player.STATE_IDLE) player.prepare()
    }
    player.play()
  }

  fun stop() {
    saveCheckpoint()
    active = null
    player.pause()
    player.stop()
    player.clearMediaItems()
    updateRepeatMode()
  }

  fun seek(index: Int, positionMs: Long) {
    require(index in 0 until player.mediaItemCount && positionMs >= 0)
    player.seekTo(index, positionMs)
  }

  fun stepParagraph(direction: Int) {
    require(direction == -1 || direction == 1)
    val index = player.currentMediaItemIndex
    val current = player.currentMediaItem?.mediaMetadata?.extras ?: return
    val count = player.mediaItemCount
    var target = index + direction
    while (target in 0 until count) {
      val candidate = player.getMediaItemAt(target).mediaMetadata.extras
      if (candidate?.getString(CLIP_KIND) == "speech" && !sameParagraph(current, candidate)) {
        while (target > 0) {
          val previous = player.getMediaItemAt(target - 1).mediaMetadata.extras
          if (previous?.getString(CLIP_KIND) != "speech" || !sameParagraph(candidate, previous)) break
          target--
        }
        seek(target, 0)
        return
      }
      target += direction
    }
  }

  fun skipPause() {
    if (player.currentMediaItem?.mediaMetadata?.extras?.getString(CLIP_KIND) != "pause") return
    val next = player.nextMediaItemIndex
    if (next != C.INDEX_UNSET) {
      if (next == 0) active?.let { it.cycle += 1 }
      seek(next, 0)
    } else if (active?.isFinal == false && player.duration != C.TIME_UNSET) {
      seek(player.currentMediaItemIndex, player.duration)
    }
  }

  fun onPositionDiscontinuity(oldIndex: Int, newIndex: Int, reason: Int) {
    val current = active ?: return
    if (reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION &&
      current.isFinal && current.repeat && oldIndex == player.mediaItemCount - 1 && newIndex == 0
    ) {
      current.cycle += 1
    }
  }

  fun checkpoint(key: String): Bundle {
    val storageKey = sessionStorageKey(key)
    if (active?.storageKey == storageKey) saveCheckpoint()
    return readCheckpoint(storageKey)?.toBundle() ?: Bundle.EMPTY
  }

  fun status(): Bundle {
    val current = active
    val kind = player.currentMediaItem?.mediaMetadata?.extras?.getString(CLIP_KIND)
    val state = when {
      player.playerError != null -> "error"
      current == null -> "idle"
      player.mediaItemCount == 0 -> if (player.playWhenReady) "buffering" else "preparing"
      waitingForAppend -> if (player.playWhenReady) "buffering" else "paused"
      player.playbackState == Player.STATE_ENDED -> "completed"
      player.playbackState == Player.STATE_BUFFERING -> if (player.playWhenReady) "buffering" else "preparing"
      !player.isPlaying -> "paused"
      kind == "pause" -> "waiting"
      else -> "playing"
    }
    return Bundle().apply {
      putString(OUTLINE_STATE, state)
      putInt(OUTLINE_INDEX, if (player.mediaItemCount == 0) -1 else player.currentMediaItemIndex)
      putLong(OUTLINE_POSITION, player.currentPosition.coerceAtLeast(0L))
      putLong(OUTLINE_DURATION, if (player.duration == C.TIME_UNSET) 0L else player.duration)
      if (current != null) putInt(OUTLINE_CYCLE, current.cycle)
    }
  }

  fun saveCheckpoint() {
    val current = active ?: return
    if (player.mediaItemCount == 0) return
    val finished = current.isFinal && !current.repeat && player.playbackState == Player.STATE_ENDED
    val value = if (finished) {
      Checkpoint(0, 0L, 1)
    } else {
      Checkpoint(player.currentMediaItemIndex, player.currentPosition.coerceAtLeast(0L), current.cycle)
    }
    if (value == readCheckpoint(current.storageKey)) return
    checkpoints.edit()
      .putInt("${current.storageKey}.index", value.index)
      .putLong("${current.storageKey}.position", value.position)
      .putInt("${current.storageKey}.cycle", value.cycle)
      .apply()
  }

  private fun readCheckpoint(key: String): Checkpoint? {
    val index = checkpoints.getInt("$key.index", -1)
    if (index < 0) return null
    return Checkpoint(
      index,
      checkpoints.getLong("$key.position", 0L).coerceAtLeast(0L),
      checkpoints.getInt("$key.cycle", 1).coerceAtLeast(1)
    )
  }

  private fun mediaItems(args: Bundle, key: String, title: String, start: Int): List<MediaItem> {
    val uris = requireNotNull(args.getStringArrayList(OUTLINE_QUEUE_URIS))
    val kinds = requireNotNull(args.getStringArrayList(OUTLINE_QUEUE_KINDS))
    val paragraphs = requireNotNull(args.getStringArrayList(OUTLINE_QUEUE_PARAGRAPHS))
    val rounds = requireNotNull(args.getIntArray(OUTLINE_QUEUE_ROUNDS))
    require(uris.size == kinds.size && uris.size == paragraphs.size && uris.size == rounds.size)
    return uris.mapIndexed { index, value ->
      val uri = Uri.parse(value)
      require(uri.scheme == "file" || uri.scheme == "content") { "只支持本地音频" }
      val kind = kinds[index]
      require(kind == "speech" || kind == "pause")
      require(paragraphs[index].isNotBlank() && rounds[index] >= 1)
      val details = Bundle().apply {
        putString(CLIP_KIND, kind)
        putString(CLIP_PARAGRAPH, paragraphs[index])
        putInt(CLIP_ROUND, rounds[index])
      }
      MediaItem.Builder()
        .setMediaId("$key:${start + index}")
        .setUri(uri)
        .setMediaMetadata(MediaMetadata.Builder().setTitle(title).setExtras(details).build())
        .build()
    }
  }

  private fun sameParagraph(a: Bundle, b: Bundle): Boolean =
    a.getString(CLIP_PARAGRAPH) == b.getString(CLIP_PARAGRAPH) &&
      a.getInt(CLIP_ROUND) == b.getInt(CLIP_ROUND)

  private fun updateRepeatMode() {
    val current = active
    player.repeatMode = if (current?.isFinal == true && current.repeat) Player.REPEAT_MODE_ALL else Player.REPEAT_MODE_OFF
  }

  private fun sessionStorageKey(key: String) = "session:$key"
}
