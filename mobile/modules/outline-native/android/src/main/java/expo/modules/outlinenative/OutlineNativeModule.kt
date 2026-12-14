package expo.modules.outlinenative

import android.content.ComponentName
import android.content.Context
import android.icu.text.BreakIterator
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest
import java.util.Locale
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

@OptIn(UnstableApi::class)
class OutlineNativeModule : Module() {
  private val context: Context
    get() = checkNotNull(appContext.reactContext).applicationContext
  private val speech = lazy { OfflineSpeech(context) }
  private val neuralSpeech = lazy { NeuralSpeech(context.assets) }
  private val preparationOwner = Any()
  private var controllerFuture: ListenableFuture<MediaController>? = null

  override fun definition() = ModuleDefinition {
    Name("OutlineNative")
    Events("onSpeechPreparationStopped")

    Function("speechWordEnds") { text: String ->
      val iterator = BreakIterator.getWordInstance(Locale.SIMPLIFIED_CHINESE)
      iterator.setText(text)
      val ends = mutableListOf<Int>()
      var end = iterator.next()
      while (end != BreakIterator.DONE) {
        ends.add(end)
        end = iterator.next()
      }
      ends
    }

    AsyncFunction("beginSpeechPreparation") Coroutine { id: String, title: String, totalPages: Int ->
      withContext(Dispatchers.Main) {
        OutlineSpeechPreparationService.begin(context, preparationOwner, id, title, totalPages) { reason ->
          sendEvent("onSpeechPreparationStopped", mapOf("id" to id, "reason" to reason))
        }
      }
    }

    AsyncFunction("updateSpeechPreparation") Coroutine { id: String, completedPages: Int, currentPage: Int ->
      withContext(Dispatchers.Main) {
        OutlineSpeechPreparationService.update(preparationOwner, id, completedPages, currentPage)
      }
    }

    AsyncFunction("endSpeechPreparation") Coroutine { id: String, _: Boolean ->
      withContext(Dispatchers.Main) {
        OutlineSpeechPreparationService.end(preparationOwner, id)
      }
    }

    AsyncFunction("capabilities") Coroutine { ->
      speech.value.capabilities()
    }

    AsyncFunction("synthesize") Coroutine { text: String, voiceId: String?, outputUri: String ->
      val uri = Uri.parse(outputUri)
      require(uri.scheme == "file") { "语音文件必须保存到本地文件路径" }
      speech.value.synthesize(text, voiceId, File(checkNotNull(uri.path)))
    }

    AsyncFunction("neuralSpeechAvailable") Coroutine { ->
      neuralSpeech.value.available()
    }

    AsyncFunction("synthesizeNeural") Coroutine { text: String, speaker: Int, outputUri: String ->
      val uri = Uri.parse(outputUri)
      require(uri.scheme == "file") { "语音文件必须保存到本地文件路径" }
      neuralSpeech.value.synthesize(text, speaker, File(checkNotNull(uri.path)))
    }

    AsyncFunction("recognizeImage") Coroutine { uri: String ->
      recognizeImage(context, Uri.parse(uri))
    }

    AsyncFunction("pdfInfo") Coroutine { uri: String ->
      pdfInfo(context, Uri.parse(uri))
    }

    AsyncFunction("inspectPdfPage") Coroutine { uri: String, pageIndex: Int, renderUri: String ->
      val output = Uri.parse(renderUri)
      require(output.scheme == "file") { "PDF 预览必须保存到本地文件路径" }
      inspectPdfPage(context, Uri.parse(uri), pageIndex, File(checkNotNull(output.path)))
    }

    AsyncFunction("preparePlayback") Coroutine { clips: List<OutlineClip>, rate: Double, title: String, resume: Boolean ->
      require(clips.isNotEmpty()) { "当前范围没有已准备的音频" }
      val args = clipArguments(clips).apply {
        putString(OUTLINE_QUEUE_ID, queueId(clips))
        putString(OUTLINE_QUEUE_TITLE, title)
        putFloat(OUTLINE_QUEUE_RATE, rate.toFloat())
        putBoolean(OUTLINE_QUEUE_RESUME, resume)
        putBoolean(OUTLINE_QUEUE_FINAL, true)
      }
      playbackCommand(PREPARE_OUTLINE_PLAYBACK, args)
      Unit
    }

    AsyncFunction("beginPlaybackSession") Coroutine { clips: List<OutlineClip>, options: OutlinePlaybackOptions ->
      val args = clipArguments(clips).apply {
        putString(OUTLINE_QUEUE_ID, options.key)
        putString(OUTLINE_QUEUE_TITLE, options.title)
        putFloat(OUTLINE_QUEUE_RATE, options.rate.toFloat())
        putBoolean(OUTLINE_QUEUE_RESUME, options.resume)
        putBoolean(OUTLINE_QUEUE_FINAL, options.isFinal)
        putBoolean(OUTLINE_QUEUE_REPEAT, options.repeat)
        putBoolean(OUTLINE_QUEUE_SESSION, true)
      }
      playbackCommand(PREPARE_OUTLINE_PLAYBACK, args)
      Unit
    }

    AsyncFunction("appendPlaybackSession") Coroutine { key: String, clips: List<OutlineClip>, isFinal: Boolean ->
      val args = clipArguments(clips).apply {
        putString(OUTLINE_QUEUE_ID, key)
        putBoolean(OUTLINE_QUEUE_FINAL, isFinal)
      }
      playbackCommand(APPEND_OUTLINE_PLAYBACK, args)
      Unit
    }

    AsyncFunction("playbackCheckpoint") Coroutine { key: String ->
      val args = Bundle().apply { putString(OUTLINE_QUEUE_ID, key) }
      val checkpoint = playbackCommand(OUTLINE_PLAYBACK_CHECKPOINT, args)
      if (checkpoint.containsKey(OUTLINE_INDEX)) {
        mapOf(
          OUTLINE_INDEX to checkpoint.getInt(OUTLINE_INDEX),
          OUTLINE_POSITION to checkpoint.getLong(OUTLINE_POSITION),
          OUTLINE_CYCLE to checkpoint.getInt(OUTLINE_CYCLE)
        )
      } else {
        null
      }
    }

    AsyncFunction("seekPlayback") Coroutine { index: Int, positionMs: Long ->
      val args = Bundle().apply {
        putInt(OUTLINE_INDEX, index)
        putLong(OUTLINE_POSITION, positionMs)
      }
      playbackCommand(SEEK_OUTLINE_PLAYBACK, args)
      Unit
    }

    AsyncFunction("stepParagraph") Coroutine { direction: Int ->
      val args = Bundle().apply { putInt(OUTLINE_DIRECTION, direction) }
      playbackCommand(STEP_OUTLINE_PLAYBACK, args)
      Unit
    }

    AsyncFunction("setPlaybackRate") Coroutine { key: String, rate: Double ->
      val args = Bundle().apply {
        putString(OUTLINE_QUEUE_ID, key)
        putFloat(OUTLINE_QUEUE_RATE, rate.toFloat())
      }
      playbackCommand(RATE_OUTLINE_PLAYBACK, args)
      Unit
    }

    AsyncFunction("play") Coroutine { ->
      withController { play() }
    }

    AsyncFunction("pause") Coroutine { ->
      withController { pause() }
    }

    AsyncFunction("stop") Coroutine { ->
      playbackCommand(STOP_OUTLINE_PLAYBACK)
      Unit
    }

    AsyncFunction("skipPause") Coroutine { ->
      playbackCommand(SKIP_OUTLINE_PAUSE)
      Unit
    }

    AsyncFunction("playbackStatus") Coroutine { ->
      val status = playbackCommand(OUTLINE_PLAYBACK_STATUS)
      buildMap<String, Any> {
        put(OUTLINE_STATE, status.getString(OUTLINE_STATE) ?: "idle")
        put(OUTLINE_INDEX, status.getInt(OUTLINE_INDEX))
        put(OUTLINE_POSITION, status.getLong(OUTLINE_POSITION))
        put(OUTLINE_DURATION, status.getLong(OUTLINE_DURATION))
        if (status.containsKey(OUTLINE_CYCLE)) put(OUTLINE_CYCLE, status.getInt(OUTLINE_CYCLE))
      }
    }

    OnDestroy {
      Handler(Looper.getMainLooper()).post {
        OutlineSpeechPreparationService.end(preparationOwner)
        if (speech.isInitialized()) speech.value.close()
        controllerFuture?.let { MediaController.releaseFuture(it) }
        controllerFuture = null
      }
    }
  }

