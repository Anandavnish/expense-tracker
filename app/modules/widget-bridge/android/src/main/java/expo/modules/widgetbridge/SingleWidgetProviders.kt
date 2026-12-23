package expo.modules.widgetbridge

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import kotlin.math.roundToInt

class CashWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    for (id in ids) manager.updateAppWidget(id, buildRemoteViews(context, id))
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    manager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle?
  ) {
    manager.updateAppWidget(appWidgetId, buildRemoteViews(context, appWidgetId))
  }

  companion object {
    internal fun buildRemoteViews(
      context: Context,
      appWidgetId: Int,
      overrideStyle: WidgetStyleConfig? = null,
      isPreview: Boolean = false
    ): RemoteViews {
      val data = WidgetStorage.loadWidgetData(context)
      val style = overrideStyle ?: WidgetStorage.loadWidgetStyle(context, appWidgetId)
      val palette = WidgetStorage.resolvePalette(context, style.colorMode)
      return renderSimpleMetricCard(
        context = context,
        layoutRes = R.layout.widget_cash,
        data = data,
        style = style,
        palette = palette,
        heroText = data.liquidText,
        heroColor = palette.textPrimary,
        subtitleText = data.liquidSubtitleText,
        subtitleColor = if (data.hasUnloggedGap) palette.expenseColor else palette.textSecondary,
        deepLinkUri = "expensetracker://widget/dashboard",
        baseReqCode = 300,
        isPreview = isPreview,
      )
    }
  }
}

class NetWorthCardWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    for (id in ids) manager.updateAppWidget(id, buildRemoteViews(context, id))
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    manager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle?
  ) {
    manager.updateAppWidget(appWidgetId, buildRemoteViews(context, appWidgetId))
  }

  companion object {
    internal fun buildRemoteViews(
      context: Context,
      appWidgetId: Int,
      overrideStyle: WidgetStyleConfig? = null,
      isPreview: Boolean = false
    ): RemoteViews {
      val data = WidgetStorage.loadWidgetData(context)
      val style = overrideStyle ?: WidgetStorage.loadWidgetStyle(context, appWidgetId)
      val palette = WidgetStorage.resolvePalette(context, style.colorMode)
      val trendColor = when (data.netWorthDeltaDir) {
        "up" -> palette.incomeColor
        "down" -> palette.expenseColor
        else -> palette.textSecondary
      }
      return renderSimpleMetricCard(
        context = context,
        layoutRes = R.layout.widget_net_worth_mini,
        data = data,
        style = style,
        palette = palette,
        heroText = data.netWorthText,
        heroColor = palette.textPrimary,
        subtitleText = data.netWorthTrendBadgeText,
        subtitleColor = trendColor,
        deepLinkUri = "expensetracker://widget/dashboard",
        baseReqCode = 400,
        isPreview = isPreview,
      )
    }
  }
}

class SpendWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    for (id in ids) manager.updateAppWidget(id, buildRemoteViews(context, id))
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    manager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle?
  ) {
    manager.updateAppWidget(
      appWidgetId,
      buildRemoteViews(context, appWidgetId, overrideOptions = newOptions)
    )
  }

  companion object {
    internal fun buildRemoteViews(
      context: Context,
      appWidgetId: Int,
      overrideStyle: WidgetStyleConfig? = null,
      isPreview: Boolean = false,
      overrideOptions: Bundle? = null
    ): RemoteViews {
      val data = WidgetStorage.loadWidgetData(context)
      val style = overrideStyle ?: WidgetStorage.loadWidgetStyle(context, appWidgetId)
      val palette = WidgetStorage.resolvePalette(context, style.colorMode)
      val accentColor = WidgetStorage.parseAccentColor(context, data.accentHex)

      val views = RemoteViews(context.packageName, R.layout.widget_spend)
      WidgetStorage.applyBackgroundStyle(views, style, palette)

      if (!isPreview) {
        val openSpendCatsPi = WidgetStorage.createDeepLinkPendingIntent(
          context,
          "expensetracker://widget/dashboard?section=spending_by_category",
          501
        )
        views.setOnClickPendingIntent(android.R.id.background, openSpendCatsPi)
        views.setOnClickPendingIntent(R.id.card_signed_out_container, openSpendCatsPi)
      }

      if (!data.hasData || !data.isSignedIn) {
        views.setViewVisibility(R.id.card_content_container, View.GONE)
        views.setViewVisibility(R.id.card_signed_out_container, View.VISIBLE)
        views.setTextColor(R.id.card_signed_out_title, palette.textMuted)
        views.setTextColor(R.id.card_signed_out_subtitle, palette.textPrimary)
        views.setTextViewText(
          R.id.card_signed_out_subtitle,
          if (!data.hasData) "Open app to sync" else "Tap to sign in"
        )
        return views
      }

      views.setViewVisibility(R.id.card_content_container, View.VISIBLE)
      views.setViewVisibility(R.id.card_signed_out_container, View.GONE)

      val (widthDp, heightDp) = if (isPreview) Pair(180, 180) else {
        WidgetStorage.resolveWidgetSizeDp(context, appWidgetId, overrideOptions)
      }
      val isTallNarrow = !isPreview && heightDp > widthDp * 1.18f && widthDp < 250
      val isExpanded = !isPreview && (widthDp >= 250 || heightDp >= 260)

      views.setTextColor(R.id.card_title_label, palette.textMuted)
      views.setTextViewTextSize(
        R.id.card_title_label,
        TypedValue.COMPLEX_UNIT_SP,
        if (isExpanded) 14.5f else 13f
      )
      views.setInt(R.id.card_quick_add_icon, "setColorFilter", accentColor)
      if (!isPreview) {
        val openAddPi = WidgetStorage.createDeepLinkPendingIntent(
          context,
          "expensetracker://widget/add",
          502
        )
        views.setOnClickPendingIntent(R.id.card_quick_add_btn, openAddPi)
      }

      views.setTextViewText(R.id.card_hero_val, data.monthSpendText)
      views.setTextColor(R.id.card_hero_val, palette.textPrimary)

      val targetDonutDp = if (isTallNarrow) {
        (widthDp - 32).coerceAtMost(heightDp - 148).coerceIn(80, 240)
      } else {
        val availH = (heightDp - 92).coerceAtLeast(72)
        val availW = ((widthDp - 34) * 0.54f).roundToInt().coerceAtLeast(72)
        minOf(availH, availW).coerceIn(72, 260)
      }
      val density = context.resources.displayMetrics.density.coerceIn(1.5f, 4.0f)
      // Cap at 340px (~451 KB ARGB_8888) to stay safely within Android's 1 MB Binder IPC limit.
      val bitmapSizePx = (targetDonutDp * density).roundToInt().coerceIn(220, 340)
      val strokePx = (bitmapSizePx * 0.155f).coerceIn(28f, 54f)
      val donutBitmap = WidgetStorage.createDonutBitmap(
        data.spendChartSlices,
        palette.trackColor,
        sizePx = bitmapSizePx,
        strokePx = strokePx
      )

      if (isTallNarrow) {
        views.setViewVisibility(R.id.spend_body_horizontal, View.GONE)
        views.setViewVisibility(R.id.spend_body_vertical, View.VISIBLE)
        bindSpendLegend(
          views = views,
          cats = data.spendTopCategories,
          rowIds = intArrayOf(R.id.spend_tall_cat_row_1, R.id.spend_tall_cat_row_2, R.id.spend_tall_cat_row_3),
          pillIds = intArrayOf(R.id.spend_tall_cat_pill_1, R.id.spend_tall_cat_pill_2, R.id.spend_tall_cat_pill_3),
          nameIds = intArrayOf(R.id.spend_tall_cat_name_1, R.id.spend_tall_cat_name_2, R.id.spend_tall_cat_name_3),
          emptyLabelId = R.id.spend_tall_empty_label,
          palette = palette,
          accentColor = accentColor,
          catTextSp = if (isExpanded) 14f else 13f
        )
        views.setImageViewBitmap(R.id.spend_tall_donut_image, donutBitmap)
      } else {
        views.setViewVisibility(R.id.spend_body_horizontal, View.VISIBLE)
        views.setViewVisibility(R.id.spend_body_vertical, View.GONE)
        bindSpendLegend(
          views = views,
          cats = data.spendTopCategories,
          rowIds = intArrayOf(R.id.spend_cat_row_1, R.id.spend_cat_row_2, R.id.spend_cat_row_3),
          pillIds = intArrayOf(R.id.spend_cat_pill_1, R.id.spend_cat_pill_2, R.id.spend_cat_pill_3),
          nameIds = intArrayOf(R.id.spend_cat_name_1, R.id.spend_cat_name_2, R.id.spend_cat_name_3),
          emptyLabelId = R.id.spend_empty_label,
          palette = palette,
          accentColor = accentColor,
          catTextSp = if (isExpanded) 14f else 12.5f
        )
        views.setImageViewBitmap(R.id.spend_donut_image, donutBitmap)
      }

      return views
    }
  }
}

