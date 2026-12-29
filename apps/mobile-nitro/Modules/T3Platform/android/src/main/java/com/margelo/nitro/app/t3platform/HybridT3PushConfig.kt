package com.margelo.nitro.app.t3platform

/** The self-hosted push service sends through APNs only, so an Android build never carries one. */
class HybridT3PushConfig : HybridT3PushConfigSpec() {
  override fun url(): String = ""

  override fun token(): String = ""

  companion object : HybridT3PushConfigSpec.Companion {
    override fun constructor(): HybridT3PushConfig = HybridT3PushConfig()
  }
}
