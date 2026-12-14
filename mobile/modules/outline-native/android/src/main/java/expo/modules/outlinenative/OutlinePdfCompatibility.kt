package expo.modules.outlinenative

import android.content.Context
import android.graphics.RectF
import android.net.Uri
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.cos.COSDictionary
import com.tom_roush.pdfbox.io.MemoryUsageSetting
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.outline.PDOutlineItem
import com.tom_roush.pdfbox.text.PDFTextStripper
import com.tom_roush.pdfbox.text.TextPosition
import java.io.File
import java.io.IOException
import java.util.ArrayDeque
import java.util.Collections
import java.util.IdentityHashMap
import kotlin.math.hypot

internal data class PdfChapter(val title: String, val page: Int, val level: Int)

internal fun readPdfOutline(context: Context, uri: Uri): List<PdfChapter> = readPdf(context, uri) { document ->
  val first = document.documentCatalog.documentOutline?.firstChild ?: return@readPdf emptyList()
  val pages = IdentityHashMap<COSDictionary, Int>()
  document.pages.forEachIndexed { index, page -> pages[page.cosObject] = index }

  val chapters = mutableListOf<PdfChapter>()
  val visited = Collections.newSetFromMap(IdentityHashMap<COSDictionary, Boolean>())
  val pending = ArrayDeque<Pair<PDOutlineItem, Int>>()
  pending.addLast(first to 1)
  while (pending.isNotEmpty()) {
    val (item, level) = pending.removeLast()
    if (!visited.add(item.cosObject)) continue
    item.nextSibling?.let { pending.addLast(it to level) }
    item.firstChild?.let { pending.addLast(it to level + 1) }

    val title = item.title?.trim().orEmpty()
    val page = destinationPage(item, document)?.let { pages[it.cosObject] }
    if (title.isNotEmpty() && page != null) chapters.add(PdfChapter(title, page, level))
  }
  chapters
}

internal fun readPdfTextLayer(context: Context, uri: Uri, pageIndex: Int): List<Map<String, Any?>> =
  readPdf(context, uri) { document ->
    if (pageIndex !in 0 until document.numberOfPages) return@readPdf emptyList()
    val stripper = PositionedLineStripper(document.getPage(pageIndex)).apply {
      startPage = pageIndex + 1
      endPage = pageIndex + 1
      sortByPosition = true
    }
    stripper.getText(document)
    stripper.regions
  }

private fun destinationPage(item: PDOutlineItem, document: PDDocument): PDPage? = try {
  item.findDestinationPage(document)
} catch (_: IOException) {
  null
} catch (_: IndexOutOfBoundsException) {
  null
}

private fun <T> readPdf(context: Context, uri: Uri, read: (PDDocument) -> List<T>): List<T> {
  PDFBoxResourceLoader.init(context.applicationContext)
  val memory = MemoryUsageSetting.setupMixed(8L * 1024 * 1024).setTempDir(context.cacheDir)
  try {
    return when (uri.scheme) {
      "file" -> PDDocument.load(File(checkNotNull(uri.path)), memory).use(read)
      "content" -> context.contentResolver.openInputStream(uri)?.use { stream ->
        PDDocument.load(stream, memory).use(read)
      }.orEmpty()
      else -> throw IllegalArgumentException("只支持本地 PDF")
    }
  } catch (_: IOException) {
    // PdfRenderer can still render a page for OCR when PDFBox cannot read its text layer.
    return emptyList()
  }
}

private class PositionedLineStripper(page: PDPage) : PDFTextStripper() {
  val regions = mutableListOf<Map<String, Any?>>()
  private val text = StringBuilder()
  private val bounds = RectF()
  private val rotation = page.rotation
  private val pageWidth = page.cropBox.width
  private val pageHeight = page.cropBox.height

  override fun writeString(value: String, positions: MutableList<TextPosition>) {
    text.append(value)
    positions.forEach { bounds.union(glyphBounds(it)) }
  }

  override fun writeWordSeparator() {
    text.append(wordSeparator)
  }

  override fun writeLineSeparator() {
    finishLine()
  }

  override fun endArticle() {
    finishLine()
  }

  private fun finishLine() {
    val sideways = rotation == 90 || rotation == 270
    val width = if (sideways) pageHeight else pageWidth
    val height = if (sideways) pageWidth else pageHeight
    if (width > 0f && height > 0f) {
      normalizedPdfRegion(text.toString().trim(), bounds, width, height)?.let(regions::add)
    }
    text.clear()
    bounds.setEmpty()
  }

  private fun glyphBounds(glyph: TextPosition): RectF {
    val matrix = glyph.textMatrix
    val baselineX = matrix.translateX
    val baselineY = matrix.translateY
    val upLength = hypot(matrix.shearX.toDouble(), matrix.scaleY.toDouble()).toFloat()
    val upScale = if (upLength > 0f) glyph.heightDir / upLength else 0f
    val upX = matrix.shearX * upScale
    val upY = matrix.scaleY * upScale

    // The stripper has already subtracted the crop box origin from glyph coordinates.
    val left = minOf(baselineX, glyph.endX) + minOf(0f, upX)
    val right = maxOf(baselineX, glyph.endX) + maxOf(0f, upX)
    val bottom = minOf(baselineY, glyph.endY) + minOf(0f, upY)
    val top = maxOf(baselineY, glyph.endY) + maxOf(0f, upY)
    return when (rotation) {
      90 -> RectF(bottom, left, top, right)
      180 -> RectF(pageWidth - right, bottom, pageWidth - left, top)
      270 -> RectF(pageHeight - top, pageWidth - right, pageHeight - bottom, pageWidth - left)
      else -> RectF(left, pageHeight - top, right, pageHeight - bottom)
    }
  }
}
