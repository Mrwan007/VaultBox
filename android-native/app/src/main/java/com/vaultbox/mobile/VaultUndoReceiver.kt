package com.vaultbox.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.widget.Toast

/** Handles the notification "撤销" action for an automatic password update. */
class VaultUndoReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_UNDO) return
        val changeId = intent.getStringExtra(AutofillNotifier.EXTRA_CHANGE_ID) ?: return
        val app = context.applicationContext as? VaultBoxApp ?: return
        val store = app.store
        val res = store.undoAutoChange(changeId)
        AutofillNotifier.cancelChangeNotification(context)
        val text = res.message.ifEmpty { if (res.ok) "已撤销自动更新" else "撤销失败" }
        try {
            Toast.makeText(context, text, Toast.LENGTH_LONG).show()
        } catch (_: Exception) {
        }
    }

    companion object {
        const val ACTION_UNDO = "com.vaultbox.mobile.action.UNDO_AUTOFILL_CHANGE"
    }
}
