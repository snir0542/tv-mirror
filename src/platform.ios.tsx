import { swift } from 'uni'

swift`
import Foundation
import Darwin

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
`
