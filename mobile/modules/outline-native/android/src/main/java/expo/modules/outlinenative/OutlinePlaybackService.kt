package expo.modules.outlinenative

import android.app.PendingIntent
import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

internal const val OUTLINE_PLAYBACK_ERROR = "message"

@OptIn(UnstableApi::class)
class OutlinePlaybackService : MediaSessionService() {
  private lateinit var player: ExoPlayer
  private lateinit var session: MediaSession
  private lateinit var queue: OutlinePlaybackQueue
  private lateinit var transport: Transport
  private val main = Handler(Looper.getMainLooper())

  private val writeCheckpoint = object : Runnable {
    override fun run() {
      queue.saveCheckpoint()
      if (player.isPlaying) main.postDelayed(this, 1000)
    }
  }

  private val listener = object : Player.Listener {
    override fun onPositionDiscontinuity(
      oldPosition: Player.PositionInfo,
      newPosition: Player.PositionInfo,
      reason: Int
    ) {
      queue.onPositionDiscontinuity(oldPosition.mediaItemIndex, newPosition.mediaItemIndex, reason)
    }

    override fun onEvents(player: Player, events: Player.Events) {
      if (events.containsAny(
          Player.EVENT_MEDIA_ITEM_TRANSITION,
          Player.EVENT_POSITION_DISCONTINUITY,
          Player.EVENT_PLAY_WHEN_READY_CHANGED,
          Player.EVENT_PLAYBACK_STATE_CHANGED,
          Player.EVENT_IS_PLAYING_CHANGED
        )
      ) {
        queue.saveCheckpoint()
      }
      if (events.contains(Player.EVENT_IS_PLAYING_CHANGED)) {
        main.removeCallbacks(writeCheckpoint)
        if (player.isPlaying) main.postDelayed(writeCheckpoint, 1000)
      }
    }
  }

