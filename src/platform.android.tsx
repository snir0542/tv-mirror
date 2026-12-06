import { kotlin } from 'uni'

kotlin`
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.net.URL

/** Shared code runs on the main thread; I/O runs on threads and posts back here. */
val uniMain: Handler by lazy { Handler(Looper.getMainLooper()) }

fun localIp(): String? {
    val all = try { java.util.Collections.list(NetworkInterface.getNetworkInterfaces()) } catch (e: Exception) { return null }
    var fallback: String? = null
    for (ni in all) {
        if (!ni.isUp || ni.isLoopback) continue
        for (a in java.util.Collections.list(ni.inetAddresses)) {
            if (a !is Inet4Address || a.isLoopbackAddress) continue
            val ip = a.hostAddress ?: continue
            if (ni.name.startsWith("wlan")) return ip
            if (fallback == null && a.isSiteLocalAddress) fallback = ip
        }
    }
    return fallback
}

fun udpSearch(hosts: List<String>, messages: List<String>, seconds: Double, onReply: (String, String) -> Unit, onDone: () -> Unit) {
    Thread {
        try {
            DatagramSocket().use { socket ->
                socket.soTimeout = 100
                // Twice, a little apart: the first packet to a host can be lost while its address resolves.
                for (round in 0 until 2) {
                    for (host in hosts) {
                        val address = InetAddress.getByName(host)
                        for (m in messages) {
                            val bytes = m.toByteArray(Charsets.UTF_8)
                            try { socket.send(DatagramPacket(bytes, bytes.size, address, 1900)) } catch (e: Exception) {}
                        }
                    }
                    if (round == 0) Thread.sleep(300)
                }
                val end = System.currentTimeMillis() + (seconds * 1000).toLong()
                val buf = ByteArray(8192)
                while (System.currentTimeMillis() < end) {
                    val packet = DatagramPacket(buf, buf.size)
                    try {
                        socket.receive(packet)
                    } catch (e: SocketTimeoutException) {
                        continue
                    }
                    val ip = packet.address.hostAddress ?: continue
                    val text = String(packet.data, 0, packet.length, Charsets.UTF_8)
                    uniMain.post { onReply(ip, text) }
                }
            }
        } catch (e: Exception) {
            Log.w("tvmirror", "udpSearch: " + e)
        }
        uniMain.post { onDone() }
    }.start()
}

fun httpGet(url: String, seconds: Double, onDone: (Double, String) -> Unit) {
    Thread {
        var status = 0.0
        var body = ""
        try {
            val c = URL(url).openConnection() as HttpURLConnection
            c.connectTimeout = (seconds * 1000).toInt()
            c.readTimeout = (seconds * 1000).toInt()
            status = c.responseCode.toDouble()
            body = (if (c.responseCode < 400) c.inputStream else c.errorStream)?.use { String(it.readBytes(), Charsets.UTF_8) } ?: ""
            c.disconnect()
        } catch (e: Exception) {
            status = 0.0
        }
        val s = status
        val b = body
        uniMain.post { onDone(s, b) }
    }.start()
}

fun logLine(text: String) {
    Log.i("tvmirror", text)
}
`
