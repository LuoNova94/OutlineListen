package expo.modules.outlinenative

import android.content.Context
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

internal class OfflineSpeech(private val context: Context) {
  private val initialization = Mutex()
  private val synthesis = Mutex()
  private val utterances = ConcurrentHashMap<String, CompletableDeferred<Unit>>()
  private var tts: TextToSpeech? = null

  suspend fun capabilities(): Map<String, Any> = withContext(Dispatchers.Main) {
    val voices = try {
      getEngine().voices.orEmpty()
    } catch (_: SpeechInitializationException) {
      emptySet()
    }
    mapOf(
      "voices" to voices.sortedWith(
        compareByDescending<Voice> { it.isAvailableOffline() }
          .thenByDescending { it.locale.language == "zh" }
          .thenBy { it.name }
      ).map {
        mapOf(
          "id" to it.name,
          "name" to "${it.locale.getDisplayName(it.locale)} · ${it.name}",
          "language" to it.locale.toLanguageTag(),
          "offline" to it.isAvailableOffline()
        )
      },
      "ocr" to true,
      "maxSpeechLength" to TextToSpeech.getMaxSpeechInputLength()
    )
  }

  suspend fun synthesize(text: String, voiceId: String?, output: File) = synthesis.withLock {
    require(text.isNotBlank()) { "没有可合成的文字" }
    val limit = TextToSpeech.getMaxSpeechInputLength()
    require(text.length <= limit) { "单次合成最多支持 ${limit} 个 UTF-16 代码单元" }
    withContext(Dispatchers.IO) {
      val directory = checkNotNull(output.parentFile)
      check(directory.isDirectory || directory.mkdirs()) { "无法创建语音文件目录" }
      val temporary = File.createTempFile("outline-speech-", ".wav", directory)
      val utteranceId = UUID.randomUUID().toString()
      val result = CompletableDeferred<Unit>()
      utterances[utteranceId] = result
      try {
        withContext(Dispatchers.Main) {
          val engine = getEngine()
          val voice = selectVoice(engine, voiceId, text)
          check(engine.setVoice(voice) == TextToSpeech.SUCCESS) { "设备无法选择音色 ${voice.name}" }
          check(engine.synthesizeToFile(text, Bundle(), temporary, utteranceId) == TextToSpeech.SUCCESS) {
            "系统语音引擎拒绝合成请求"
          }
        }
        if (withTimeoutOrNull(60_000) { result.await() } == null) {
          withContext(Dispatchers.Main) { tts?.stop() }
          throw IllegalStateException("系统语音合成超时")
        }
        check(temporary.length() > 44) { "系统语音引擎未生成可播放的音频" }
        Files.move(
          temporary.toPath(),
          output.toPath(),
          StandardCopyOption.REPLACE_EXISTING,
          StandardCopyOption.ATOMIC_MOVE
        )
        Unit
      } finally {
        utterances.remove(utteranceId)
        temporary.delete()
      }
    }
  }

  private suspend fun getEngine(): TextToSpeech = initialization.withLock {
    tts?.let { return@withLock it }
    val initialized = CompletableDeferred<Int>()
    val engine = TextToSpeech(context) { initialized.complete(it) }
    var ready = false
    try {
      if (withTimeoutOrNull(15_000) { initialized.await() } != TextToSpeech.SUCCESS) {
        throw SpeechInitializationException()
      }
      val listenerStatus = engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String) = Unit

        override fun onDone(utteranceId: String) {
          utterances[utteranceId]?.complete(Unit)
        }

        @Deprecated("Android calls the overload with errorCode on supported API levels")
        override fun onError(utteranceId: String) {
          onError(utteranceId, TextToSpeech.ERROR)
        }

        override fun onError(utteranceId: String, errorCode: Int) {
          utterances[utteranceId]?.completeExceptionally(
            IllegalStateException("系统语音合成失败（${errorCode}）")
          )
        }

        override fun onStop(utteranceId: String, interrupted: Boolean) {
          utterances[utteranceId]?.completeExceptionally(IllegalStateException("系统语音合成已中断"))
        }
      })
      if (listenerStatus != TextToSpeech.SUCCESS) throw SpeechInitializationException()
      tts = engine
      ready = true
      engine
    } finally {
      if (!ready) engine.shutdown()
    }
  }

  private fun selectVoice(engine: TextToSpeech, voiceId: String?, text: String): Voice {
    val offline = engine.voices.orEmpty().filter { it.isAvailableOffline() }
    if (voiceId != null) {
      return requireNotNull(offline.find { it.name == voiceId }) { "该音色在设备上无法离线使用" }
    }

    val language = if (text.codePoints().anyMatch { Character.UnicodeScript.of(it) == Character.UnicodeScript.HAN }) "zh" else "en"
    return offline.filter { it.locale.language == language }
      .sortedWith(compareByDescending<Voice> { it == engine.defaultVoice }.thenByDescending { it.quality }.thenBy { it.name })
      .firstOrNull()
      ?: throw IllegalStateException("设备未安装可离线使用的 ${language} 音色")
  }

  fun close() {
    utterances.values.forEach { it.cancel() }
    tts?.shutdown()
    tts = null
  }

  private fun Voice.isAvailableOffline(): Boolean =
    !isNetworkConnectionRequired && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in features.orEmpty()

  private class SpeechInitializationException : IllegalStateException("设备语音合成引擎初始化失败")
}
