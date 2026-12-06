package com.tvmirror.uni

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The generated Kotlin must give exactly what the TypeScript gives (test/golden/vectors.json,
 * written by tools/golden.ts) for the same inputs. ios/Tests/GoldenTests.swift checks the Swift.
 */
class GoldenTest {
    private val golden = JSONObject(File("../../test/golden/vectors.json").readText())

    private fun check(name: String, actual: String) = assertEquals(name, golden.getString(name), actual)

    @Test
    fun runtime() {
        check("runtime.u64", hexOf(u64(1099511627781.0)))
        check("runtime.sha1", sha1Base64("dGhlIHNhbXBsZSBub25jZQ==258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
        check("runtime.json", jsonText("{\"a\":{\"b\":[1,{\"c\":\"x\"}]},\"n\":2.5}", "a.b.1.c") + "|" + uniString(jsonNumber("{\"n\":2.5}", "n")!!))
        check("runtime.quote", jsonQuote("a\"b\\c\nשלום"))
    }

    @Test
    fun websocket() {
        check("ws.accept", acceptKey("dGhlIHNhbXBsZSBub25jZQ=="))
        check("ws.frame.masked", hexOf(frame(1.0, utf8("Hello"), bytesOf(listOf(55.0, 250.0, 33.0, 61.0)))))
        check("ws.frame.long", hexOf(sliceBytes(frame(2.0, bytesOf(List(300) { 7.0 }), null), 0.0, 8.0)))
        val f = parseFrame(bytesOf(listOf(129.0, 133.0, 55.0, 250.0, 33.0, 61.0, 127.0, 159.0, 77.0, 81.0, 88.0)))!!
        check("ws.parse", uniString(f.size) + "|" + textOf(f.payload))
    }

    @Test
    fun ssapAndDiscovery() {
        check("ssap.register", registerMessage("abc"))
        check("ssap.open", openUrlMessage("open_1", "http://192.168.1.10:8090/"))
        val r = parseSsap("{\"type\":\"response\",\"id\":\"p\",\"payload\":{\"socketPath\":\"ws://10.0.0.5:3000/x\"}}")
        check("ssap.parse", r.kind + "|" + r.id + "|" + r.socketPath)
        check("disc.search", searchMessage("urn:schemas-upnp-org:device:MediaRenderer:1"))
        check("disc.location", locationOf("HTTP/1.1 200 OK\r\nLocation: http://192.168.1.50:1990/d.xml\r\nST: x\r\n\r\n") ?: "null")
        val tv = parseDescription(
            "<root><device><friendlyName>[LG] webOS TV &amp; Co</friendlyName><manufacturer>LG Electronics.</manufacturer></device></root>",
            "http://192.168.1.50:1990/d.xml",
        )!!
        check("disc.describe", tv.name + "|" + tv.host + "|" + tv.manufacturer)
        val hosts = hostsAround("10.0.0.7")
        check("disc.hosts", uniString(hosts.size.toDouble()) + "|" + hosts[252])
        check("http.head", responseHead(200.0, "OK", "text/html", 12.0))
    }

    @Test
    fun fmp4AndSession() {
        val clip = filler1080()
        val sps = bytesFromBase64(clip.sps)
        val pps = bytesFromBase64(clip.pps)
        val gop = (0 until 3).map { Sample(data = bytesFromBase64(clip.frames[it]), duration = 3000.0, key = it == 0) }
        check("fmp4.videoInit", hexOf(videoInit(sps, pps, 1920.0, 1080.0)))
        check("fmp4.audioInit", hexOf(audioInit(bytesFromBase64(SILENT_AAC_ASC), 2.0, 48000.0)))
        check("fmp4.fragment", hexOf(fragment(7.0, 4294967296.0 + 5.0, gop)))
        check("fmp4.codec", avcCodec(sps))

        val hello = onHello(newSession(1920.0, 1080.0, 0.0), true)
        check(
            "session.hello",
            uniString(hello.actions.size.toDouble()) + "|" + uniString(hello.state.videoPos) + "|" + uniString(hello.state.audioPos) + "|" +
                hello.actions[0].text + "|" + uniString(hexOf(hello.actions[4].data).length.toDouble()),
        )
        val live = onVideo(onGolive(hello.state).state, Frame(data = ascii("frame"), host = 100.0, key = true), sps, pps)
        check("session.live", uniString(live.state.offset) + "|" + uniString(live.actions.size.toDouble()) + "|" + live.actions[0].kind + "|" + uniString(byteLength(live.actions[0].data)))
    }
}
