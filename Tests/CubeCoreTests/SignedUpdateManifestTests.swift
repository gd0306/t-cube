import CryptoKit
import CubeCore
import Foundation
import Testing

@Suite("Signed Update Manifest & Ed25519 Verification")
struct SignedUpdateManifestTests {
    private func makeSignedManifest(
        version: String = "0.29.0",
        macURL: String? = nil,
        macSize: Int64 = 8_500_000,
        macSHA: String = String(repeating: "a", count: 64),
        winSize: Int64 = 128_000_000,
        winSHA: String = String(repeating: "b", count: 64),
        signingKey: Curve25519.Signing.PrivateKey = Curve25519.Signing.PrivateKey()
    ) throws -> (data: Data, publicKeyBase64: String) {
        let resolvedMacURL = macURL ?? "https://download.gd306.cn/t-cube/\(version)/T-Cube-\(version)-macos-arm64.dmg"
        let winURL = "https://download.gd306.cn/t-cube/\(version)/T-Cube-\(version)-windows-x64-setup.exe"
        let payloadObj: [String: Any] = [
            "schema": 1,
            "version": version,
            "publishedAt": "2026-12-21T06:00:00Z",
            "assets": [
                "macos": [
                    "name": "T-Cube-\(version)-macos-arm64.dmg",
                    "url": resolvedMacURL,
                    "size": macSize,
                    "sha256": macSHA
                ],
                "windows": [
                    "name": "T-Cube-\(version)-windows-x64-setup.exe",
                    "url": winURL,
                    "size": winSize,
                    "sha256": winSHA
                ]
            ]
        ]
        let payloadData = try JSONSerialization.data(withJSONObject: payloadObj, options: [.sortedKeys, .withoutEscapingSlashes])
        let payloadString = String(decoding: payloadData, as: UTF8.self)
        let signature = try signingKey.signature(for: Data(payloadString.utf8))
        let envelope: [String: Any] = [
            "payload": payloadString,
            "signature": signature.base64EncodedString()
        ]
        let envelopeData = try JSONSerialization.data(withJSONObject: envelope, options: [])
        return (envelopeData, signingKey.publicKey.rawRepresentation.base64EncodedString())
    }

    @Test func pinnedPublicKeyDecodesAsValidEd25519Key() throws {
        let raw = try #require(Data(base64Encoded: SignedUpdateManifest.pinnedPublicKeyBase64))
        #expect(raw.count == 32)
        _ = try Curve25519.Signing.PublicKey(rawRepresentation: raw)
    }

    @Test func validSignedManifestDecodesAndVerifies() throws {
        let (data, pubKey) = try makeSignedManifest(version: "0.29.0")
        let manifest = try SignedUpdateManifest.decodeAndVerify(data, publicKeyBase64: pubKey)
        #expect(manifest.schema == 1)
        #expect(manifest.version == ReleaseVersion("0.29.0"))
        #expect(manifest.macos.name == "T-Cube-0.29.0-macos-arm64.dmg")
        #expect(manifest.windows.name == "T-Cube-0.29.0-windows-x64-setup.exe")
        #expect(manifest.macos.size == 8_500_000)
        #expect(manifest.windows.size == 128_000_000)
    }

    @Test func rejectsTamperedPayloadOrWrongKey() throws {
        let (data, pubKey) = try makeSignedManifest(version: "0.29.0")
        let wrongKey = Curve25519.Signing.PrivateKey().publicKey.rawRepresentation.base64EncodedString()

        #expect(throws: SignedUpdateError.invalidSignature) {
            _ = try SignedUpdateManifest.decodeAndVerify(data, publicKeyBase64: wrongKey)
        }

        let tampered = Data(String(decoding: data, as: UTF8.self).replacingOccurrences(of: "0.29.0", with: "0.29.1").utf8)
        #expect(throws: SignedUpdateError.invalidSignature) {
            _ = try SignedUpdateManifest.decodeAndVerify(tampered, publicKeyBase64: pubKey)
        }
    }

    @Test func rejectsNonCOSDownloadURL() throws {
        let (data, pubKey) = try makeSignedManifest(
            version: "0.29.0",
            macURL: "https://evil.example/t-cube/0.29.0/T-Cube-0.29.0-macos-arm64.dmg"
        )
        #expect {
            _ = try SignedUpdateManifest.decodeAndVerify(data, publicKeyBase64: pubKey)
        } throws: { error in
            if case SignedUpdateError.invalidManifest = error { return true }
            return false
        }
    }

    @Test func verifyFileDigestMatchesExactBytesAndSHA256() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("tcube-digest-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let fileURL = dir.appendingPathComponent("sample.dmg")
        let content = Data("T-Cube signed update payload verification test".utf8)
        try content.write(to: fileURL)
        let digest = SHA256.hash(data: content).map { String(format: "%02x", $0) }.joined()

        try SignedUpdateManifest.verifyFileDigest(at: fileURL, expectedSize: Int64(content.count), expectedSHA256: digest)

        #expect(throws: SignedUpdateError.digestMismatch) {
            try SignedUpdateManifest.verifyFileDigest(at: fileURL, expectedSize: Int64(content.count) + 1, expectedSHA256: digest)
        }
        #expect(throws: SignedUpdateError.digestMismatch) {
            try SignedUpdateManifest.verifyFileDigest(at: fileURL, expectedSize: Int64(content.count), expectedSHA256: String(repeating: "0", count: 64))
        }
    }
}
