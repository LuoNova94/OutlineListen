package expo.modules.outlinenative

import android.content.res.AssetManager
import com.k2fsa.sherpa.onnx.GenerationConfig
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File

internal class NeuralSpeech(private val assets: AssetManager) {
  private val synthesis = Mutex()
  private val root = "kokoro-zh"
  private val lexicons = listOf("lexicon-us-en.txt", "lexicon-zh.txt")
  private val normalizationRules = listOf("phone-zh.fst", "date-zh.fst", "number-zh.fst")
  private val required = setOf("model.int8.onnx", "voices.bin", "tokens.txt") + lexicons + normalizationRules

  private val engine by lazy {
    val model = OfflineTtsKokoroModelConfig(
      model = "$root/model.int8.onnx",
      voices = "$root/voices.bin",
      tokens = "$root/tokens.txt",
      lexicon = lexicons.joinToString(",") { "$root/$it" },
    )
    val config = OfflineTtsConfig(
      model = OfflineTtsModelConfig(kokoro = model, numThreads = 2, provider = "cpu"),
      ruleFsts = normalizationRules.joinToString(",") { "$root/$it" },
      maxNumSentences = 1,
    )
    OfflineTts(assets, config)
  }

  fun available(): Boolean = assets.list(root)?.toSet()?.containsAll(required) == true

  suspend fun synthesize(text: String, speaker: Int, output: File) = synthesis.withLock {
    require(speaker == 5 || speaker == 90) { "无法识别所选音色。" }
    check(available()) { "当前安装包缺少本地普通话音色。" }
    withContext(Dispatchers.Default) {
      if (text.length == 2 && text[1] == '，') {
        val number = "一二三四五六七八九十".indexOf(text[0]) + 1
        if (number > 0) {
          val source = try {
            assets.open("$root/ordinal-zh/$speaker-$number.wav")
          } catch (_: java.io.FileNotFoundException) { null }
          if (source != null) {
            source.use { input -> output.outputStream().use { input.copyTo(it) } }
            return@withContext
          }
        }
      }
      val config = GenerationConfig(
        silenceScale = 0.5f, speed = 0.92f, sid = speaker,
        extra = mapOf("min_words_in_sentence" to "32", "max_words_in_sentence" to "100"),
      )
      val audio = engine.generateWithConfig(text, config)
      check(audio.samples.isNotEmpty() && audio.save(output.absolutePath)) { "未能保存这段朗读音频。" }
    }
  }
}
