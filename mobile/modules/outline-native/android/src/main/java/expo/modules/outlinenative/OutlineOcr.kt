package expo.modules.outlinenative

import android.content.Context
import android.net.Uri
import com.google.android.gms.tasks.Task
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal suspend fun recognizeImage(context: Context, uri: Uri): List<Map<String, Any?>> = withContext(Dispatchers.IO) {
  require(uri.scheme == "file" || uri.scheme == "content") { "只支持本地图片" }
  val image = InputImage.fromFilePath(context, uri)
  val sideways = image.rotationDegrees == 90 || image.rotationDegrees == 270
  val width = (if (sideways) image.height else image.width).toDouble()
  val height = (if (sideways) image.width else image.height).toDouble()
  val recognizer = TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
  try {
    recognizer.process(image).await().textBlocks.flatMap { block ->
      block.lines.mapNotNull { line ->
        val bounds = line.boundingBox ?: return@mapNotNull null
        val left = (bounds.left / width).coerceIn(0.0, 1.0)
        val top = (bounds.top / height).coerceIn(0.0, 1.0)
        val right = (bounds.right / width).coerceIn(left, 1.0)
        val bottom = (bounds.bottom / height).coerceIn(top, 1.0)
        if (line.text.isBlank() || left == right || top == bottom) return@mapNotNull null
        mapOf(
          "text" to line.text,
          "confidence" to line.confidence.toDouble().takeIf { it in 0.0..1.0 },
          "x" to left,
          "y" to top,
          "width" to right - left,
          "height" to bottom - top
        )
      }
    }
  } finally {
    recognizer.close()
  }
}

private suspend fun <T> Task<T>.await(): T = suspendCancellableCoroutine { continuation ->
  addOnCompleteListener {
    when {
      isCanceled -> continuation.cancel()
      isSuccessful -> continuation.resume(result)
      else -> continuation.resumeWithException(exception ?: IllegalStateException("图片识别失败"))
    }
  }
}
