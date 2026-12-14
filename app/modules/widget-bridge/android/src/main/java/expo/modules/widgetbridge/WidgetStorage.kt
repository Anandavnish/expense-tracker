package expo.modules.widgetbridge

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

internal data class WidgetSpendSlice(
  val name: String,
  val amountText: String,
  val pct: Int,
  val colorHex: String,
)

internal data class WidgetStyleConfig(
  val opacityPercent: Int,
  val colorMode: String, // "auto" | "light" | "dark"
  val shapeIndex: Int,   // 0..4
)

internal data class WidgetPalette(
  val isNight: Boolean,
  val bgOpaqueRgb: Int,
  val textPrimary: Int,
  val textSecondary: Int,
  val textMuted: Int,
  val dividerColor: Int,
  val trackColor: Int,
  val incomeColor: Int,
  val expenseColor: Int,
  val warningColor: Int,
)

internal data class WidgetData(
  val hasData: Boolean,
  val isSignedIn: Boolean,
  val monthLabel: String,
  val monthShort: String,
  val accentHex: String,
  val netWorthText: String,
  val netWorthCompactText: String,
  val netWorthDeltaText: String,
  val netWorthDeltaDir: String,
  val availCreditText: String,
  val hasAvailCredit: Boolean,
  val liquidText: String,
  val liquidCompactText: String,
  val liquidSubtitleText: String,
  val netWorthTrendBadgeText: String,
  val lentText: String,
  val hasLent: Boolean,
  val borrowedText: String,
  val hasBorrowed: Boolean,
  val cardDuesText: String,
  val hasCardDues: Boolean,
  val primaryCardId: String,
  val monthSpendText: String,
  val monthSpendCompactText: String,
  val monthSpendSubtitleText: String,
  val spendTopCategories: List<WidgetSpendSlice>,
  val spendChartSlices: List<WidgetSpendSlice>,
  val hasBudget: Boolean,
  val budgetPct: Int,
  val budgetStatus: String,
  val budgetPercentLabel: String,
  val budgetPrimaryValueText: String,
  val budgetProgressLabelText: String,
  val budgetRemainingCompactText: String,
  val budgetSummaryText: String,
  val hasUnloggedGap: Boolean,
  val unloggedGapText: String,
)

internal object WidgetStorage {
  private const val PREFS_NAME = "expense_tracker_widget_v1"
  private const val KEY_SNAPSHOT_JSON = "snapshot_json"
  private const val KEY_DEFAULT_STYLE = "style_default"
  private const val KEY_WIDGET_STYLE_PREFIX = "style_widget_"

  fun saveSnapshotJson(context: Context, json: String) {
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(KEY_SNAPSHOT_JSON, json)
      .apply()
  }

  fun clearSnapshotJson(context: Context) {
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .remove(KEY_SNAPSHOT_JSON)
      .apply()
  }

  fun loadWidgetStyle(context: Context, appWidgetId: Int): WidgetStyleConfig {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val raw =
      if (appWidgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
        prefs.getString("$KEY_WIDGET_STYLE_PREFIX$appWidgetId", null)
          ?: prefs.getString(KEY_DEFAULT_STYLE, null)
      } else {
        prefs.getString(KEY_DEFAULT_STYLE, null)
      }

    if (!raw.isNullOrBlank()) {
      try {
        val obj = JSONObject(raw)
        return WidgetStyleConfig(
          opacityPercent = obj.optInt("opacityPercent", 50).coerceIn(0, 100),
          colorMode = obj.optString("colorMode", "auto").let {
            if (it == "light" || it == "dark") it else "auto"
          },
          shapeIndex = obj.optInt("shapeIndex", 0).coerceIn(0, 4),
        )
      } catch (_: Exception) {
        // fall through to default
      }
    }
    return WidgetStyleConfig(opacityPercent = 50, colorMode = "auto", shapeIndex = 0)
  }

  fun saveWidgetStyle(context: Context, appWidgetId: Int, style: WidgetStyleConfig) {
    val json = JSONObject().apply {
      put("opacityPercent", style.opacityPercent.coerceIn(0, 100))
      put("colorMode", style.colorMode)
      put("shapeIndex", style.shapeIndex.coerceIn(0, 4))
    }.toString()

    val editor = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
    if (appWidgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
      editor.putString("$KEY_WIDGET_STYLE_PREFIX$appWidgetId", json)
    }
    editor.putString(KEY_DEFAULT_STYLE, json)
    editor.apply()
  }

