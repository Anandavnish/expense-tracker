package expo.modules.widgetbridge

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView

/**
 * Native Samsung One UI-style Widget Settings screen launched when long-pressing
 * any Expense Tracker widget -> Settings. Supports live preview, Opacity slider (0-100%),
 * Colour mode (Match phone setting / Light / Dark), and 5 One UI shapes.
 */
class WidgetConfigureActivity : Activity() {
  private var appWidgetId = AppWidgetManager.INVALID_APPWIDGET_ID
  private lateinit var currentStyle: WidgetStyleConfig
  private lateinit var previewHost: FrameLayout
  private lateinit var opacityPctText: TextView
  private val modeButtons = mutableMapOf<String, TextView>()
  private val shapeTiles = mutableListOf<TextView>()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setResult(RESULT_CANCELED)

    appWidgetId = intent?.extras?.getInt(
      AppWidgetManager.EXTRA_APPWIDGET_ID,
      AppWidgetManager.INVALID_APPWIDGET_ID
    ) ?: AppWidgetManager.INVALID_APPWIDGET_ID

    if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
      finish()
      return
    }

    currentStyle = WidgetStorage.loadWidgetStyle(this, appWidgetId)

    val systemNight =
      (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
        Configuration.UI_MODE_NIGHT_YES

    val pageBg = if (systemNight) Color.parseColor("#090A0F") else Color.parseColor("#F4F5F8")
    val cardBg = if (systemNight) Color.parseColor("#161822") else Color.parseColor("#FFFFFF")
    val txtPrimary = if (systemNight) Color.parseColor("#FFFFFF") else Color.parseColor("#0F172A")
    val txtMuted = if (systemNight) Color.parseColor("#94A3B8") else Color.parseColor("#64748B")
    val dividerColor = if (systemNight) Color.parseColor("#24FFFFFF") else Color.parseColor("#180F172A")
    val accentColor = WidgetStorage.parseAccentColor(this, WidgetStorage.loadWidgetData(this).accentHex)

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(pageBg)
      setPadding(dp(18), dp(20), dp(18), dp(16))
    }

    // Header
    val header = TextView(this).apply {
      text = "Widget settings"
      setTextColor(txtPrimary)
      textSize = 22f
      setTypeface(null, Typeface.BOLD)
      setPadding(dp(4), dp(8), dp(4), dp(14))
    }
    root.addView(header)

    val scroll = ScrollView(this).apply {
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        0,
        1f
      )
      isVerticalScrollBarEnabled = false
    }
    val scrollContent = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
    }

    // Live Preview Backdrop Container (simulates wallpaper tint behind widget)
    val previewFrameBg = GradientDrawable(
      GradientDrawable.Orientation.TL_BR,
      if (systemNight) {
        intArrayOf(
          Color.parseColor("#4A453B"),
          Color.parseColor("#35393E"),
          Color.parseColor("#24292E")
        )
      } else {
        intArrayOf(
          Color.parseColor("#CBD5E1"),
          Color.parseColor("#E2E8F0"),
          Color.parseColor("#DDD6FE")
        )
      }
    ).apply {
      cornerRadius = dp(26).toFloat()
    }

    val previewOuter = FrameLayout(this).apply {
      background = previewFrameBg
      setPadding(dp(18), dp(24), dp(18), dp(24))
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT
      ).apply { bottomMargin = dp(16) }
    }

    val providerName =
      AppWidgetManager.getInstance(this).getAppWidgetInfo(appWidgetId)?.provider?.className ?: ""
    val isWideNetWorth = providerName.endsWith("NetWorthWidgetProvider")

    previewHost = FrameLayout(this).apply {
      val widthPx = if (isWideNetWorth) LinearLayout.LayoutParams.MATCH_PARENT else dp(196)
      val heightPx = if (isWideNetWorth) dp(185) else dp(186)
      layoutParams = FrameLayout.LayoutParams(widthPx, heightPx, Gravity.CENTER)
    }
    previewOuter.addView(previewHost)
    scrollContent.addView(previewOuter)

    // Controls Card (Opacity + Colours)
    val controlsCard = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      background = GradientDrawable().apply {
        setColor(cardBg)
        cornerRadius = dp(24).toFloat()
      }
      setPadding(dp(18), dp(16), dp(18), dp(16))
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT
      ).apply { bottomMargin = dp(14) }
    }

    val opacityHeaderRow = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    val opacityLabel = TextView(this).apply {
      text = "Opacity"
      setTextColor(txtPrimary)
      textSize = 16f
      setTypeface(null, Typeface.BOLD)
      layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
    }
    opacityPctText = TextView(this).apply {
      text = "${currentStyle.opacityPercent}%"
      setTextColor(accentColor)
      textSize = 14f
      setTypeface(null, Typeface.BOLD)
    }
    opacityHeaderRow.addView(opacityLabel)
    opacityHeaderRow.addView(opacityPctText)
    controlsCard.addView(opacityHeaderRow)

    val seekBar = SeekBar(this).apply {
      max = 100
      progress = currentStyle.opacityPercent
      setPadding(dp(4), dp(14), dp(4), dp(14))
      setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
        override fun onProgressChanged(sb: SeekBar?, value: Int, fromUser: Boolean) {
          currentStyle = currentStyle.copy(opacityPercent = value)
          opacityPctText.text = "$value%"
          refreshPreview()
        }
        override fun onStartTrackingTouch(sb: SeekBar?) {}
        override fun onStopTrackingTouch(sb: SeekBar?) {}
      })
    }
    controlsCard.addView(seekBar)

    val divider = View(this).apply {
      setBackgroundColor(dividerColor)
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        dp(1)
      ).apply {
        topMargin = dp(6)
        bottomMargin = dp(14)
      }
    }
    controlsCard.addView(divider)

    val colourLabel = TextView(this).apply {
      text = "Colours"
      setTextColor(txtPrimary)
      textSize = 16f
      setTypeface(null, Typeface.BOLD)
      setPadding(0, 0, 0, dp(10))
    }
    controlsCard.addView(colourLabel)

    val modeRow = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT
      )
    }

    val modeOptions = listOf(
      "auto" to "Match phone",
      "light" to "Light",
      "dark" to "Dark",
    )
    for ((idx, pair) in modeOptions.withIndex()) {
      val (key, label) = pair
      val btn = TextView(this).apply {
        text = label
        textSize = 13f
        gravity = Gravity.CENTER
        setPadding(dp(8), dp(10), dp(8), dp(10))
        layoutParams = LinearLayout.LayoutParams(
          0,
          LinearLayout.LayoutParams.WRAP_CONTENT,
          1f
        ).apply {
          if (idx < modeOptions.lastIndex) marginEnd = dp(8)
        }
        setOnClickListener {
          currentStyle = currentStyle.copy(colorMode = key)
          updateControlSelections(txtPrimary, txtMuted, cardBg, accentColor)
          refreshPreview()
        }
      }
      modeButtons[key] = btn
      modeRow.addView(btn)
    }
    controlsCard.addView(modeRow)
    scrollContent.addView(controlsCard)

    // Shape Selector Card (5 Samsung One UI shapes matching Settings mockup)
    val shapeCard = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      background = GradientDrawable().apply {
        setColor(cardBg)
        cornerRadius = dp(24).toFloat()
      }
      setPadding(dp(18), dp(16), dp(18), dp(18))
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT
      )
    }

    val shapeTitle = TextView(this).apply {
      text = "Shape"
      setTextColor(txtPrimary)
      textSize = 16f
      setTypeface(null, Typeface.BOLD)
      setPadding(0, 0, 0, dp(12))
    }
    shapeCard.addView(shapeTitle)

    val shapeRow = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }

    for (idx in 0 until 5) {
      val tile = TextView(this).apply {
        text = ""
        textSize = 18f
        setTypeface(null, Typeface.BOLD)
        gravity = Gravity.CENTER
        layoutParams = LinearLayout.LayoutParams(0, dp(54), 1f).apply {
          if (idx < 4) marginEnd = dp(8)
        }
        setOnClickListener {
          currentStyle = currentStyle.copy(shapeIndex = idx)
          updateControlSelections(txtPrimary, txtMuted, cardBg, accentColor)
          refreshPreview()
        }
      }
      shapeTiles.add(tile)
      shapeRow.addView(tile)
    }
    shapeCard.addView(shapeRow)
    scrollContent.addView(shapeCard)

    scroll.addView(scrollContent)
    root.addView(scroll)

    // Bottom Cancel | Save Footer
    val footer = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      setPadding(0, dp(14), 0, dp(4))
    }

    val cancelBtn = TextView(this).apply {
      text = "Cancel"
      textSize = 15f
      setTextColor(txtPrimary)
      setTypeface(null, Typeface.BOLD)
      gravity = Gravity.CENTER
      setPadding(dp(12), dp(13), dp(12), dp(13))
      background = GradientDrawable().apply {
        setColor(cardBg)
        cornerRadius = dp(99).toFloat()
      }
      layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
        marginEnd = dp(10)
      }
      setOnClickListener {
        setResult(RESULT_CANCELED)
        finish()
      }
    }

    val saveBtn = TextView(this).apply {
      text = "Save"
      textSize = 15f
      setTextColor(Color.WHITE)
      setTypeface(null, Typeface.BOLD)
      gravity = Gravity.CENTER
      setPadding(dp(12), dp(13), dp(12), dp(13))
      background = GradientDrawable().apply {
        setColor(accentColor)
        cornerRadius = dp(99).toFloat()
      }
      layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
      setOnClickListener {
        WidgetStorage.saveWidgetStyle(this@WidgetConfigureActivity, appWidgetId, currentStyle)
        WidgetStorage.updateWidgetById(this@WidgetConfigureActivity, appWidgetId)
        val resultIntent = Intent().apply {
          putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
        }
        setResult(RESULT_OK, resultIntent)
        finish()
      }
    }

    footer.addView(cancelBtn)
    footer.addView(saveBtn)
    root.addView(footer)

    setContentView(root)
    updateControlSelections(txtPrimary, txtMuted, cardBg, accentColor)
    refreshPreview()
  }

  private fun updateControlSelections(
    txtPrimary: Int,
    txtMuted: Int,
    cardBg: Int,
    accentColor: Int
  ) {
    val activeBg = Color.argb(36, Color.red(accentColor), Color.green(accentColor), Color.blue(accentColor))
    val inactiveBg = Color.argb(26, 148, 163, 184)

    for ((key, btn) in modeButtons) {
      val selected = currentStyle.colorMode == key
      btn.setTextColor(if (selected) accentColor else txtMuted)
      btn.setTypeface(null, if (selected) Typeface.BOLD else Typeface.NORMAL)
      btn.background = GradientDrawable().apply {
        setColor(if (selected) activeBg else inactiveBg)
        cornerRadius = dp(12).toFloat()
        if (selected) setStroke(dp(1), accentColor)
      }
    }

    val shapeRadii = listOf(
      floatArrayOf(16f, 16f, 16f, 16f, 16f, 16f, 16f, 16f),
      floatArrayOf(24f, 24f, 6f, 6f, 24f, 24f, 6f, 6f),
      floatArrayOf(6f, 6f, 24f, 24f, 6f, 6f, 24f, 24f),
      floatArrayOf(28f, 28f, 28f, 28f, 28f, 28f, 28f, 28f),
      floatArrayOf(8f, 8f, 8f, 8f, 8f, 8f, 8f, 8f),
    )

    for ((idx, tile) in shapeTiles.withIndex()) {
      val selected = currentStyle.shapeIndex == idx
      tile.text = if (selected) "✓" else ""
      tile.setTextColor(if (selected) txtPrimary else txtMuted)
      val radii = shapeRadii[idx].map { dp(it.toInt()).toFloat() }.toFloatArray()
      tile.background = GradientDrawable().apply {
        setColor(if (selected) Color.argb(120, 148, 163, 184) else Color.argb(65, 148, 163, 184))
        cornerRadii = radii
        if (selected) setStroke(dp(2), accentColor)
      }
    }
  }

  private fun refreshPreview() {
    previewHost.removeAllViews()
    val remoteViews = WidgetStorage.buildRemoteViewsForWidget(
      this,
      appWidgetId,
      overrideStyle = currentStyle,
      isPreview = true
    )
    val appliedView = remoteViews.apply(this, previewHost)
    previewHost.addView(appliedView)
  }

  private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}
