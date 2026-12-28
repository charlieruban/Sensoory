# Sensoory Release R8 / ProGuard Rules

# Preserve Capacitor core & plugins invoked via reflection
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
}
-keep class com.capacitorjs.** { *; }

# Preserve Sensoory native shell classes & plugins
-keep class com.sensoory.app.** { *; }

# Preserve WebView JavaScript interfaces
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

-keepattributes SourceFile,LineNumberTable
