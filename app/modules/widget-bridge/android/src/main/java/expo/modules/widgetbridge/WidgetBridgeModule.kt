package expo.modules.widgetbridge

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WidgetBridgeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WidgetBridge")

    AsyncFunction("updateSnapshot") { jsonPayload: String ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      WidgetStorage.saveSnapshotJson(context, jsonPayload)
      WidgetStorage.updateAllWidgets(context)
      return@AsyncFunction true
    }

    AsyncFunction("clearSnapshot") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      WidgetStorage.clearSnapshotJson(context)
      WidgetStorage.updateAllWidgets(context)
      return@AsyncFunction true
    }

    AsyncFunction("isPinSupported") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        return@AsyncFunction false
      }
      val manager = AppWidgetManager.getInstance(context)
      return@AsyncFunction manager.isRequestPinAppWidgetSupported
    }

    AsyncFunction("requestPinWidget") { widgetKind: String ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        return@AsyncFunction false
      }
      val manager = AppWidgetManager.getInstance(context)
      if (!manager.isRequestPinAppWidgetSupported) {
        return@AsyncFunction false
      }
      val targetClass = when (widgetKind) {
        "cash" -> CashWidgetProvider::class.java
        "net_worth_card" -> NetWorthCardWidgetProvider::class.java
        "spend" -> SpendWidgetProvider::class.java
        "budget" -> BudgetWidgetProvider::class.java
        else -> NetWorthWidgetProvider::class.java
      }
      val component = ComponentName(context, targetClass)
      return@AsyncFunction manager.requestPinAppWidget(component, null, null)
    }
  }
}
