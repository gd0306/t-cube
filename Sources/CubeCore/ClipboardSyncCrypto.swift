import CryptoKit
import Foundation

public struct ClipboardSyncDerivedKeys: Equatable, Sendable {
    public let roomId: String
    public let authToken: String
    public let encKeyData: Data

    public init(roomId: String, authToken: String, encKeyData: Data) {
        self.roomId = roomId
        self.authToken = authToken
        self.encKeyData = encKeyData
    }
}

public struct ClipboardSyncWirePayload: Codable, Equatable, Sendable {
    public static let currentVersion = 1

    public let v: Int
    public let messageId: String
    public let deviceId: String
    public let deviceName: String
    public let text: String
    public let sentAt: Int64

    public init(
        v: Int = ClipboardSyncWirePayload.currentVersion,
        messageId: String,
        deviceId: String,
        deviceName: String,
        text: String,
        sentAt: Int64
    ) {
        self.v = v
        self.messageId = messageId
        self.deviceId = deviceId
        self.deviceName = deviceName
        self.text = text
        self.sentAt = sentAt
    }
}

public enum ClipboardSyncCryptoError: Error, Equatable, LocalizedError, Sendable {
    case invalidSyncKey(String)
    case invalidRelayURL(String)
    case invalidNonce
    case invalidPayload
    case unsupportedPayloadVersion(Int)
    case invalidCiphertext
    case encryptionFailed
    case decryptionFailed

    public var errorDescription: String? {
        switch self {
        case .invalidSyncKey(let detail):
            return "同步密钥无效：\(detail)"
        case .invalidRelayURL(let detail):
            return "中继服务器地址无效：\(detail)"
        case .invalidNonce:
            return "加密随机数长度无效（需要 12 字节）。"
        case .invalidPayload:
            return "剪贴板同步消息载荷无效。"
        case .unsupportedPayloadVersion(let version):
            return "不支持的同步消息版本：\(version)。"
        case .invalidCiphertext:
            return "密文格式无效或已损坏。"
        case .encryptionFailed:
            return "剪贴板内容加密失败。"
        case .decryptionFailed:
            return "无法解密同步消息，请确认两端同步密钥一致。"
        }
    }
}

public enum ClipboardSyncCrypto: Sendable {
    public static let defaultRelayURLString = "https://tcube.gd306.cn/api/clipboard-sync"
    public static let defaultRelayURL = URL(string: defaultRelayURLString)!

    public static let minimumSyncKeyLength = 16
    public static let maximumSyncKeyLength = 128
    public static let nonceByteCount = 12
    public static let gcmTagByteCount = 16

    private static let hkdfSalt = Data("t-cube-clipboard-sync-salt-v1".utf8)
    private static let roomInfo = Data("t-cube-clip-room-v1".utf8)
    private static let encInfo = Data("t-cube-clip-enc-v1".utf8)
    private static let aadPrefix = "t-cube-clip-v1:"
    private static let keyAlphabet = Array("abcdefghijklmnopqrstuvwxyz0123456789")

    /// Generates `tcube-` followed by 4 hyphen-separated groups of 6 lowercase alphanumeric characters.
    public static func generateSyncKey() -> String {
        var rng = SystemRandomNumberGenerator()
        var groups: [String] = []
        groups.reserveCapacity(4)
        for _ in 0..<4 {
            var chars = [Character]()
            chars.reserveCapacity(6)
            for _ in 0..<6 {
                let index = Int.random(in: 0..<keyAlphabet.count, using: &rng)
                chars.append(keyAlphabet[index])
            }
            groups.append(String(chars))
        }
        return "tcube-" + groups.joined(separator: "-")
    }

