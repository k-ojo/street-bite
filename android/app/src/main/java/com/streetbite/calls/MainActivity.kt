package com.streetbite.calls

import android.Manifest
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast

// Where the StreetBite web app runs. Emulator: http://10.0.2.2:5173. Real phone: your computer's address
// (for example http://192.168.1.20:5173) or the deployed https:// address.
private const val BASE_URL = "https://street-bite-iota.vercel.app"

class MainActivity : Activity() {
    private val requestCode = 41
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        createChannel()
        if (intent?.data?.scheme == "streetbite") {
            openOrderPage(intent?.data?.getQueryParameter("phone"))
            return
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 72, 48, 48)
        }
        root.addView(TextView(this).apply {
            text = "StreetBite call helper"
            textSize = 24f
        })
        root.addView(TextView(this).apply {
            text = "This companion detects completed mobile calls and reads the caller's number so the order form is pre-filled. It does not record audio, and it does not store or upload your call history."
            textSize = 16f
            setPadding(0, 24, 0, 24)
        })
        root.addView(Button(this).apply {
            text = "Grant required permissions"
            setOnClickListener { requestNeededPermissions() }
        })
        root.addView(Button(this).apply {
            text = "Open StreetBite staff dashboard"
            setOnClickListener { openOrderPage() }
        })
        root.addView(TextView(this).apply {
            text = "For reliable testing, keep this app installed and allow notifications. Some Android manufacturers restrict background broadcasts."
            textSize = 13f
            setPadding(0, 28, 0, 0)
        })
        setContentView(root)
        requestNeededPermissions()
    }

    private fun requestNeededPermissions() {
        val needed = mutableListOf<String>()
        if (checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) needed.add(Manifest.permission.READ_PHONE_STATE)
        if (checkSelfPermission(Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED) needed.add(Manifest.permission.READ_CALL_LOG)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) needed.add(Manifest.permission.POST_NOTIFICATIONS)
        if (needed.isNotEmpty()) requestPermissions(needed.toTypedArray(), requestCode)
        else Toast.makeText(this, "StreetBite call notifications are enabled.", Toast.LENGTH_SHORT).show()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(PhoneStateReceiver.CHANNEL_ID, "Completed call prompts", NotificationManager.IMPORTANCE_HIGH)
            channel.description = "Ask staff whether a completed call resulted in a restaurant order."
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    private fun openOrderPage(phone: String? = null) {
        val url = Uri.parse("$BASE_URL/").buildUpon().appendQueryParameter("newPhoneOrder", "1").apply { if (!phone.isNullOrBlank()) appendQueryParameter("phone", phone) }.build()
        val browser = Intent(Intent.ACTION_VIEW, url)
        startActivity(browser)
        finish()
    }
}
