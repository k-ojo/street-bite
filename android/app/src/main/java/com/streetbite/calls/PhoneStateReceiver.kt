package com.streetbite.calls

import android.Manifest
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.TelephonyManager
import androidx.core.app.NotificationCompat

class PhoneStateReceiver : BroadcastReceiver() {
    companion object {
        const val CHANNEL_ID = "streetbite_completed_calls"
        private const val PREFS = "streetbite_call_state"
        private const val KEY_WAS_ACTIVE = "was_active"
        private const val KEY_LAST_PROMPT = "last_prompt"
        private const val KEY_CALLER = "caller_number"
        private const val NOTIFICATION_ID = 7301
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != TelephonyManager.ACTION_PHONE_STATE_CHANGED) return
        if (context.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) return

        val state = intent.getStringExtra(TelephonyManager.EXTRA_STATE) ?: return
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        when (state) {
            TelephonyManager.EXTRA_STATE_RINGING -> {
                // The number arrives while the phone rings (only if the call-log permission is granted).
                // Some phones send RINGING twice, the first time without a number, so keep any number we get.
                @Suppress("DEPRECATION")
                val number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER)
                prefs.edit().putString(KEY_CALLER, if (number.isNullOrBlank()) prefs.getString(KEY_CALLER, null) else number).apply()
            }
            TelephonyManager.EXTRA_STATE_OFFHOOK -> prefs.edit().putBoolean(KEY_WAS_ACTIVE, true).apply()
            TelephonyManager.EXTRA_STATE_IDLE -> {
                val wasActive = prefs.getBoolean(KEY_WAS_ACTIVE, false)
                val caller = prefs.getString(KEY_CALLER, null)
                prefs.edit().putBoolean(KEY_WAS_ACTIVE, false).remove(KEY_CALLER).apply()
                // Only prompt after a call that reached OFFHOOK, not after a missed ringing call.
                if (wasActive) showOrderPrompt(context, prefs, caller)
            }
        }
    }

    private fun showOrderPrompt(context: Context, prefs: android.content.SharedPreferences, caller: String?) {
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val now = System.currentTimeMillis()
        // Avoid duplicate prompts from multiple IDLE broadcasts within a short interval.
        if (now - prefs.getLong(KEY_LAST_PROMPT, 0L) < 8000L) return
        prefs.edit().putLong(KEY_LAST_PROMPT, now).apply()

        val createIntent = Intent(context, MainActivity::class.java).apply {
            action = "com.streetbite.calls.CREATE_ORDER"
            data = android.net.Uri.parse("streetbite://create-order/${now}").buildUpon().apply { if (!caller.isNullOrBlank()) appendQueryParameter("phone", caller) }.build()
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val createPending = PendingIntent.getActivity(context, 1, createIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val noOrderIntent = Intent(context, NoOrderReceiver::class.java)
        val noOrderPending = PendingIntent.getBroadcast(context, 2, noOrderIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_streetbite)
            .setColor(context.getColor(R.color.red))
            .setContentTitle("Did this call result in an order?")
            .setContentText(if (caller.isNullOrBlank()) "Record the customer's order in StreetBite." else "Call from $caller. Tap Create order to record it.")
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .addAction(android.R.drawable.ic_input_add, "Create order", createPending)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "No order", noOrderPending)
            .build()
        context.getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification)
    }
}