    public static func validateSyncKey(_ raw: String) throws -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw ClipboardSyncCryptoError.invalidSyncKey("同步密钥不能为空。")
        }
        guard !trimmed.utf8.contains(0), !trimmed.contains(where: \.isNewline) else {
            throw ClipboardSyncCryptoError.invalidSyncKey("同步密钥不能包含换行或控制字符。")
        }
        guard (minimumSyncKeyLength...maximumSyncKeyLength).contains(trimmed.count),
              (minimumSyncKeyLength...maximumSyncKeyLength).contains(trimmed.utf8.count) else {
            throw ClipboardSyncCryptoError.invalidSyncKey("同步密钥长度需在 \(minimumSyncKeyLength)～\(maximumSyncKeyLength) 个字符之间。")
        }
        return trimmed
    }

    public static func deriveKeys(syncKey: String) throws -> ClipboardSyncDerivedKeys {
        let normalizedKey = try validateSyncKey(syncKey)
        let ikm = SymmetricKey(data: Data(normalizedKey.utf8))
        let roomKey = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: ikm,
            salt: hkdfSalt,
            info: roomInfo,
            outputByteCount: 32
        )
        let encKey = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: ikm,
            salt: hkdfSalt,
            info: encInfo,
            outputByteCount: 32
        )

        let roomKeyData = roomKey.withUnsafeBytes { Data($0) }
        let encKeyData = encKey.withUnsafeBytes { Data($0) }

        var idInput = Data("id:".utf8)
        idInput.append(roomKeyData)
        let roomId = lowercaseHex(SHA256.hash(data: idInput))

        var authInput = Data("auth:".utf8)
        authInput.append(roomKeyData)
        let authToken = lowercaseHex(SHA256.hash(data: authInput))

        return ClipboardSyncDerivedKeys(roomId: roomId, authToken: authToken, encKeyData: encKeyData)
    }

    public static func seal(_ payload: ClipboardSyncWirePayload, syncKey: String, nonce: Data? = nil) throws -> String {
        guard payload.v == ClipboardSyncWirePayload.currentVersion else {
            throw ClipboardSyncCryptoError.unsupportedPayloadVersion(payload.v)
        }
        guard !payload.messageId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !payload.deviceId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !payload.deviceName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              ClipboardHistory.accepts(payload.text) else {
            throw ClipboardSyncCryptoError.invalidPayload
        }

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let plaintext = try encoder.encode(payload)
        return try sealPlaintextData(plaintext, syncKey: syncKey, nonce: nonce)
    }

    public static func sealPlaintextData(_ plaintext: Data, syncKey: String, nonce: Data? = nil) throws -> String {
        let derived = try deriveKeys(syncKey: syncKey)
        let gcmNonce: AES.GCM.Nonce
        if let nonce {
            guard nonce.count == nonceByteCount else {
                throw ClipboardSyncCryptoError.invalidNonce
            }
            do {
                gcmNonce = try AES.GCM.Nonce(data: nonce)
            } catch {
                throw ClipboardSyncCryptoError.invalidNonce
            }
        } else {
            gcmNonce = AES.GCM.Nonce()
        }

        let aad = Data((aadPrefix + derived.roomId).utf8)
        let key = SymmetricKey(data: derived.encKeyData)
        let sealedBox: AES.GCM.SealedBox
        do {
            sealedBox = try AES.GCM.seal(plaintext, using: key, nonce: gcmNonce, authenticating: aad)
        } catch {
            throw ClipboardSyncCryptoError.encryptionFailed
        }
        guard let combined = sealedBox.combined else {
            throw ClipboardSyncCryptoError.encryptionFailed
        }
        return combined.base64EncodedString()
    }

    public static func open(ciphertextBase64: String, syncKey: String) throws -> ClipboardSyncWirePayload {
        let derived = try deriveKeys(syncKey: syncKey)
        let trimmedBase64 = ciphertextBase64.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedBase64.isEmpty,
              let combined = Data(base64Encoded: trimmedBase64),
              combined.count >= nonceByteCount + gcmTagByteCount else {
            throw ClipboardSyncCryptoError.invalidCiphertext
        }

        let sealedBox: AES.GCM.SealedBox
        do {
            sealedBox = try AES.GCM.SealedBox(combined: combined)
        } catch {
            throw ClipboardSyncCryptoError.invalidCiphertext
        }

        let aad = Data((aadPrefix + derived.roomId).utf8)
        let key = SymmetricKey(data: derived.encKeyData)
        let plaintext: Data
        do {
            plaintext = try AES.GCM.open(sealedBox, using: key, authenticating: aad)
        } catch {
            throw ClipboardSyncCryptoError.decryptionFailed
        }

        let payload: ClipboardSyncWirePayload
        do {
            payload = try JSONDecoder().decode(ClipboardSyncWirePayload.self, from: plaintext)
        } catch {
            throw ClipboardSyncCryptoError.invalidPayload
        }

        guard payload.v == ClipboardSyncWirePayload.currentVersion else {
            throw ClipboardSyncCryptoError.unsupportedPayloadVersion(payload.v)
        }
        guard !payload.messageId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !payload.deviceId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !payload.deviceName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              ClipboardHistory.accepts(payload.text) else {
            throw ClipboardSyncCryptoError.invalidPayload
        }
        return payload
    }

    public static func validateRelayURL(_ raw: String) throws -> URL {
        var cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while cleaned.hasSuffix("/") {
            cleaned.removeLast()
        }
        guard !cleaned.isEmpty,
              !cleaned.contains(where: \.isWhitespace),
              !cleaned.contains("?"),
              !cleaned.contains("#"),
              let components = URLComponents(string: cleaned),
              let scheme = components.scheme?.lowercased(),
              let host = components.host, !host.isEmpty,
              !host.contains(where: \.isWhitespace),
              components.user == nil, components.password == nil,
              components.percentEncodedUser == nil, components.percentEncodedPassword == nil,
              components.query == nil, components.percentEncodedQuery == nil,
              components.fragment == nil, components.percentEncodedFragment == nil else {
            throw ClipboardSyncCryptoError.invalidRelayURL("请填写有效的 HTTPS 地址（或本机 http://127.0.0.1 / http://localhost 地址）。")
        }

        if let port = components.port, !(1...65535).contains(port) {
            throw ClipboardSyncCryptoError.invalidRelayURL("端口号无效。")
        }

        if scheme == "https" {
            // Allowed for all hosts
        } else if scheme == "http" {
            guard isLoopbackHost(host) else {
                throw ClipboardSyncCryptoError.invalidRelayURL("为保护同步连接安全，非本机地址必须使用 HTTPS。")
            }
        } else {
            throw ClipboardSyncCryptoError.invalidRelayURL("仅支持 HTTPS 或本机 HTTP 地址。")
        }

        guard let url = components.url else {
            throw ClipboardSyncCryptoError.invalidRelayURL("无法解析中继服务器地址。")
        }
        return url
    }

    public static func isLoopbackHost(_ host: String) -> Bool {
        let lower = host.lowercased()
        return lower == "localhost" || lower == "127.0.0.1" || lower == "::1" || lower == "[::1]"
    }

    private static func lowercaseHex(_ digest: SHA256.Digest) -> String {
        digest.map { String(format: "%02x", $0) }.joined()
    }
}