private fun bindSpendLegend(
  views: RemoteViews,
  cats: List<WidgetSpendSlice>,
  rowIds: IntArray,
  pillIds: IntArray,
  nameIds: IntArray,
  emptyLabelId: Int,
  palette: WidgetPalette,
  accentColor: Int,
  catTextSp: Float
) {
  if (cats.isEmpty()) {
    for (rowId in rowIds) views.setViewVisibility(rowId, View.GONE)
    views.setViewVisibility(emptyLabelId, View.VISIBLE)
    views.setTextColor(emptyLabelId, palette.textSecondary)
    return
  }

  views.setViewVisibility(emptyLabelId, View.GONE)
  for (i in rowIds.indices) {
    if (i < cats.size) {
      val item = cats[i]
      val dotColor = try {
        Color.parseColor(item.colorHex)
      } catch (_: Exception) {
        accentColor
      }
      views.setViewVisibility(rowIds[i], View.VISIBLE)
      views.setInt(pillIds[i], "setColorFilter", dotColor)
      views.setTextViewText(nameIds[i], item.name)
      views.setTextColor(nameIds[i], palette.textPrimary)
      views.setTextViewTextSize(nameIds[i], TypedValue.COMPLEX_UNIT_SP, catTextSp)
    } else {
      views.setViewVisibility(rowIds[i], View.GONE)
    }
  }
}

class BudgetWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    for (id in ids) manager.updateAppWidget(id, buildRemoteViews(context, id))
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    manager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle?
  ) {
    manager.updateAppWidget(appWidgetId, buildRemoteViews(context, appWidgetId))
  }

  companion object {
    internal fun buildRemoteViews(
      context: Context,
      appWidgetId: Int,
      overrideStyle: WidgetStyleConfig? = null,
      isPreview: Boolean = false
    ): RemoteViews {
      val data = WidgetStorage.loadWidgetData(context)
      val style = overrideStyle ?: WidgetStorage.loadWidgetStyle(context, appWidgetId)
      val palette = WidgetStorage.resolvePalette(context, style.colorMode)
      val accentColor = WidgetStorage.parseAccentColor(context, data.accentHex)

      val views = RemoteViews(context.packageName, R.layout.widget_budget)
      WidgetStorage.applyBackgroundStyle(views, style, palette)
      if (!isPreview) {
        val openBudgetsPi = WidgetStorage.createDeepLinkPendingIntent(
          context,
          "expensetracker://widget/budgets",
          601
        )
        views.setOnClickPendingIntent(android.R.id.background, openBudgetsPi)
        views.setOnClickPendingIntent(R.id.card_signed_out_container, openBudgetsPi)
      }

      if (!data.hasData || !data.isSignedIn) {
        views.setViewVisibility(R.id.card_content_container, View.GONE)
        views.setViewVisibility(R.id.card_signed_out_container, View.VISIBLE)
        views.setTextColor(R.id.card_signed_out_title, palette.textMuted)
        views.setTextColor(R.id.card_signed_out_subtitle, palette.textPrimary)
        views.setTextViewText(
          R.id.card_signed_out_subtitle,
          if (!data.hasData) "Open app to sync" else "Tap to sign in"
        )
        return views
      }

      views.setViewVisibility(R.id.card_content_container, View.VISIBLE)
      views.setViewVisibility(R.id.card_signed_out_container, View.GONE)

      val barColor = when (data.budgetStatus) {
        "over" -> palette.expenseColor
        "warning" -> palette.warningColor
        "normal" -> accentColor
        else -> palette.textMuted
      }

      views.setTextColor(R.id.card_title_label, palette.textMuted)
      views.setTextViewText(R.id.budget_pct_badge, data.budgetPercentLabel)
      views.setTextColor(R.id.budget_pct_badge, barColor)
      views.setTextViewText(R.id.card_hero_val, data.budgetPrimaryValueText)
      views.setTextColor(
        R.id.card_hero_val,
        if (data.budgetStatus == "over") palette.expenseColor else palette.textPrimary
      )
      views.setTextViewText(R.id.card_sub_text, data.budgetProgressLabelText)
      views.setTextColor(R.id.card_sub_text, palette.textSecondary)
      views.setProgressBar(R.id.budget_progress_bar, 100, data.budgetPct, false)

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        views.setColorStateList(
          R.id.budget_progress_bar,
          "setProgressTintList",
          ColorStateList.valueOf(barColor)
        )
      }

      return views
    }
  }
}

private fun renderSimpleMetricCard(
  context: Context,
  layoutRes: Int,
  data: WidgetData,
  style: WidgetStyleConfig,
  palette: WidgetPalette,
  heroText: String,
  heroColor: Int,
  subtitleText: String,
  subtitleColor: Int,
  deepLinkUri: String,
  baseReqCode: Int,
  isPreview: Boolean = false,
): RemoteViews {
  val accentColor = WidgetStorage.parseAccentColor(context, data.accentHex)

  val views = RemoteViews(context.packageName, layoutRes)
  WidgetStorage.applyBackgroundStyle(views, style, palette)
  if (!isPreview) {
    val openCardPi = WidgetStorage.createDeepLinkPendingIntent(context, deepLinkUri, baseReqCode + 1)
    views.setOnClickPendingIntent(android.R.id.background, openCardPi)
    views.setOnClickPendingIntent(R.id.card_signed_out_container, openCardPi)
  }

  if (!data.hasData || !data.isSignedIn) {
    views.setViewVisibility(R.id.card_content_container, View.GONE)
    views.setViewVisibility(R.id.card_signed_out_container, View.VISIBLE)
    views.setTextColor(R.id.card_signed_out_title, palette.textMuted)
    views.setTextColor(R.id.card_signed_out_subtitle, palette.textPrimary)
    views.setTextViewText(
      R.id.card_signed_out_subtitle,
      if (!data.hasData) "Open app to sync" else "Tap to sign in"
    )
    return views
  }

  views.setViewVisibility(R.id.card_content_container, View.VISIBLE)
  views.setViewVisibility(R.id.card_signed_out_container, View.GONE)

  views.setTextColor(R.id.card_title_label, palette.textMuted)
  views.setInt(R.id.card_quick_add_icon, "setColorFilter", accentColor)
  if (!isPreview) {
    val openAddPi = WidgetStorage.createDeepLinkPendingIntent(
      context,
      "expensetracker://widget/add",
      baseReqCode + 2
    )
    views.setOnClickPendingIntent(R.id.card_quick_add_btn, openAddPi)
  }

  views.setTextViewText(R.id.card_hero_val, heroText)
  views.setTextColor(R.id.card_hero_val, heroColor)
  views.setTextViewText(R.id.card_sub_text, subtitleText)
  views.setTextColor(R.id.card_sub_text, subtitleColor)

  return views
}
