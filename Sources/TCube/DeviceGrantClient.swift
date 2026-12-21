import CubeCore
import Foundation

/// Abstraction for claiming and acknowledging remotely issued device grants.
protocol DeviceGrantClientProtocol: Sendable {
    func claim(
        deviceID: String,
        appVersion: String?,
        appliedGrantIDs: [String]
    ) async throws -> [RemoteCollectibleGrant]

    func ack(deviceID: String, grantIDs: [String]) async throws
}

enum DeviceGrantClientError: Error, LocalizedError, Equatable {
    case invalidBaseURL(String)
    case httpStatus(Int, String?)
    case invalidResponse

    var errorDescription: String? {
        switch self {
        case .invalidBaseURL(let url):
            "管理接口地址无效：\(url)"
        case .httpStatus(let code, let message):
            if let message, !message.isEmpty {
                "权益同步失败（HTTP \(code)）：\(message)"
            } else {
                "权益同步失败（HTTP \(code)）。"
            }
        case .invalidResponse:
            "权益服务返回了无法解析的数据。"
        }
    }
}

/// HTTPS client targeting the T-Cube device-admin service (`/api/manage`).
struct HTTPDeviceGrantClient: DeviceGrantClientProtocol {
    static let defaultBaseURLString = "https://tcube.gd306.cn/api/manage"
    static let maxAppliedGrantIDsPerClaim = 500
    static let maxAckGrantIDsPerRequest = 200

    private struct ClaimRequest: Encodable {
        let deviceId: String
        let appVersion: String?
        let appliedGrantIds: [String]
    }

    private struct ClaimResponse: Decodable {
        let ok: Bool
        let grants: [RemoteCollectibleGrant]
    }

    private struct AckRequest: Encodable {
        let deviceId: String
        let grantIds: [String]
    }

    private struct ErrorResponse: Decodable {
        let error: String?
        let message: String?
    }

    private let baseURL: URL?
    private let rawBaseURLString: String
    private let session: URLSession

    init(
        baseURLString: String? = ProcessInfo.processInfo.environment["TCUBE_MANAGE_BASE_URL"],
        session: URLSession? = nil
    ) {
        let trimmed = (baseURLString ?? Self.defaultBaseURLString)
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        self.rawBaseURLString = trimmed
        self.baseURL = Self.validatedBaseURL(trimmed)

        if let session {
            self.session = session
        } else {
            let config = URLSessionConfiguration.ephemeral
            config.timeoutIntervalForRequest = 10
            config.timeoutIntervalForResource = 15
            config.requestCachePolicy = .reloadIgnoringLocalCacheData
            config.httpShouldSetCookies = false
            self.session = URLSession(configuration: config)
        }
    }

    func claim(
        deviceID: String,
        appVersion: String?,
        appliedGrantIDs: [String]
    ) async throws -> [RemoteCollectibleGrant] {
        let endpoint = try endpointURL(path: "v1/client/claim")
        let boundedApplied = appliedGrantIDs.count > Self.maxAppliedGrantIDsPerClaim
            ? Array(appliedGrantIDs.suffix(Self.maxAppliedGrantIDsPerClaim))
            : appliedGrantIDs
        let payload = ClaimRequest(
            deviceId: deviceID,
            appVersion: appVersion,
            appliedGrantIds: boundedApplied
        )
        let data = try await postJSON(url: endpoint, body: payload)
        guard let decoded = try? JSONDecoder().decode(ClaimResponse.self, from: data), decoded.ok else {
            throw DeviceGrantClientError.invalidResponse
        }
        return decoded.grants
    }

    func ack(deviceID: String, grantIDs: [String]) async throws {
        guard !grantIDs.isEmpty else { return }
        let endpoint = try endpointURL(path: "v1/client/ack")
        var index = 0
        while index < grantIDs.count {
            let end = min(index + Self.maxAckGrantIDsPerRequest, grantIDs.count)
            let batch = Array(grantIDs[index..<end])
            let payload = AckRequest(deviceId: deviceID, grantIds: batch)
            _ = try await postJSON(url: endpoint, body: payload)
            index = end
        }
    }

    private func endpointURL(path: String) throws -> URL {
        guard let baseURL else {
            throw DeviceGrantClientError.invalidBaseURL(rawBaseURLString)
        }
        return baseURL.appendingPathComponent(path)
    }

    private func postJSON<Body: Encodable>(url: URL, body: Body) async throws -> Data {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = try JSONEncoder().encode(body)

        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw DeviceGrantClientError.invalidResponse
        }
        guard (200..<300).contains(http.statusCode) else {
            let errBody = try? JSONDecoder().decode(ErrorResponse.self, from: data)
            throw DeviceGrantClientError.httpStatus(http.statusCode, errBody?.message ?? errBody?.error)
        }
        return data
    }

    private static func validatedBaseURL(_ raw: String) -> URL? {
        guard let url = URL(string: raw), let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else {
            return nil
        }
        if scheme == "https" {
            return url
        }
        if scheme == "http", host == "127.0.0.1" || host == "localhost" || host == "::1" {
            return url
        }
        return nil
    }
}