  private suspend fun <T> withController(action: suspend MediaController.() -> T): T =
    withContext(Dispatchers.Main) {
      val future = controllerFuture ?: MediaController.Builder(
        context,
        SessionToken(context, ComponentName(context, OutlinePlaybackService::class.java))
      ).buildAsync().also { controllerFuture = it }
      val controller = try {
        future.await()
      } catch (error: java.util.concurrent.ExecutionException) {
        if (controllerFuture == future) {
          MediaController.releaseFuture(future)
          controllerFuture = null
        }
        throw error.cause ?: error
      }
      if (!controller.isConnected) {
        MediaController.releaseFuture(future)
        controllerFuture = null
        throw IllegalStateException("系统音频服务已断开，请重试")
      }
      controller.action()
    }

  private suspend fun playbackCommand(name: String, args: Bundle = Bundle.EMPTY): Bundle = withController {
    val result = sendCustomCommand(SessionCommand(name, Bundle.EMPTY), args).await()
    check(result.resultCode == SessionResult.RESULT_SUCCESS) {
      result.extras.getString(OUTLINE_PLAYBACK_ERROR) ?: "音频服务操作失败（${result.resultCode}）"
    }
    result.extras
  }

  private fun clipArguments(clips: List<OutlineClip>) = Bundle().apply {
    putStringArrayList(OUTLINE_QUEUE_URIS, ArrayList(clips.map { it.uri }))
    putStringArrayList(OUTLINE_QUEUE_KINDS, ArrayList(clips.map { it.kind }))
    putStringArrayList(OUTLINE_QUEUE_PARAGRAPHS, ArrayList(clips.map { it.paragraphId }))
    putIntArray(OUTLINE_QUEUE_ROUNDS, clips.map { it.round }.toIntArray())
  }