  fun resolvePalette(context: Context, colorMode: String): WidgetPalette {
    val systemNight =
      (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
        Configuration.UI_MODE_NIGHT_YES
    val isNight = when (colorMode) {
      "dark" -> true
      "light" -> false
      else -> systemNight
    }

    return if (isNight) {
      WidgetPalette(
        isNight = true,
        bgOpaqueRgb = Color.parseColor("#12141C"),
        textPrimary = Color.parseColor("#FFFFFF"),
        textSecondary = Color.parseColor("#E2E8F0"),
        textMuted = Color.parseColor("#CBD5E1"),
        dividerColor = Color.parseColor("#30FFFFFF"),
        trackColor = Color.parseColor("#36FFFFFF"),
        incomeColor = Color.parseColor("#10B981"),
        expenseColor = Color.parseColor("#F43F5E"),
        warningColor = Color.parseColor("#F59E0B"),
      )
    } else {
      WidgetPalette(
        isNight = false,
        bgOpaqueRgb = Color.parseColor("#FFFFFF"),
        textPrimary = Color.parseColor("#0F172A"),
        textSecondary = Color.parseColor("#334155"),
        textMuted = Color.parseColor("#475569"),
        dividerColor = Color.parseColor("#240F172A"),
        trackColor = Color.parseColor("#280F172A"),
        incomeColor = Color.parseColor("#059669"),
        expenseColor = Color.parseColor("#E11D48"),
        warningColor = Color.parseColor("#D97706"),
      )
    }
  }

  fun applyBackgroundStyle(views: RemoteViews, style: WidgetStyleConfig, palette: WidgetPalette) {
    val shapeRes = when (style.shapeIndex) {
      1 -> R.drawable.widget_shape_leaf_a
      2 -> R.drawable.widget_shape_leaf_b
      3 -> R.drawable.widget_shape_pill
      4 -> R.drawable.widget_shape_soft
      else -> R.drawable.widget_shape_squircle
    }

    val alpha255 = (style.opacityPercent.coerceIn(0, 100) * 255) / 100
    if (alpha255 <= 2) {
      views.setViewVisibility(R.id.widget_bg_image, View.INVISIBLE)
    } else {
      views.setViewVisibility(R.id.widget_bg_image, View.VISIBLE)
      views.setImageViewResource(R.id.widget_bg_image, shapeRes)
      views.setInt(R.id.widget_bg_image, "setColorFilter", palette.bgOpaqueRgb)
      views.setInt(R.id.widget_bg_image, "setImageAlpha", alpha255)
    }
  }

  fun resolveWidgetSizeDp(
    context: Context,
    appWidgetId: Int,
    overrideOptions: Bundle? = null,
    defaultDp: Int = 180
  ): Pair<Int, Int> {
    val options = overrideOptions ?: if (appWidgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
      AppWidgetManager.getInstance(context).getAppWidgetOptions(appWidgetId)
    } else {
      null
    }
    if (options == null) return Pair(defaultDp, defaultDp)

    val isLandscape =
      context.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
    val minW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0)
    val maxW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, 0)
    val minH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 0)
    val maxH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0)

    val widthDp = (if (isLandscape && maxW > 0) maxW else minW).takeIf { it > 0 } ?: defaultDp
    val heightDp = (if (!isLandscape && maxH > 0) maxH else minH).takeIf { it > 0 } ?: defaultDp
    return Pair(widthDp, heightDp)
  }

  fun createDonutBitmap(
    slices: List<WidgetSpendSlice>,
    trackColor: Int,
    sizePx: Int = 240,
    strokePx: Float = sizePx * 0.155f
  ): Bitmap {
    val clampedSize = sizePx.coerceIn(140, 720)
    val clampedStroke = strokePx.coerceIn(18f, clampedSize * 0.24f)
    val bitmap = Bitmap.createBitmap(clampedSize, clampedSize, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)

    val inset = clampedStroke / 2f + 4f
    val oval = RectF(inset, inset, clampedSize - inset, clampedSize - inset)

    val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      this.strokeWidth = clampedStroke
      color = trackColor
    }
    canvas.drawArc(oval, 0f, 360f, false, trackPaint)

    if (slices.isEmpty()) {
      return bitmap
    }

    val totalPct = slices.sumOf { it.pct.coerceAtLeast(1) }.coerceAtLeast(1)
    val gapDeg = if (slices.size > 1) 4f else 0f
    val availableDeg = 360f - gapDeg * slices.size
    var startAngle = -90f

    val slicePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      this.strokeWidth = clampedStroke
      strokeCap = Paint.Cap.BUTT
    }

    for ((idx, slice) in slices.withIndex()) {
      slicePaint.color = try {
        Color.parseColor(slice.colorHex)
      } catch (_: Exception) {
        Color.parseColor("#3B82F6")
      }
      val sweep = if (idx == slices.lastIndex) {
        ((-90f + 360f - gapDeg) - startAngle).coerceAtLeast(8f)
      } else {
        (availableDeg * (slice.pct.coerceAtLeast(1).toFloat() / totalPct.toFloat())).coerceAtLeast(8f)
      }
      canvas.drawArc(oval, startAngle, sweep, false, slicePaint)
      startAngle += sweep + gapDeg
    }

    return bitmap
  }

  private fun parseSliceArray(arr: JSONArray?): List<WidgetSpendSlice> {
    if (arr == null) return emptyList()
    val list = mutableListOf<WidgetSpendSlice>()
    for (i in 0 until arr.length()) {
      val item = arr.optJSONObject(i) ?: continue
      list.add(
        WidgetSpendSlice(
          name = item.optString("name", "Other"),
          amountText = item.optString("amountText", "₹0"),
          pct = item.optInt("pct", 0),
          colorHex = item.optString("colorHex", "#3B82F6"),
        )
      )
    }
    return list
  }

  fun loadWidgetData(context: Context): WidgetData {
    val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getString(KEY_SNAPSHOT_JSON, null)

    if (raw.isNullOrBlank()) {
      return loadEmptyFallback()
    }

    return try {
      val obj = JSONObject(raw)
      WidgetData(
        hasData = true,
        isSignedIn = obj.optBoolean("isSignedIn", false),
        monthLabel = obj.optString("monthLabel", "Live"),
        monthShort = obj.optString("monthShort", "Now"),
        accentHex = obj.optString("accentHex", "#6366F1"),
        netWorthText = obj.optString("netWorthText", "₹0"),
        netWorthCompactText = obj.optString("netWorthCompactText", "₹0"),
        netWorthDeltaText = obj.optString("netWorthDeltaText", ""),
        netWorthDeltaDir = obj.optString("netWorthDeltaDir", "none"),
        availCreditText = obj.optString("availCreditText", ""),
        hasAvailCredit = obj.optBoolean("hasAvailCredit", false),
        liquidText = obj.optString("liquidText", "₹0"),
        liquidCompactText = obj.optString("liquidCompactText", "₹0"),
        liquidSubtitleText = obj.optString("liquidSubtitleText", "0 active sources"),
        netWorthTrendBadgeText = obj.optString("netWorthTrendBadgeText", "Live"),
        lentText = obj.optString("lentText", "₹0"),
        hasLent = obj.optBoolean("hasLent", false),
        borrowedText = obj.optString("borrowedText", "₹0"),
        hasBorrowed = obj.optBoolean("hasBorrowed", false),
        cardDuesText = obj.optString("cardDuesText", "₹0"),
        hasCardDues = obj.optBoolean("hasCardDues", false),
        primaryCardId = obj.optString("primaryCardId", ""),
        monthSpendText = obj.optString("monthSpendText", "₹0"),
        monthSpendCompactText = obj.optString("monthSpendCompactText", "₹0"),
        monthSpendSubtitleText = obj.optString("monthSpendSubtitleText", "This month"),
        spendTopCategories = parseSliceArray(obj.optJSONArray("spendTopCategories")),
        spendChartSlices = parseSliceArray(obj.optJSONArray("spendChartSlices")),
        hasBudget = obj.optBoolean("hasBudget", false),
        budgetPct = obj.optInt("budgetPct", 0).coerceIn(0, 100),
        budgetStatus = obj.optString("budgetStatus", "none"),
        budgetPercentLabel = obj.optString("budgetPercentLabel", "Set"),
        budgetPrimaryValueText = obj.optString("budgetPrimaryValueText", "Tap to set"),
        budgetProgressLabelText = obj.optString("budgetProgressLabelText", "No budget configured"),
        budgetRemainingCompactText = obj.optString("budgetRemainingCompactText", "Tap to set"),
        budgetSummaryText = obj.optString("budgetSummaryText", "No budget"),
        hasUnloggedGap = obj.optBoolean("hasUnloggedGap", false),
        unloggedGapText = obj.optString("unloggedGapText", ""),
      )
    } catch (_: Exception) {
      loadEmptyFallback()
    }
  }

  private fun loadEmptyFallback(): WidgetData {
    return WidgetData(
      hasData = false,
      isSignedIn = false,
      monthLabel = "Live",
      monthShort = "Now",
      accentHex = "#6366F1",
      netWorthText = "₹0",
      netWorthCompactText = "₹0",
      netWorthDeltaText = "",
      netWorthDeltaDir = "none",
      availCreditText = "",
      hasAvailCredit = false,
      liquidText = "₹0",
      liquidCompactText = "₹0",
      liquidSubtitleText = "0 active sources",
      netWorthTrendBadgeText = "Live",
      lentText = "₹0",
      hasLent = false,
      borrowedText = "₹0",
      hasBorrowed = false,
      cardDuesText = "₹0",
      hasCardDues = false,
      primaryCardId = "",
      monthSpendText = "₹0",
      monthSpendCompactText = "₹0",
      monthSpendSubtitleText = "This month",
      spendTopCategories = emptyList(),
      spendChartSlices = emptyList(),
      hasBudget = false,
      budgetPct = 0,
      budgetStatus = "none",
      budgetPercentLabel = "Set",
      budgetPrimaryValueText = "Tap to set",
      budgetProgressLabelText = "No budget configured",
      budgetRemainingCompactText = "Tap to set",
      budgetSummaryText = "No budget",
      hasUnloggedGap = false,
      unloggedGapText = "",
    )
  }

  fun parseAccentColor(context: Context, hex: String): Int {
    return try {
      Color.parseColor(hex)
    } catch (_: Exception) {
      ContextCompat.getColor(context, R.color.widget_accent_default)
    }
  }

  fun createDeepLinkPendingIntent(
    context: Context,
    deepLinkUri: String,
    requestCode: Int
  ): PendingIntent {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(deepLinkUri)).apply {
      setPackage(context.packageName)
      addFlags(
        Intent.FLAG_ACTIVITY_NEW_TASK or
          Intent.FLAG_ACTIVITY_SINGLE_TOP or
          Intent.FLAG_ACTIVITY_CLEAR_TOP
      )
    }
    return PendingIntent.getActivity(
      context,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  fun buildRemoteViewsForWidget(
    context: Context,
    appWidgetId: Int,
    overrideStyle: WidgetStyleConfig? = null,
    isPreview: Boolean = false
  ): RemoteViews {
    val providerName =
      AppWidgetManager.getInstance(context).getAppWidgetInfo(appWidgetId)?.provider?.className
        ?: NetWorthWidgetProvider::class.java.name

    return when {
      providerName.endsWith("CashWidgetProvider") ->
        CashWidgetProvider.buildRemoteViews(context, appWidgetId, overrideStyle, isPreview)
      providerName.endsWith("NetWorthCardWidgetProvider") ->
        NetWorthCardWidgetProvider.buildRemoteViews(context, appWidgetId, overrideStyle, isPreview)
      providerName.endsWith("SpendWidgetProvider") ->
        SpendWidgetProvider.buildRemoteViews(context, appWidgetId, overrideStyle, isPreview)
      providerName.endsWith("BudgetWidgetProvider") ->
        BudgetWidgetProvider.buildRemoteViews(context, appWidgetId, overrideStyle, isPreview)
      else ->
        NetWorthWidgetProvider.buildRemoteViews(context, appWidgetId, overrideStyle, isPreview)
    }
  }

  fun updateWidgetById(context: Context, appWidgetId: Int) {
    val manager = AppWidgetManager.getInstance(context)
    val views = buildRemoteViewsForWidget(context, appWidgetId)
    manager.updateAppWidget(appWidgetId, views)
  }

  fun updateAllWidgets(context: Context) {
    val manager = AppWidgetManager.getInstance(context)
    val classes = listOf(
      NetWorthWidgetProvider::class.java,
      CashWidgetProvider::class.java,
      NetWorthCardWidgetProvider::class.java,
      SpendWidgetProvider::class.java,
      BudgetWidgetProvider::class.java,
    )

    for (cls in classes) {
      val ids = manager.getAppWidgetIds(ComponentName(context, cls))
      for (id in ids) {
        updateWidgetById(context, id)
      }
    }
  }
}
