import CryptoKit
import Foundation

/// Verified installer metadata for one platform inside `update-manifest.json`.
public struct SignedUpdatePlatformAsset: Codable, Equatable, Sendable {
    public let name: String
    public let url: URL
    public let size: Int64
    public let sha256: String

    public init(name: String, url: URL, size: Int64, sha256: String) {
        self.name = name
        self.url = url
        self.size = size
        self.sha256 = sha256
    }
}

/// Signed release manifest fetched from Tencent COS and verified with the pinned Ed25519 public key.
public struct SignedUpdateManifest: Equatable, Sendable {
    public static let manifestURL = URL(string: "https://download.gd306.cn/t-cube/update-manifest.json")!
    public static let downloadBaseURLString = "https://download.gd306.cn/t-cube/"
    public static let officialWebsiteURL = URL(string: "https://tcube.gd306.cn/")!
    /// 32-byte raw Ed25519 public key (base64). Corresponding private key lives only in maintainer Keychain.
    public static let pinnedPublicKeyBase64 = "W+EIv5ibxd6M1kFf9aQ+AxcyHX5gbfBSGiPrvahFjfM="
    public static let maximumManifestBytes = 256 * 1024
    public static let maximumMacOSAssetBytes: Int64 = 250 * 1024 * 1024
    public static let maximumWindowsAssetBytes: Int64 = 500 * 1024 * 1024

    public let schema: Int
    public let version: ReleaseVersion
    public let publishedAt: String
    public let macos: SignedUpdatePlatformAsset
    public let windows: SignedUpdatePlatformAsset

    public init(
        schema: Int,
        version: ReleaseVersion,
        publishedAt: String,
        macos: SignedUpdatePlatformAsset,
        windows: SignedUpdatePlatformAsset
    ) {
        self.schema = schema
        self.version = version
        self.publishedAt = publishedAt
        self.macos = macos
        self.windows = windows
    }

    private struct Envelope: Decodable {
        let payload: String
        let signature: String
    }

    private struct RawAsset: Decodable {
        let name: String
        let url: String
        let size: Int64
        let sha256: String
    }

    private struct RawAssets: Decodable {
        let macos: RawAsset
        let windows: RawAsset
    }

    private struct RawPayload: Decodable {
        let schema: Int
        let version: String
        let publishedAt: String?
        let assets: RawAssets
    }

    /// Decodes `update-manifest.json`, verifies its Ed25519 signature against the pinned public key,
    /// and validates all download URLs, sizes, and SHA-256 formats.
    public static func decodeAndVerify(
        _ data: Data,
        publicKeyBase64: String = pinnedPublicKeyBase64,
        allowedDownloadBaseURL: String = downloadBaseURLString
    ) throws -> SignedUpdateManifest {
        guard data.count <= maximumManifestBytes else {
            throw SignedUpdateError.invalidManifest("更新清单体积超出安全上限。")
        }
        guard let pubData = Data(base64Encoded: publicKeyBase64),
              let publicKey = try? Curve25519.Signing.PublicKey(rawRepresentation: pubData) else {
            throw SignedUpdateError.invalidPublicKey
        }
        let envelope: Envelope
        do {
            envelope = try JSONDecoder().decode(Envelope.self, from: data)
        } catch {
            throw SignedUpdateError.invalidManifest("更新清单格式无效。")
        }
        guard let sigData = Data(base64Encoded: envelope.signature), sigData.count == 64 else {
            throw SignedUpdateError.invalidSignature
        }
        let payloadBytes = Data(envelope.payload.utf8)
        guard publicKey.isValidSignature(sigData, for: payloadBytes) else {
            throw SignedUpdateError.invalidSignature
        }

        let raw: RawPayload
        do {
            raw = try JSONDecoder().decode(RawPayload.self, from: payloadBytes)
        } catch {
            throw SignedUpdateError.invalidManifest("更新清单内容无法解析。")
        }
        guard raw.schema == 1, let version = ReleaseVersion(raw.version), raw.version == version.description else {
            throw SignedUpdateError.invalidManifest("更新清单版本或结构不受支持。")
        }

        let normalizedBase = allowedDownloadBaseURL.hasSuffix("/") ? allowedDownloadBaseURL : allowedDownloadBaseURL + "/"
        let macos = try validateAsset(
            raw.assets.macos,
            expectedName: "T-Cube-\(version.description)-macos-arm64.dmg",
            version: version.description,
            allowedBase: normalizedBase,
            maxBytes: maximumMacOSAssetBytes
        )
        let windows = try validateAsset(
            raw.assets.windows,
            expectedName: "T-Cube-\(version.description)-windows-x64-setup.exe",
            version: version.description,
            allowedBase: normalizedBase,
            maxBytes: maximumWindowsAssetBytes
        )
        return SignedUpdateManifest(
            schema: raw.schema,
            version: version,
            publishedAt: raw.publishedAt ?? "",
            macos: macos,
            windows: windows
        )
    }

    private static func validateAsset(
        _ raw: RawAsset,
        expectedName: String,
        version: String,
        allowedBase: String,
        maxBytes: Int64
    ) throws -> SignedUpdatePlatformAsset {
        let expectedURLString = "\(allowedBase)\(version)/\(expectedName)"
        guard raw.name == expectedName,
              raw.url == expectedURLString,
              let url = URL(string: raw.url),
              raw.size > 0, raw.size <= maxBytes,
              isValidSHA256(raw.sha256) else {
            throw SignedUpdateError.invalidManifest("更新包元数据校验失败（\(expectedName)）。")
        }
        return SignedUpdatePlatformAsset(name: raw.name, url: url, size: raw.size, sha256: raw.sha256)
    }

    public static func isValidSHA256(_ value: String) -> Bool {
        guard value.utf8.count == 64 else { return false }
        return value.utf8.allSatisfy { byte in
            (48...57).contains(byte) || (97...102).contains(byte)
        }
    }

    /// Streams a downloaded file in 1 MiB chunks to verify exact byte length and SHA-256 digest.
    public static func verifyFileDigest(at fileURL: URL, expectedSize: Int64, expectedSHA256: String) throws {
        guard isValidSHA256(expectedSHA256) else {
            throw SignedUpdateError.digestMismatch
        }
        let handle = try FileHandle(forReadingFrom: fileURL)
        defer { try? handle.close() }
        var hasher = SHA256()
        var total: Int64 = 0
        while true {
            let chunk = try handle.read(upToCount: 1024 * 1024) ?? Data()
            if chunk.isEmpty { break }
            total += Int64(chunk.count)
            if total > expectedSize {
                throw SignedUpdateError.digestMismatch
            }
            hasher.update(data: chunk)
        }
        guard total == expectedSize else {
            throw SignedUpdateError.digestMismatch
        }
        let actual = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        guard actual == expectedSHA256 else {
            throw SignedUpdateError.digestMismatch
        }
    }
}

public enum SignedUpdateError: Error, LocalizedError, Equatable, Sendable {
    case invalidPublicKey
    case invalidManifest(String)
    case invalidSignature
    case digestMismatch
    case networkUnavailable(String)
    case installFailed(String)

    public var errorDescription: String? {
        switch self {
        case .invalidPublicKey:
            "内置更新验证公钥无效。"
        case .invalidManifest(let detail):
            detail
        case .invalidSignature:
            "更新清单 Ed25519 签名验证失败，已拒绝本次更新。"
        case .digestMismatch:
            "下载的安装包校验失败（SHA-256 不匹配），已丢弃。"
        case .networkUnavailable(let detail):
            detail
        case .installFailed(let detail):
            detail
        }
    }
}
