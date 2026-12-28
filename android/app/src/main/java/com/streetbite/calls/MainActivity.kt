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
import android.view.View
import android.widget.Button
import android.widget.TextView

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
        setContentView(R.layout.activity_main)
        findViewById<Button>(R.id.btn_allow).setOnClickListener { requestNeededPermissions() }
        findViewById<Button>(R.id.btn_dashboard).setOnClickListener { openOrderPage() }
        findViewById<Button>(R.id.btn_settings).setOnClickListener {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        }
        findViewById<TextView>(R.id.server).text = "Connected to " + (Uri.parse(BASE_URL).host ?: BASE_URL)
        refreshStatus()
        if (!allGranted()) requestNeededPermissions()
    }

    // Come back from the permission dialog or the phone's settings: show what is allowed now.
    override fun onResume() {
        super.onResume()
        if (findViewById<View>(R.id.headline) != null) refreshStatus()
    }

    private fun isGranted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
    private fun notificationsOn() = getSystemService(NotificationManager::class.java).areNotificationsEnabled()
    private fun allGranted() = isGranted(Manifest.permission.READ_PHONE_STATE) && isGranted(Manifest.permission.READ_CALL_LOG) && notificationsOn()

    private fun refreshStatus() {
        showStamp(R.id.stamp_phone, isGranted(Manifest.permission.READ_PHONE_STATE))
        showStamp(R.id.stamp_number, isGranted(Manifest.permission.READ_CALL_LOG))
        showStamp(R.id.stamp_notify, notificationsOn())
        val ready = allGranted()
        findViewById<TextView>(R.id.headline).text = if (ready) "Ready for calls" else "Almost set up"
        findViewById<TextView>(R.id.subhead).text = if (ready) "After each call you will be asked if it was an order." else "Allow these so this phone can ask about orders after calls."
        findViewById<Button>(R.id.btn_allow).visibility = if (ready) View.GONE else View.VISIBLE
    }

    // A small rubber stamp: ink when allowed, red and slightly crooked when something is still missing.
    private fun showStamp(id: Int, ok: Boolean) {
        findViewById<TextView>(id).apply {
            text = if (ok) "ALLOWED" else "NOT YET"
            setBackgroundResource(if (ok) R.drawable.stamp_ok else R.drawable.stamp_warn)
            setTextColor(getColor(if (ok) R.color.ink else R.color.red))
            rotation = if (ok) 0f else -2f
        }
    }

    private fun requestNeededPermissions() {
        val needed = mutableListOf<String>()
        if (checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) needed.add(Manifest.permission.READ_PHONE_STATE)
        if (checkSelfPermission(Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED) needed.add(Manifest.permission.READ_CALL_LOG)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) needed.add(Manifest.permission.POST_NOTIFICATIONS)
        if (needed.isNotEmpty()) requestPermissions(needed.toTypedArray(), requestCode)
        else refreshStatus()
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
