package com.vaultbox.mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/**
 * Local notifications for automatic password updates. The "撤销" action routes
 * through VaultUndoReceiver; nothing here touches the network.
 */
object AutofillNotifier {
    const val CHANNEL_ID = "vaultbox_autofill"
    const val NOTIFY_CHANGE_ID = 4701
    const val EXTRA_CHANGE_ID = "changeId"

    private fun ensureChannel(ctx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "自动填充与改密通知",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "自动更新密码后的提示与撤销操作"
        }
        nm.createNotificationChannel(channel)
    }

    fun notificationsAllowed(ctx: Context): Boolean {
        return try {
            NotificationManagerCompat.from(ctx).areNotificationsEnabled()
        } catch (_: Exception) {
            false
        }
    }

    fun showChangeNotification(ctx: Context, changeId: String, title: String) {
        if (!notificationsAllowed(ctx)) return
        try {
            ensureChannel(ctx)
            val safeTitle = title.ifEmpty { "账号" }
            val message = "VaultBox 已把「$safeTitle」的密码更新为新密码，旧密码已存入密码历史"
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
                .setContentTitle("VaultBox 已更新密码")
                .setContentText("「$safeTitle」的密码已更新为新密码，旧密码已存入密码历史")
                .setStyle(NotificationCompat.BigTextStyle().bigText(message))
                .setContentIntent(contentPi)
                .setAutoCancel(true)
                .addAction(R.drawable.ic_stat_vaultbox, "撤销", undoPi)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setWhen(System.currentTimeMillis())
                .setShowWhen(true)
                .build()
            NotificationManagerCompat.from(ctx).notify(NOTIFY_CHANGE_ID, n)
        } catch (_: SecurityException) {
        } catch (_: Exception) {
        }
    }

    fun cancelChangeNotification(ctx: Context) {
        try {
            NotificationManagerCompat.from(ctx).cancel(NOTIFY_CHANGE_ID)
        } catch (_: Exception) {
        }
    }
}
