import Foundation
import XCTest
@testable import TVMirrorLogic

/// The generated Swift must give exactly what the TypeScript gives (test/golden/vectors.json,
/// written by tools/golden.ts) for the same inputs. android/app/src/test checks the Kotlin.
final class GoldenTests: XCTestCase {
    private var golden: [String: String] = [:]

    override func setUpWithError() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: root.appendingPathComponent("test/golden/vectors.json"))
        golden = try JSONSerialization.jsonObject(with: data) as? [String: String] ?? [:]
    }

    private func check(_ name: String, _ actual: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(golden[name], actual, name, file: file, line: line)
    }

    func testRuntime() {
        check("runtime.u64", hexOf(u64(1099511627781)))
        check("runtime.sha1", sha1Base64("dGhlIHNhbXBsZSBub25jZQ==258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
        check("runtime.json", (jsonText("{\"a\":{\"b\":[1,{\"c\":\"x\"}]},\"n\":2.5}", "a.b.1.c") ?? "") + "|" + uniString(jsonNumber("{\"n\":2.5}", "n")!))
        check("runtime.quote", jsonQuote("a\"b\\c\nשלום"))
    }

    func testWebSocket() {
        check("ws.accept", acceptKey("dGhlIHNhbXBsZSBub25jZQ=="))
        check("ws.frame.masked", hexOf(frame(1, utf8("Hello"), bytesOf([55, 250, 33, 61]))))
        check("ws.frame.long", hexOf(sliceBytes(frame(2, bytesOf(Array(repeating: 7, count: 300)), nil), 0, 8)))
        let f = parseFrame(bytesOf([129, 133, 55, 250, 33, 61, 127, 159, 77, 81, 88]))!
        check("ws.parse", uniString(f.size) + "|" + textOf(f.payload))
    }

    func testSsapAndDiscovery() {
        check("ssap.register", registerMessage("abc"))
        check("ssap.open", openUrlMessage("open_1", "http://192.168.1.10:8090/"))
        let r = parseSsap("{\"type\":\"response\",\"id\":\"p\",\"payload\":{\"socketPath\":\"ws://10.0.0.5:3000/x\"}}")
        check("ssap.parse", r.kind + "|" + r.id + "|" + r.socketPath)
        check("disc.search", searchMessage("urn:schemas-upnp-org:device:MediaRenderer:1"))
        check("disc.location", locationOf("HTTP/1.1 200 OK\r\nLocation: http://192.168.1.50:1990/d.xml\r\nST: x\r\n\r\n") ?? "null")
        let tv = parseDescription(
            "<root><device><friendlyName>[LG] webOS TV &amp; Co</friendlyName><manufacturer>LG Electronics.</manufacturer></device></root>",
            "http://192.168.1.50:1990/d.xml")!
        check("disc.describe", tv.name + "|" + tv.host + "|" + tv.manufacturer)
        let hosts = hostsAround("10.0.0.7")
        check("disc.hosts", uniString(Double(hosts.count)) + "|" + hosts[252])
        check("http.head", responseHead(200, "OK", "text/html", 12))
    }

    func testFmp4AndSession() {
        let clip = filler1080()
        let sps = bytesFromBase64(clip.sps)
        let pps = bytesFromBase64(clip.pps)
        let gop = (0..<3).map { Sample(data: bytesFromBase64(clip.frames[$0]), duration: 3000, key: $0 == 0) }
        check("fmp4.videoInit", hexOf(videoInit(sps, pps, 1920, 1080)))
        check("fmp4.audioInit", hexOf(audioInit(bytesFromBase64(SILENT_AAC_ASC), 2, 48000)))
        check("fmp4.fragment", hexOf(fragment(7, 4294967296 + 5, gop)))
        check("fmp4.codec", avcCodec(sps))

        let hello = onHello(newSession(1920, 1080, 0), true)
        check("session.hello", uniString(Double(hello.actions.count)) + "|" + uniString(hello.state.videoPos) + "|" +
            uniString(hello.state.audioPos) + "|" + hello.actions[0].text + "|" + uniString(Double(hexOf(hello.actions[4].data).count)))
        let live = onVideo(onGolive(hello.state).state, Frame(data: ascii("frame"), host: 100, key: true), sps, pps)
        check("session.live", uniString(live.state.offset) + "|" + uniString(Double(live.actions.count)) + "|" +
            live.actions[0].kind + "|" + uniString(byteLength(live.actions[0].data)))
    }
}
