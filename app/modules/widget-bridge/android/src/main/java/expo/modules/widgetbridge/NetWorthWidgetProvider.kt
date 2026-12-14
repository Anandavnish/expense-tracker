package expo.modules.widgetbridge

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews

class NetWorthWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray
  ) {
    for (id in appWidgetIds) {
      appWidgetManager.updateAppWidget(id, buildRemoteViews(context, id))
    }
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle?
  ) {
    appWidgetManager.updateAppWidget(appWidgetId, buildRemoteViews(context, appWidgetId))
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

      val views = RemoteViews(context.packageName, R.layout.widget_net_worth)
      WidgetStorage.applyBackgroundStyle(views, style, palette)

      val openDashboardPi = if (!isPreview) {
        WidgetStorage.createDeepLinkPendingIntent(context, "expensetracker://widget/dashboard", 101)
      } else null
      val openAddPi = if (!isPreview) {
        WidgetStorage.createDeepLinkPendingIntent(context, "expensetracker://widget/add", 102)
      } else null
      val openBorrowsPi = if (!isPreview) {
        WidgetStorage.createDeepLinkPendingIntent(context, "expensetracker://widget/borrows", 103)
      } else null
      val openCardUri = if (data.primaryCardId.isNotBlank()) {
        "expensetracker://widget/card?accountId=${data.primaryCardId}"
      } else {
        "expensetracker://widget/card"
      }
      val openCardPi = if (!isPreview) {
        WidgetStorage.createDeepLinkPendingIntent(context, openCardUri, 104)
      } else null

      if (openDashboardPi != null) {
        views.setOnClickPendingIntent(android.R.id.background, openDashboardPi)
        views.setOnClickPendingIntent(R.id.nw_signed_out_container, openDashboardPi)
      }

      if (!data.hasData || !data.isSignedIn) {
        views.setViewVisibility(R.id.nw_content_container, View.GONE)
        views.setViewVisibility(R.id.nw_signed_out_container, View.VISIBLE)
        views.setTextColor(R.id.nw_signed_out_eyebrow, palette.textMuted)
        views.setTextColor(R.id.nw_signed_out_subtitle, palette.textPrimary)
        views.setTextViewText(
          R.id.nw_signed_out_subtitle,
          if (!data.hasData) "Open Expense Tracker to sync live balances"
          else "Sign in to sync your live finances"
        )
        return views
      }

      views.setViewVisibility(R.id.nw_content_container, View.VISIBLE)
      views.setViewVisibility(R.id.nw_signed_out_container, View.GONE)

      // Palette-aware typography across Day / Night / Auto
      views.setTextColor(R.id.nw_title_label, palette.textMuted)
      views.setTextColor(R.id.nw_month_badge, palette.textSecondary)
      views.setTextColor(R.id.nw_quick_add_label, palette.textPrimary)
      views.setTextColor(R.id.nw_hero_amount, palette.textPrimary)
      views.setTextColor(R.id.nw_avail_credit_text, palette.textSecondary)
      views.setTextColor(R.id.nw_col_liquid_label, palette.textMuted)
      views.setTextColor(R.id.nw_col_liquid_val, palette.textPrimary)
      views.setTextColor(R.id.nw_col_lent_label, palette.textMuted)
      views.setTextColor(R.id.nw_col_borrowed_label, palette.textMuted)
      views.setTextColor(R.id.nw_col_card_label, palette.textMuted)
      views.setInt(R.id.nw_divider, "setBackgroundColor", palette.dividerColor)

      views.setTextViewText(R.id.nw_month_badge, data.monthLabel)
      views.setTextViewText(R.id.nw_hero_amount, data.netWorthText)

      views.setInt(R.id.nw_quick_add_icon, "setColorFilter", accentColor)
      views.setInt(R.id.nw_avail_credit_icon, "setColorFilter", accentColor)

      if (data.netWorthDeltaText.isNotBlank() && data.netWorthDeltaDir != "none") {
        views.setViewVisibility(R.id.nw_delta_text, View.VISIBLE)
        views.setTextViewText(R.id.nw_delta_text, data.netWorthDeltaText)
        val deltaColor = when (data.netWorthDeltaDir) {
          "up" -> palette.incomeColor
          "down" -> palette.expenseColor
          else -> palette.textMuted
        }
        views.setTextColor(R.id.nw_delta_text, deltaColor)
      } else {
        views.setViewVisibility(R.id.nw_delta_text, View.GONE)
      }

      val showMetaRow = data.hasAvailCredit || data.hasUnloggedGap
      views.setViewVisibility(R.id.nw_pills_row, if (showMetaRow) View.VISIBLE else View.GONE)

      if (data.hasAvailCredit) {
        views.setViewVisibility(R.id.nw_avail_credit_pill, View.VISIBLE)
        views.setTextViewText(R.id.nw_avail_credit_text, data.availCreditText)
      } else {
        views.setViewVisibility(R.id.nw_avail_credit_pill, View.GONE)
      }

      if (data.hasUnloggedGap) {
        views.setViewVisibility(R.id.nw_unlogged_pill, View.VISIBLE)
        views.setTextViewText(R.id.nw_unlogged_text, data.unloggedGapText)
        views.setTextColor(R.id.nw_unlogged_text, palette.expenseColor)
        if (openAddPi != null) {
          views.setOnClickPendingIntent(R.id.nw_unlogged_pill, openAddPi)
        }
      } else {
        views.setViewVisibility(R.id.nw_unlogged_pill, View.GONE)
      }

      views.setTextViewText(R.id.nw_col_liquid_val, data.liquidText)

      views.setTextViewText(R.id.nw_col_lent_val, data.lentText)
      views.setTextColor(
        R.id.nw_col_lent_val,
        if (data.hasLent) palette.incomeColor else palette.textSecondary
      )

      views.setTextViewText(R.id.nw_col_borrowed_val, data.borrowedText)
      views.setTextColor(
        R.id.nw_col_borrowed_val,
        if (data.hasBorrowed) palette.warningColor else palette.textSecondary
      )

      views.setTextViewText(R.id.nw_col_card_val, data.cardDuesText)
      views.setTextColor(
        R.id.nw_col_card_val,
        if (data.hasCardDues) palette.warningColor else palette.textSecondary
      )

      if (!isPreview) {
        views.setOnClickPendingIntent(R.id.nw_quick_add_btn, openAddPi)
        views.setOnClickPendingIntent(R.id.nw_col_liquid, openDashboardPi)
        views.setOnClickPendingIntent(R.id.nw_col_lent, openBorrowsPi)
        views.setOnClickPendingIntent(R.id.nw_col_borrowed, openBorrowsPi)
        views.setOnClickPendingIntent(R.id.nw_col_card, openCardPi)
      }

      return views
    }
  }
}
