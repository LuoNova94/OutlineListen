package expo.modules.outlinenative

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.RectF
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import androidx.annotation.RequiresApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlin.math.roundToInt

internal suspend fun pdfInfo(context: Context, uri: Uri): Map<String, Any> = withContext(Dispatchers.IO) {
  val pageCount = openPdf(context, uri).use { it.pageCount }
  val chapters = readPdfOutline(context, uri).filter { it.page < pageCount }.map { chapter ->
    mapOf("title" to chapter.title, "page" to chapter.page, "level" to chapter.level)
  }
  mapOf("pageCount" to pageCount, "chapters" to chapters)
}

internal suspend fun inspectPdfPage(context: Context, uri: Uri, pageIndex: Int, output: File): Map<String, Any> =
  withContext(Dispatchers.IO) {
    if (uri.scheme == "file") {
      require(File(checkNotNull(uri.path)).canonicalFile != output.canonicalFile) { "PDF 预览必须写入新文件" }
    }
    openPdf(context, uri).use { renderer ->
      require(pageIndex in 0 until renderer.pageCount) { "指定页码超出 PDF 范围" }
      renderer.openPage(pageIndex).use { page ->
        val scale = minOf(2.5f, 2800f / maxOf(page.width, page.height))
        val width = (page.width * scale).roundToInt().coerceAtLeast(1)
        val height = (page.height * scale).roundToInt().coerceAtLeast(1)
        val blocks = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
          extractText(page)
        } else {
          readPdfTextLayer(context, uri, pageIndex)
        }
        renderPage(page, output, width, height)
        mapOf("blocks" to blocks, "width" to width, "height" to height)
      }
    }
  }

private fun openPdf(context: Context, uri: Uri): PdfRenderer {
  require(uri.scheme == "file" || uri.scheme == "content") { "只支持本地 PDF" }
  val descriptor = context.contentResolver.openFileDescriptor(uri, "r") ?: throw IOException("无法读取 PDF")
  try {
    return PdfRenderer(descriptor)
  } catch (error: Exception) {
    try {
      descriptor.close()
    } catch (closeError: IOException) {
      error.addSuppressed(closeError)
    }
    throw error
  }
}

private fun renderPage(page: PdfRenderer.Page, output: File, width: Int, height: Int) {
  val directory = checkNotNull(output.parentFile)
  check(directory.isDirectory || directory.mkdirs()) { "无法创建 PDF 预览目录" }
  val temporary = File.createTempFile("outline-pdf-", ".png", directory)
  try {
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    try {
      bitmap.eraseColor(Color.WHITE)
      val transform = Matrix().apply { setScale(width.toFloat() / page.width, height.toFloat() / page.height) }
      page.render(bitmap, null, transform, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
      temporary.outputStream().buffered().use { stream ->
        check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)) { "PDF 预览编码失败" }
      }
    } finally {
      bitmap.recycle()
    }
    Files.move(temporary.toPath(), output.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
  } finally {
    temporary.delete()
  }
}

@RequiresApi(Build.VERSION_CODES.VANILLA_ICE_CREAM)
private fun extractText(page: PdfRenderer.Page): List<Map<String, Any?>> =
  page.textContents.mapNotNull { block ->
    val bounds = RectF()
    block.bounds.forEach { bounds.union(it) }
    normalizedPdfRegion(block.text, bounds, page.width.toFloat(), page.height.toFloat())
  }

internal fun normalizedPdfRegion(text: String, bounds: RectF, width: Float, height: Float): Map<String, Any?>? {
  if (text.isBlank()) return null
  val left = (bounds.left.toDouble() / width).coerceIn(0.0, 1.0)
  val top = (bounds.top.toDouble() / height).coerceIn(0.0, 1.0)
  val right = (bounds.right.toDouble() / width).coerceIn(left, 1.0)
  val bottom = (bounds.bottom.toDouble() / height).coerceIn(top, 1.0)
  return mapOf(
    "text" to text,
    "confidence" to null,
    "x" to left,
    "y" to top,
    "width" to right - left,
    "height" to bottom - top
  )
}
