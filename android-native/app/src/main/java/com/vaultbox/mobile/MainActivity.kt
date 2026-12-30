package com.vaultbox.mobile

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import kotlinx.coroutines.delay

@Composable
fun AppRoot(store: VaultStore) {
    LaunchedEffect(Unit) { store.init() }
    val ctx = LocalContext.current
    val notifPermLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> }
    // Android 13+ denies POST_NOTIFICATIONS by default. Ask once after the vault is
    // opened so password-change / login-save notifications & undo actually work.
    LaunchedEffect(store.phase) {
        if (store.phase == Phase.VAULT &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !AutofillNotifier.permissionGranted(ctx)
        ) {
            val prefs = ctx.getSharedPreferences("vaultbox", android.content.Context.MODE_PRIVATE)
            if (!prefs.getBoolean("notifPermissionAsked", false)) {
                prefs.edit().putBoolean("notifPermissionAsked", true).apply()
                try {
                    notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                } catch (_: Exception) {
                }
            }
        }
    }
    val p = paletteOf(store.themeId)
    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = (view.context as? Activity)?.window ?: return@SideEffect
            val controller = WindowCompat.getInsetsController(window, view)
            controller.isAppearanceLightStatusBars = !p.dark
            controller.isAppearanceLightNavigationBars = !p.dark
        }
    }
    VaultTheme(p) {
        Box(
            Modifier
                .fillMaxSize()
                .background(p.backgroundBrush())
                .pointerInput(Unit) {
                    awaitEachGesture {
                        awaitPointerEvent(PointerEventPass.Initial)
                        store.touch()
                    }
                },
        ) {
            when (store.phase) {
                Phase.INIT -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = p.accent)
                }
                Phase.SETUP -> SetupWizard(store)
                Phase.UNLOCK -> UnlockScreen(store)
                Phase.VAULT -> {
                    VaultScreen(store)
                    AutoNoticeHost(
                        store,
                        Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = 58.dp),
                    )
                }
            }
            ToastHost(
                store.toast,
                { id -> store.dismissToast(id) },
                Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 26.dp),
            )
        }
        LaunchedEffect(store.phase) {
            if (store.phase == Phase.VAULT) {
                while (true) {
                    delay(5000)
                    store.checkIdle()
                }
            }
        }
    }
}

/** In-app notice for automatic password updates with an optional 撤销 action. */
@Composable
private fun AutoNoticeHost(store: VaultStore, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val notice = store.autoNotice ?: return
    val border = when (notice.kind) {
        AutoNoticeKind.OK -> p.ok
        AutoNoticeKind.WARN -> p.warning
        AutoNoticeKind.ERR -> p.danger
    }
    val shape = RoundedCornerShape(p.radiusLg)
    Column(
        modifier
            .padding(horizontal = 12.dp)
            .widthIn(max = 520.dp)
            .fillMaxWidth()
            .clip(shape)
            .background(p.panel3, shape)
            .border(1.dp, border.copy(alpha = 0.6f), shape)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            if (notice.canUndo) "自动填充已保存 / 更新" else "VaultBox 提示",
            color = border,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
        )
        Text(notice.text, color = p.text, fontSize = 13.sp, lineHeight = 19.sp)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Spacer(Modifier.weight(1f))
            if (notice.canUndo && !notice.changeId.isNullOrEmpty()) {
                VButton("撤销", {
                    notice.changeId?.let { store.undoAutoChange(it) }
                }, kind = BtnKind.Secondary, small = true)
            }
            VButton("知道了", { store.dismissAutoNotice(notice.id) }, small = true)
        }
    }
}

class MainActivity : ComponentActivity() {
    private lateinit var store: VaultStore
    private val bgHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private var bgLockMinutes = 0
    private val bgLockRunnable = Runnable {
        val minutes = if (bgLockMinutes > 0) bgLockMinutes else 5
        store.lockFromBackground(minutes)
    }

    private fun applyIntent(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_AUTOFILL_UNLOCK, false) == true) {
            store.autofillUnlockHint = true
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Block screenshots / screen recording and hide vault content from the recents preview.
        window.setFlags(
            android.view.WindowManager.LayoutParams.FLAG_SECURE,
            android.view.WindowManager.LayoutParams.FLAG_SECURE,
        )
        enableEdgeToEdge()
        store = (application as VaultBoxApp).store
        applyIntent(intent)
        setContent { AppRoot(store) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        applyIntent(intent)
    }

    override fun onStart() {
        super.onStart()
        bgHandler.removeCallbacks(bgLockRunnable)
        store.touch()
    }

    override fun onStop() {
        super.onStop()
        bgHandler.removeCallbacks(bgLockRunnable)
        if (store.phase == Phase.VAULT) {
            val minutes = store.backgroundUnlockMinutes()
            if (minutes > 0) {
                bgLockMinutes = minutes
                bgHandler.postDelayed(bgLockRunnable, minutes * 60_000L)
            }
        }
    }

    override fun onDestroy() {
        bgHandler.removeCallbacks(bgLockRunnable)
        super.onDestroy()
    }

    companion object {
        const val EXTRA_AUTOFILL_UNLOCK = "vaultbox_autofill_unlock"
    }
}

class VaultBoxApp : android.app.Application() {
    lateinit var store: VaultStore
    override fun onCreate() {
        super.onCreate()
        store = VaultStore(this)
    }
}
