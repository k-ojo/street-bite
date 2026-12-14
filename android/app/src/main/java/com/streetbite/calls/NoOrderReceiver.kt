package com.streetbite.calls

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.widget.Toast

class NoOrderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        context.getSystemService(NotificationManager::class.java).cancel(7301)
        Toast.makeText(context, "No order recorded.", Toast.LENGTH_SHORT).show()
    }
}
