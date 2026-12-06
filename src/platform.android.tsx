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
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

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

// ---------------------------------------------------------------- TCP: a reader thread and an ordered writer per connection

private class UniConn(val socket: Socket) {
    val writer: ExecutorService = Executors.newSingleThreadExecutor()
    val backlog = AtomicLong(0)
}

private val uniConns = ConcurrentHashMap<Int, UniConn>()
private val uniAccepted: MutableSet<Int> = ConcurrentHashMap.newKeySet()
private val uniNextId = AtomicInteger(1)
@Volatile private var uniServer: ServerSocket? = null

private fun uniStartReader(id: Int, c: UniConn, onData: (Double, Bytes) -> Unit, onClose: (Double) -> Unit) {
    Thread {
        val buf = ByteArray(65536)
        try {
            val input = c.socket.getInputStream()
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                val chunk = buf.copyOf(n)
                uniMain.post { if (uniConns.containsKey(id)) onData(id.toDouble(), chunk) }
            }
        } catch (e: Exception) {
        }
        if (uniConns.remove(id) != null) {
            uniAccepted.remove(id)
            c.writer.shutdown()
            try { c.socket.close() } catch (e: Exception) {}
            uniMain.post { onClose(id.toDouble()) }
        }
    }.start()
}

fun tcpListen(port: Double, onAccept: (Double) -> Unit, onData: (Double, Bytes) -> Unit, onClose: (Double) -> Unit): Boolean {
    val server = try {
        ServerSocket().apply {
            reuseAddress = true
            bind(InetSocketAddress(port.toInt()))
        }
    } catch (e: Exception) {
        return false
    }
    uniServer = server
    Thread {
        while (!server.isClosed) {
            val s = try { server.accept() } catch (e: Exception) { break }
            s.tcpNoDelay = true
            val id = uniNextId.getAndIncrement()
            val c = UniConn(s)
            uniConns[id] = c
            uniAccepted.add(id)
            uniMain.post {
                onAccept(id.toDouble())
                uniStartReader(id, c, onData, onClose)
            }
        }
    }.start()
    return true
}

fun stopListening() {
    try { uniServer?.close() } catch (e: Exception) {}
    uniServer = null
    for (id in uniAccepted.toList()) {
        val c = uniConns.remove(id) ?: continue
        c.writer.shutdown()
        try { c.socket.close() } catch (e: Exception) {}
    }
    uniAccepted.clear()
}

fun tcpConnect(host: String, port: Double, seconds: Double, onOpen: (Double) -> Unit, onData: (Double, Bytes) -> Unit, onClose: (Double) -> Unit) {
    Thread {
        val s = Socket()
        try {
            s.connect(InetSocketAddress(host, port.toInt()), (seconds * 1000).toInt())
            s.tcpNoDelay = true
        } catch (e: Exception) {
            try { s.close() } catch (x: Exception) {}
            uniMain.post { onOpen(-1.0) }
            return@Thread
        }
        val id = uniNextId.getAndIncrement()
        val c = UniConn(s)
        uniConns[id] = c
        uniMain.post {
            onOpen(id.toDouble())
            uniStartReader(id, c, onData, onClose)
        }
    }.start()
}

fun tcpSend(conn: Double, data: Bytes) {
    val c = uniConns[conn.toInt()] ?: return
    val n = data.size.toLong()
    c.backlog.addAndGet(n)
    try {
        c.writer.execute {
            try {
                c.socket.getOutputStream().write(data)
            } catch (e: Exception) {
            }
            c.backlog.addAndGet(-n)
        }
    } catch (e: Exception) {
        c.backlog.addAndGet(-n)
    }
}

fun tcpBacklog(conn: Double): Double = (uniConns[conn.toInt()]?.backlog?.get() ?: 0L).toDouble()

fun tcpClose(conn: Double) {
    val id = conn.toInt()
    val c = uniConns.remove(id) ?: return
    uniAccepted.remove(id)
    try {
        c.writer.execute {
            try {
                c.socket.shutdownOutput()
                c.socket.close()
            } catch (e: Exception) {
            }
        }
    } catch (e: Exception) {
    }
    c.writer.shutdown()
}

// ---------------------------------------------------------------- time and storage

fun after(seconds: Double, run: () -> Unit) {
    uniMain.postDelayed({ run() }, (seconds * 1000).toLong())
}

/** System.nanoTime: the clock of MediaCodec's surface timestamps. */
fun nowSeconds(): Double = System.nanoTime() / 1e9

/** Set by the activity and the service, for settings. */
@Volatile var uniContext: android.content.Context? = null

fun loadText(key: String): String? =
    uniContext?.getSharedPreferences("tvmirror", android.content.Context.MODE_PRIVATE)?.getString(key, null)

fun saveText(key: String, value: String) {
    uniContext?.getSharedPreferences("tvmirror", android.content.Context.MODE_PRIVATE)?.edit()?.putString(key, value)?.apply()
}

// ---------------------------------------------------------------- the capture side: the service sets these hooks

var uniKeyframeHook: () -> Unit = {}
var uniBitrateHook: (Double) -> Unit = {}
var uniFinishHook: (String) -> Unit = {}

fun requestKeyframe() {
    uniKeyframeHook()
}

fun setBitrate(bitsPerSecond: Double) {
    uniBitrateHook(bitsPerSecond)
}

fun finishMirroring(message: String) {
    uniFinishHook(message)
}
`
