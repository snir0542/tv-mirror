import { swift } from 'uni'

swift`
import Foundation
import Darwin
import Network
import QuartzCore

func localIp() -> String? {
    var ifaddr: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return nil }
    defer { freeifaddrs(ifaddr) }
    var fallback: String?
    for ptr in sequence(first: first, next: { $0.pointee.ifa_next }) {
        guard let addr = ptr.pointee.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) else { continue }
        var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        guard getnameinfo(addr, socklen_t(addr.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
        let ip = String(cString: host)
        if ip.hasPrefix("127.") { continue }
        if String(cString: ptr.pointee.ifa_name) == "en0" { return ip }
        if fallback == nil { fallback = ip }
    }
    return fallback
}

private func uniSockaddr(_ ip: String, _ port: UInt16) -> sockaddr_in {
    var a = sockaddr_in()
    a.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    a.sin_family = sa_family_t(AF_INET)
    a.sin_port = port.bigEndian
    _ = inet_pton(AF_INET, ip, &a.sin_addr)
    return a
}

func udpSearch(_ hosts: [String], _ messages: [String], _ seconds: Double,
               _ onReply: @escaping (String, String) -> Void, _ onDone: @escaping () -> Void) {
    DispatchQueue.global(qos: .userInitiated).async {
        let fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard fd >= 0 else { DispatchQueue.main.async { onDone() }; return }
        defer { close(fd) }
        var timeout = timeval(tv_sec: 0, tv_usec: 100_000)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        // Twice, a little apart: the first packet to a host can be lost while its address resolves.
        for round in 0..<2 {
            for host in hosts {
                var to = uniSockaddr(host, 1900)
                for m in messages {
                    let bytes = Array(m.utf8)
                    _ = withUnsafePointer(to: &to) {
                        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                            sendto(fd, bytes, bytes.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                        }
                    }
                }
            }
            if round == 0 { usleep(300_000) }
        }
        let end = Date().addingTimeInterval(seconds)
        var buf = [UInt8](repeating: 0, count: 8192)
        while Date() < end {
            var from = sockaddr_in()
            var len = socklen_t(MemoryLayout<sockaddr_in>.size)
            let n = withUnsafeMutablePointer(to: &from) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { recvfrom(fd, &buf, buf.count, 0, $0, &len) }
            }
            guard n > 0 else { continue }
            var ipBuf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            var a = from.sin_addr
            inet_ntop(AF_INET, &a, &ipBuf, socklen_t(INET_ADDRSTRLEN))
            let ip = String(cString: ipBuf)
            let text = String(decoding: buf[0..<n], as: UTF8.self)
            DispatchQueue.main.async { onReply(ip, text) }
        }
        DispatchQueue.main.async { onDone() }
    }
}

func httpGet(_ url: String, _ seconds: Double, _ onDone: @escaping (Double, String) -> Void) {
    guard let u = URL(string: url) else {
        DispatchQueue.main.async { onDone(0, "") }
        return
    }
    var request = URLRequest(url: u)
    request.timeoutInterval = seconds
    URLSession.shared.dataTask(with: request) { data, response, _ in
        let status = Double((response as? HTTPURLResponse)?.statusCode ?? 0)
        let body = data.map { String(decoding: $0, as: UTF8.self) } ?? ""
        DispatchQueue.main.async { onDone(status, body) }
    }.resume()
}

func logLine(_ text: String) {
    NSLog("[tvmirror] %@", text)
}

// MARK: - TCP (Network.framework). State is touched on the main queue only.


private var uniConns: [Int: NWConnection] = [:]
private var uniBacklog: [Int: Int] = [:]
private var uniAccepted: Set<Int> = []
private var uniNextConn = 1
private var uniListener: NWListener?
private let uniNetQueue = DispatchQueue(label: "tvmirror.net")

private func uniReceive(_ id: Int, _ c: NWConnection, _ onData: @escaping (Double, Bytes) -> Void, _ onClose: @escaping (Double) -> Void) {
    c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isComplete, error in
        DispatchQueue.main.async {
            if let data = data, !data.isEmpty, uniConns[id] != nil { onData(Double(id), Bytes(data)) }
            if isComplete || error != nil {
                if uniConns.removeValue(forKey: id) != nil {
                    uniAccepted.remove(id)
                    uniBacklog[id] = nil
                    c.cancel()
                    onClose(Double(id))
                }
            } else if uniConns[id] != nil {
                uniReceive(id, c, onData, onClose)
            }
        }
    }
}

func tcpListen(_ port: Double, _ onAccept: @escaping (Double) -> Void, _ onData: @escaping (Double, Bytes) -> Void,
               _ onClose: @escaping (Double) -> Void) -> Bool {
    let params = NWParameters.tcp
    params.allowLocalEndpointReuse = true
    guard let p = NWEndpoint.Port(rawValue: UInt16(port)), let listener = try? NWListener(using: params, on: p) else { return false }
    listener.newConnectionHandler = { c in
        DispatchQueue.main.async {
            let id = uniNextConn
            uniNextConn += 1
            uniConns[id] = c
            uniAccepted.insert(id)
            uniBacklog[id] = 0
            c.start(queue: uniNetQueue)
            onAccept(Double(id))
            uniReceive(id, c, onData, onClose)
        }
    }
    listener.start(queue: uniNetQueue)
    uniListener = listener
    return true
}

func stopListening() {
    uniListener?.cancel()
    uniListener = nil
    for id in uniAccepted {
        uniConns[id]?.cancel()
        uniConns[id] = nil
        uniBacklog[id] = nil
    }
    uniAccepted.removeAll()
}

func tcpConnect(_ host: String, _ port: Double, _ seconds: Double, _ onOpen: @escaping (Double) -> Void,
                _ onData: @escaping (Double, Bytes) -> Void, _ onClose: @escaping (Double) -> Void) {
    guard let p = NWEndpoint.Port(rawValue: UInt16(port)) else {
        DispatchQueue.main.async { onOpen(-1) }
        return
    }
    let c = NWConnection(host: NWEndpoint.Host(host), port: p, using: .tcp)
    var done = false
    c.stateUpdateHandler = { state in
        DispatchQueue.main.async {
            switch state {
            case .ready:
                if done { return }
                done = true
                let id = uniNextConn
                uniNextConn += 1
                uniConns[id] = c
                uniBacklog[id] = 0
                onOpen(Double(id))
                uniReceive(id, c, onData, onClose)
            case .failed(_), .waiting(_):
                if !done {
                    done = true
                    c.cancel()
                    onOpen(-1)
                }
            default:
                break
            }
        }
    }
    c.start(queue: uniNetQueue)
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
        if !done {
            done = true
            c.cancel()
            onOpen(-1)
        }
    }
}

func tcpSend(_ conn: Double, _ data: Bytes) {
    let id = Int(conn)
    guard let c = uniConns[id] else { return }
    let n = data.count
    uniBacklog[id, default: 0] += n
    c.send(content: Data(data), completion: .contentProcessed { _ in
        DispatchQueue.main.async {
            if let b = uniBacklog[id] { uniBacklog[id] = b - n }
        }
    })
}

func tcpBacklog(_ conn: Double) -> Double {
    Double(uniBacklog[Int(conn)] ?? 0)
}

func tcpClose(_ conn: Double) {
    let id = Int(conn)
    guard let c = uniConns[id] else { return }
    uniConns[id] = nil
    uniBacklog[id] = nil
    uniAccepted.remove(id)
    c.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in c.cancel() })
}

// MARK: - time and storage

func after(_ seconds: Double, _ run: @escaping () -> Void) {
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { run() }
}

/** The host clock: the clock ReplayKit's sample times and the encoders use. */
func nowSeconds() -> Double {
    CACurrentMediaTime()
}

func loadText(_ key: String) -> String? {
    UserDefaults.standard.string(forKey: "tvmirror." + key)
}

func saveText(_ key: String, _ value: String) {
    UserDefaults.standard.set(value, forKey: "tvmirror." + key)
}

// MARK: - the capture side: the broadcast extension sets these hooks

var uniKeyframeHook: () -> Void = {}
var uniBitrateHook: (Double) -> Void = { _ in }
var uniFinishHook: (String) -> Void = { _ in }

func requestKeyframe() {
    uniKeyframeHook()
}

func setBitrate(_ bitsPerSecond: Double) {
    uniBitrateHook(bitsPerSecond)
}

func finishMirroring(_ message: String) {
    uniFinishHook(message)
}
`
