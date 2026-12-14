package expo.modules.outlinenative

import android.content.res.AssetManager
import java.io.File

@Suppress("UNUSED_PARAMETER")
internal class NeuralSpeech(assets: AssetManager) {
  fun available(): Boolean = false

  suspend fun synthesize(text: String, speaker: Int, output: File) {
    error("当前安装包缺少本地普通话音色。")
  }
}
