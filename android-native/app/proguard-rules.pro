# VaultBox native (Kotlin + Jetpack Compose) ProGuard/R8 rules.

# BouncyCastle: pure-Java crypto provider used for Argon2id and ChaCha20-Poly1305.
-dontwarn org.bouncycastle.**
-dontwarn javax.naming.**

# Keep org.json (platform library, referenced dynamically on some OEM ROMs).
-keepclassmembers class org.json.** { *; }