  override fun onCreate() {
    super.onCreate()
    val audio = AudioAttributes.Builder()
      .setUsage(C.USAGE_MEDIA)
      .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
      .build()
    player = ExoPlayer.Builder(this)
      .setAudioAttributes(audio, true)
      .setHandleAudioBecomingNoisy(true)
      .setWakeMode(C.WAKE_MODE_LOCAL)
      .build()
    queue = OutlinePlaybackQueue(player, getSharedPreferences("outline_playback", Context.MODE_PRIVATE))
    player.addListener(listener)
    transport = Transport(player)

    val builder = MediaSession.Builder(this, transport).setCallback(PlaybackCallback())
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      builder.setSessionActivity(PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE))
    }
    session = builder.build()
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession = session

  override fun onDestroy() {
    main.removeCallbacks(writeCheckpoint)
    queue.saveCheckpoint()
    player.removeListener(listener)
    session.release()
    transport.release()
    super.onDestroy()
  }

  private inner class Transport(player: Player) : ForwardingSimpleBasePlayer(player) {
    override fun getState(): State {
      val state = super.getState()
      // An unfinished queue can have no prepared successor even though the session is still active.
      return if (queue.waitingForAppend) state.buildUpon().setPlaybackState(Player.STATE_BUFFERING).build() else state
    }

    override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
      if (playWhenReady) queue.play() else player.pause()
      return Futures.immediateVoidFuture()
    }

    override fun handleSeek(index: Int, positionMs: Long, command: Int): ListenableFuture<*> =
      when (command) {
        Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> {
          queue.stepParagraph(1)
          Futures.immediateVoidFuture()
        }
        Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> {
          queue.stepParagraph(-1)
          Futures.immediateVoidFuture()
        }
        else -> super.handleSeek(index, positionMs, command)
      }

    override fun handleStop(): ListenableFuture<*> {
      queue.stop()
      return Futures.immediateVoidFuture()
    }

    fun refreshQueue() {
      invalidateState()
    }
  }

  private inner class PlaybackCallback : MediaSession.Callback {
    override fun onConnectAsync(
      session: MediaSession,
      controller: MediaSession.ControllerInfo
    ): ListenableFuture<MediaSession.ConnectionResult> {
      val ownApp = controller.uid == applicationInfo.uid
      if (!ownApp && !controller.isTrusted && !session.isMediaNotificationController(controller)) {
        return Futures.immediateFuture(MediaSession.ConnectionResult.reject())
      }

      val sessionCommands = MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS.buildUpon()
      if (ownApp) {
        listOf(
          PREPARE_OUTLINE_PLAYBACK,
          APPEND_OUTLINE_PLAYBACK,
          STOP_OUTLINE_PLAYBACK,
          OUTLINE_PLAYBACK_STATUS,
          OUTLINE_PLAYBACK_CHECKPOINT,
          SEEK_OUTLINE_PLAYBACK,
          STEP_OUTLINE_PLAYBACK,
          RATE_OUTLINE_PLAYBACK,
          SKIP_OUTLINE_PAUSE
        ).forEach { sessionCommands.add(SessionCommand(it, Bundle.EMPTY)) }
      }
      val connection = MediaSession.ConnectionResult.AcceptedResultBuilder(session, controller)
        .setAvailableSessionCommands(sessionCommands.build())
        .setAvailablePlayerCommands(
          MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS.buildUpon()
            .remove(Player.COMMAND_SET_MEDIA_ITEM)
            .remove(Player.COMMAND_CHANGE_MEDIA_ITEMS)
            .remove(Player.COMMAND_SET_REPEAT_MODE)
            .remove(Player.COMMAND_SET_SHUFFLE_MODE)
            .build()
        )
        .build()
      return Futures.immediateFuture(connection)
    }

    override fun onCustomCommand(
      session: MediaSession,
      controller: MediaSession.ControllerInfo,
      customCommand: SessionCommand,
      args: Bundle
    ): ListenableFuture<SessionResult> {
      if (controller.uid != applicationInfo.uid) {
        return Futures.immediateFuture(SessionResult(SessionResult.RESULT_ERROR_PERMISSION_DENIED))
      }
      val result = try {
        val extras = when (customCommand.customAction) {
          OUTLINE_PLAYBACK_STATUS -> queue.status()
          OUTLINE_PLAYBACK_CHECKPOINT -> queue.checkpoint(requireNotNull(args.getString(OUTLINE_QUEUE_ID)))
          else -> {
            when (customCommand.customAction) {
              PREPARE_OUTLINE_PLAYBACK -> queue.prepare(args)
              APPEND_OUTLINE_PLAYBACK -> queue.append(args)
              STOP_OUTLINE_PLAYBACK -> queue.stop()
              SEEK_OUTLINE_PLAYBACK -> queue.seek(args.getInt(OUTLINE_INDEX), args.getLong(OUTLINE_POSITION))
              STEP_OUTLINE_PLAYBACK -> queue.stepParagraph(args.getInt(OUTLINE_DIRECTION))
              RATE_OUTLINE_PLAYBACK -> queue.updateRate(args)
              SKIP_OUTLINE_PAUSE -> queue.skipPause()
              else -> return Futures.immediateFuture(SessionResult(SessionResult.RESULT_ERROR_NOT_SUPPORTED))
            }
            transport.refreshQueue()
            Bundle.EMPTY
          }
        }
        SessionResult(SessionResult.RESULT_SUCCESS, extras)
      } catch (error: IllegalArgumentException) {
        commandError(SessionResult.RESULT_ERROR_BAD_VALUE, error.message)
      } catch (error: IllegalStateException) {
        commandError(SessionResult.RESULT_ERROR_INVALID_STATE, error.message)
      }
      return Futures.immediateFuture(result)
    }

    private fun commandError(code: Int, message: String?): SessionResult {
      val extras = Bundle().apply { putString(OUTLINE_PLAYBACK_ERROR, message) }
      return SessionResult(code, extras)
    }
  }
}
