package com.vaultbox.mobile

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * Local notifications for automatic password updates and login-save results.
 * The "撤销" action routes through VaultUndoReceiver; nothing here touches the network.
 */
object AutofillNotifier {
    const val CHANNEL_ID = "vaultbox_autofill"
    const val NOTIFY_CHANGE_ID = 4701
    const val EXTRA_CHANGE_ID = "changeId"

    enum class Status {
        ALLOWED,
        PERMISSION_DENIED,
        DISABLED,
        CHANNEL_DISABLED,
    }

    private fun ensureChannel(ctx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "自动填充与改密通知",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "自动填充、登录保存与改密后的提示与撤销操作"
        }
        nm.createNotificationChannel(channel)
    }

    /** Runtime POST_NOTIFICATIONS permission (Android 13+ requires it; older versions grant it at install). */
    fun permissionGranted(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return try {
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        } catch (_: Exception) {
            false
        }
    }

    fun globallyEnabled(ctx: Context): Boolean {
        return try {
            NotificationManagerCompat.from(ctx).areNotificationsEnabled()
        } catch (_: Exception) {
            false
        }
    }

    /** True when the user turned off the VaultBox autofill notification channel itself. */
    fun channelBlocked(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
        return try {
            val nm = ctx.getSystemService(NotificationManager::class.java) ?: return false
            val ch = nm.getNotificationChannel(CHANNEL_ID) ?: return false
            ch.importance == NotificationManager.IMPORTANCE_NONE
        } catch (_: Exception) {
            false
        }
    }

    fun notificationStatus(ctx: Context): Status {
        if (!permissionGranted(ctx)) return Status.PERMISSION_DENIED
        if (!globallyEnabled(ctx)) return Status.DISABLED
        if (channelBlocked(ctx)) return Status.CHANNEL_DISABLED
        return Status.ALLOWED
    }

    /** Global notifications + Android 13+ permission + channel not disabled. */
    fun notificationsAllowed(ctx: Context): Boolean = notificationStatus(ctx) == Status.ALLOWED

    private fun post(
        ctx: Context,
        changeId: String,
        headline: String,
        shortText: String,
        bigText: String,
    ): Boolean {
        if (!notificationsAllowed(ctx)) return false
        return try {
            ensureChannel(ctx)
            val openIntent = Intent(ctx, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
            val contentPi = PendingIntent.getActivity(
                ctx,
                2001,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val undoIntent = Intent(ctx, VaultUndoReceiver::class.java).apply {
                action = VaultUndoReceiver.ACTION_UNDO
                putExtra(EXTRA_CHANGE_ID, changeId)
            }
            val undoPi = PendingIntent.getBroadcast(
                ctx,
                3000 + (changeId.hashCode() and 0x0FFF),
                undoIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val n = NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_vaultbox)
                .setContentTitle(headline)
                .setContentText(shortText)
                .setStyle(NotificationCompat.BigTextStyle().bigText(bigText))
                .setContentIntent(contentPi)
                .setAutoCancel(true)
                .addAction(R.drawable.ic_stat_vaultbox, "撤销", undoPi)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setWhen(System.currentTimeMillis())
                .setShowWhen(true)
                .build()
            NotificationManagerCompat.from(ctx).notify(NOTIFY_CHANGE_ID, n)
            true
        } catch (_: SecurityException) {
            false
        } catch (_: Exception) {
            false
        }
    }

    /** Password change detection updated an existing item. Returns true when the system notification was posted. */
    fun showChangeNotification(ctx: Context, changeId: String, title: String): Boolean {
        val safeTitle = title.ifEmpty { "账号" }
        val message = "VaultBox 已把「$safeTitle」的密码更新为新密码，旧密码已存入密码历史"
        return post(
            ctx,
            changeId,
            "VaultBox 已更新密码",
            "「$safeTitle」的密码已更新为新密码，旧密码已存入密码历史",
            message,
        )
    }

    /** Login save updated the password of an existing item. */
    fun showLoginUpdatedNotification(ctx: Context, changeId: String, title: String): Boolean {
        val safeTitle = title.ifEmpty { "账号" }
        val message = "VaultBox 已更新「$safeTitle」的登录密码，旧密码已存入密码历史"
        return post(
            ctx,
            changeId,
            "VaultBox 已更新账号",
            "已更新「$safeTitle」的登录密码，旧密码已存入密码历史",
            message,
        )
    }

    /** Login save created a new item in [categoryName]. */
    fun showLoginCreatedNotification(ctx: Context, changeId: String, title: String, categoryName: String): Boolean {
        val safeTitle = title.ifEmpty { "新账号" }
        val safeCat = categoryName.ifEmpty { "未分类" }
        val message = "已保存新账号「$safeTitle」到「$safeCat」"
        return post(
            ctx,
            changeId,
            "VaultBox 已保存新账号",
            message,
            message,
        )
    }

    fun cancelChangeNotification(ctx: Context) {
        try {
            NotificationManagerCompat.from(ctx).cancel(NOTIFY_CHANGE_ID)
        } catch (_: Exception) {
        }
    }
}