  private suspend fun <T> ListenableFuture<T>.await(): T = suspendCancellableCoroutine { continuation ->
    addListener({
      try {
        continuation.resume(get())
      } catch (error: java.util.concurrent.ExecutionException) {
        continuation.resumeWithException(error)
      } catch (error: java.util.concurrent.CancellationException) {
        continuation.cancel(error)
      }
    }, MoreExecutors.directExecutor())
  }

  private fun queueId(clips: List<OutlineClip>): String {
    val digest = MessageDigest.getInstance("SHA-256")
    for (clip in clips) {
      for (field in listOf(clip.uri, clip.paragraphId, clip.kind, clip.round.toString())) {
        val bytes = field.toByteArray(Charsets.UTF_8)
        digest.update(bytes.size.toString().toByteArray(Charsets.UTF_8))
        digest.update(':'.code.toByte())
        digest.update(bytes)
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }
}

class OutlineClip : Record {
  @Field var uri: String = ""
  @Field var paragraphId: String = ""
  @Field var kind: String = ""
  @Field var round: Int = 0
}


class OutlinePlaybackOptions : Record {
  @Field var key: String = ""
  @Field var rate: Double = 1.0
  @Field var title: String = ""
  @Field var resume: Boolean = false
  @Field var isFinal: Boolean = false
  @Field var repeat: Boolean = false
}
