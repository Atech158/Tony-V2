// Internal Unix transport for the upstream OpenSkydiveClient session.
import Foundation
import Network
import OpenSkydiveCore

public final class BrainConnection {
    public let url: URL
    public var onEvent: ((Envelope) -> Void)?
    public var onMedia: ((MediaFrame) -> Void)?
    public var onOpen: (() -> Void)?
    public var onClose: ((String) -> Void)?
    public private(set) var isOpen = false
    public private(set) var sentFrames = 0
    public private(set) var sentEvents = 0
    var sentTap: ((Envelope) -> Void)?
    private var connection: NWConnection?

    public init(url: URL) { self.url = url }

    public func connect() {
        guard url.isFileURL else { onClose?("The embedded engine requires a Unix socket."); return }
        close()
        let channel = NWConnection(to: .unix(path: url.path), using: .tcp)
        connection = channel
        channel.stateUpdateHandler = { [weak self, weak channel] state in
            guard let self, let channel, self.connection === channel else { return }
            switch state {
            case .ready:
                self.isOpen = true
                self.onOpen?()
                self.receiveHeader(channel)
            case .failed(let error): self.closed(error.localizedDescription)
            case .cancelled: self.closed("Connection cancelled")
            default: break
            }
        }
        channel.start(queue: .main)
    }

    public func close() {
        let previous = connection
        connection = nil
        isOpen = false
        previous?.cancel()
    }

    public func send(_ envelope: Envelope) {
        guard let text = try? envelope.encoded() else { return }
        sentEvents += 1
        sentTap?(envelope)
        write(type: 0, data: Data(text.utf8))
    }

    public func send(media: MediaFrame) {
        sentFrames += 1
        write(type: 1, data: media.encoded())
    }

    private func write(type: UInt8, data: Data) {
        guard let channel = connection, isOpen, data.count < (16 << 20) else { return }
        var length = UInt32(data.count + 1).bigEndian
        var frame = withUnsafeBytes(of: &length) { Data($0) }
        frame.append(type)
        frame.append(data)
        channel.send(content: frame, completion: .contentProcessed { [weak self, weak channel] error in
            if let error, let self, let channel, self.connection === channel { self.closed(error.localizedDescription) }
        })
    }

    private func receiveHeader(_ channel: NWConnection) {
        read(channel, count: 4) { [weak self] header in
            guard let self else { return }
            let length = header.reduce(0) { ($0 << 8) | Int($1) }
            guard length > 0, length <= (16 << 20) else { self.closed("Invalid frame length"); return }
            self.read(channel, count: length) { [weak self] frame in
                guard let self else { return }
                switch frame[frame.startIndex] {
                case 0:
                    if let envelope = try? Envelope.decode(String(decoding: frame.dropFirst(), as: UTF8.self)) {
                        self.onEvent?(envelope)
                    }
                case 1:
                    if let media = try? MediaFrame.decode(Data(frame.dropFirst())) { self.onMedia?(media) }
                default: self.closed("Invalid frame type"); return
                }
                if self.connection === channel { self.receiveHeader(channel) }
            }
        }
    }

    private func read(_ channel: NWConnection, count: Int, receive: @escaping (Data) -> Void) {
        channel.receive(minimumIncompleteLength: count, maximumLength: count) { [weak self] data, _, _, error in
            guard let self, self.connection === channel else { return }
            guard error == nil, let data, data.count == count else {
                self.closed(error?.localizedDescription ?? "Embedded engine disconnected")
                return
            }
            receive(data)
        }
    }

    private func closed(_ reason: String) {
        close()
        onClose?(reason)
    }
}
