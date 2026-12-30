import Foundation

struct ClipboardSyncHealthResponse: Codable, Equatable, Sendable {
    let ok: Bool
    let version: Int
}

struct ClipboardSyncPushRequest: Codable, Equatable, Sendable {
    let messageId: String
    let ciphertext: String
}

struct ClipboardSyncPushResponse: Codable, Equatable, Sendable {
    let ok: Bool
    let seq: Int
    let epoch: String
    let serverTime: Int64
}

struct ClipboardSyncPollItem: Codable, Equatable, Sendable {
    let seq: Int
    let messageId: String
    let ciphertext: String
    let createdAt: Int64
}

struct ClipboardSyncPollResponse: Codable, Equatable, Sendable {
    let ok: Bool
    let epoch: String
    let reset: Bool
    let latestSeq: Int
    let items: [ClipboardSyncPollItem]
}

private struct ClipboardSyncServerErrorBody: Decodable {
    let ok: Bool?
    let error: String?
}

enum ClipboardSyncError: Error, Equatable, LocalizedError, Sendable {
    case notEnabled
    case missingSyncKey
    case sensitiveConfirmRequired
    case invalidText
    case invalidServerURL(String)
    case unauthorized
    case rateLimited(retryAfterSeconds: Int?)
    case payloadTooLarge
    case badRequest(String?)
    case serverError(statusCode: Int, code: String?)
    case invalidResponse(String)
    case timeout
    case networkUnavailable
    case cancelled

    var isTransientRetryable: Bool {
        switch self {
        case .rateLimited, .timeout, .networkUnavailable, .invalidResponse:
            return true
        case .serverError(let statusCode, _):
            return (500...599).contains(statusCode)
        case .notEnabled, .missingSyncKey, .sensitiveConfirmRequired, .invalidText,
             .invalidServerURL, .unauthorized, .payloadTooLarge, .badRequest, .cancelled:
            return false
        }
    }

    var errorDescription: String? {
        switch self {
        case .notEnabled:
            return "跨设备剪贴板同步尚未启用。"
        case .missingSyncKey:
            return "尚未配置同步密钥。"
        case .sensitiveConfirmRequired:
            return "检测到疑似敏感凭证或私钥，需要确认后再手动发送。"
        case .invalidText:
            return "剪贴板文本为空、包含无效字符或超过 64 KiB 同步上限。"
        case .invalidServerURL(let detail):
            return detail
        case .unauthorized:
            return "同步密钥认证失败（HTTP 403），请确认各设备同步密钥一致。"
        case .rateLimited(let retryAfterSeconds):
            if let retryAfterSeconds {
                return "同步请求过于频繁（HTTP 429），将在 \(retryAfterSeconds) 秒后重试。"
            }
            return "同步请求过于频繁（HTTP 429），正在自动退避重试。"
        case .payloadTooLarge:
            return "同步内容体积超出中继限制（HTTP 413）。"
        case .badRequest(let code):
            if let code, !code.isEmpty {
                return "中继拒绝了本次请求（\(code)）。"
            }
            return "中继请求参数无效（HTTP 400）。"
        case .serverError(let statusCode, let code):
            if let code, !code.isEmpty {
                return "中继服务异常（HTTP \(statusCode)：\(code)）。"
            }
            return "中继服务异常（HTTP \(statusCode)）。"
        case .invalidResponse(let detail):
            return detail
        case .timeout:
            return "连接同步中继超时。"
        case .networkUnavailable:
            return "无法连接到同步中继，请检查网络或中继地址。"
        case .cancelled:
            return "同步操作已取消。"
        }
    }
}

protocol ClipboardSyncTransport: Sendable {
    func health(baseURL: URL) async throws -> ClipboardSyncHealthResponse
    func push(
        baseURL: URL,
        roomId: String,
        authToken: String,
        messageId: String,
        ciphertext: String
    ) async throws -> ClipboardSyncPushResponse
    func poll(
        baseURL: URL,
        roomId: String,
        authToken: String,
        since: Int?,
        epoch: String?,
        waitSeconds: Int
    ) async throws -> ClipboardSyncPollResponse
}

/// Ephemeral URLSession client for the blind E2EE clipboard relay.
/// Rejects redirects, cookies, caching, and shared credential storage.
final class URLSessionClipboardSyncTransport: ClipboardSyncTransport, @unchecked Sendable {
    private static let maximumResponseBytes = 4 * 1024 * 1024
    private static let standardRequestTimeoutSeconds: TimeInterval = 15

    private final class RejectRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }

    private let session: URLSession

    init(configuration: URLSessionConfiguration = .ephemeral) {
        let settings = configuration.copy() as! URLSessionConfiguration
        settings.httpAdditionalHeaders = nil
        settings.httpCookieAcceptPolicy = .never
        settings.httpCookieStorage = nil
        settings.urlCredentialStorage = nil
        settings.httpShouldSetCookies = false
        settings.requestCachePolicy = .reloadIgnoringLocalCacheData
        settings.timeoutIntervalForRequest = 45
        settings.timeoutIntervalForResource = 60
        settings.waitsForConnectivity = false
        session = URLSession(configuration: settings, delegate: RejectRedirects(), delegateQueue: nil)
    }

    deinit {
        session.invalidateAndCancel()
    }

    func health(baseURL: URL) async throws -> ClipboardSyncHealthResponse {
        let url = endpointURL(baseURL: baseURL, leaf: "health")
        var request = URLRequest(url: url, timeoutInterval: Self.standardRequestTimeoutSeconds)
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let response: ClipboardSyncHealthResponse = try await performRequest(request, as: ClipboardSyncHealthResponse.self)
        guard response.ok, response.version == 1 else {
            throw ClipboardSyncError.invalidResponse("同步中继健康检查返回异常。")
        }
        return response
    }

    func push(
        baseURL: URL,
        roomId: String,
        authToken: String,
        messageId: String,
        ciphertext: String
    ) async throws -> ClipboardSyncPushResponse {
        let url = endpointURL(baseURL: baseURL, leaf: "push")
        var request = URLRequest(url: url, timeoutInterval: Self.standardRequestTimeoutSeconds)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(roomId, forHTTPHeaderField: "X-TCube-Sync-Room")
        request.setValue(authToken, forHTTPHeaderField: "X-TCube-Sync-Auth")
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        request.httpBody = try encoder.encode(ClipboardSyncPushRequest(messageId: messageId, ciphertext: ciphertext))
        let response: ClipboardSyncPushResponse = try await performRequest(request, as: ClipboardSyncPushResponse.self)
        guard response.ok else {
            throw ClipboardSyncError.invalidResponse("同步中继推送返回异常。")
        }
        return response
    }

    func poll(
        baseURL: URL,
        roomId: String,
        authToken: String,
        since: Int?,
        epoch: String?,
        waitSeconds: Int
    ) async throws -> ClipboardSyncPollResponse {
        let clampedWait = max(0, min(25, waitSeconds))
        let basePollURL = endpointURL(baseURL: baseURL, leaf: "poll")
        guard var components = URLComponents(url: basePollURL, resolvingAgainstBaseURL: false) else {
            throw ClipboardSyncError.invalidServerURL("无法构造同步轮询地址。")
        }
        var queryItems = [
            URLQueryItem(name: "since", value: since.map(String.init) ?? "latest")
        ]
        if let epoch, !epoch.isEmpty {
            queryItems.append(URLQueryItem(name: "epoch", value: epoch))
        }
        queryItems.append(URLQueryItem(name: "wait", value: String(clampedWait)))
        components.queryItems = queryItems
        guard let pollURL = components.url else {
            throw ClipboardSyncError.invalidServerURL("无法构造同步轮询地址。")
        }

        let timeout = TimeInterval(max(15, clampedWait + 15))
        var request = URLRequest(url: pollURL, timeoutInterval: timeout)
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(roomId, forHTTPHeaderField: "X-TCube-Sync-Room")
        request.setValue(authToken, forHTTPHeaderField: "X-TCube-Sync-Auth")
        let response: ClipboardSyncPollResponse = try await performRequest(request, as: ClipboardSyncPollResponse.self)
        guard response.ok else {
            throw ClipboardSyncError.invalidResponse("同步中继轮询返回异常。")
        }
        return response
    }

    private func endpointURL(baseURL: URL, leaf: String) -> URL {
        baseURL
            .appendingPathComponent("v1", isDirectory: true)
            .appendingPathComponent(leaf, isDirectory: false)
    }

    private func performRequest<Response: Decodable>(_ request: URLRequest, as type: Response.Type) async throws -> Response {
        do {
            let (bytes, response) = try await session.bytes(for: request)
            defer { bytes.task.cancel() }
            guard let http = response as? HTTPURLResponse else {
                throw ClipboardSyncError.invalidResponse("未收到有效的 HTTP 响应。")
            }
            if response.expectedContentLength > Int64(Self.maximumResponseBytes) {
                throw ClipboardSyncError.invalidResponse("同步中继返回体超出大小限制。")
            }
            var data = Data()
            data.reserveCapacity(4096)
            for try await byte in bytes {
                try Task.checkCancellation()
                guard data.count < Self.maximumResponseBytes else {
                    throw ClipboardSyncError.invalidResponse("同步中继返回体超出大小限制。")
                }
                data.append(byte)
            }
            return try decodeResponse(http: http, data: data, as: type)
        } catch let error as ClipboardSyncError {
            throw error
        } catch is CancellationError {
            throw ClipboardSyncError.cancelled
        } catch let urlError as URLError {
            switch urlError.code {
            case .cancelled:
                throw ClipboardSyncError.cancelled
            case .timedOut:
                throw ClipboardSyncError.timeout
            default:
                throw ClipboardSyncError.networkUnavailable
            }
        } catch {
            throw ClipboardSyncError.networkUnavailable
        }
    }

    private func decodeResponse<Response: Decodable>(
        http: HTTPURLResponse,
        data: Data,
        as type: Response.Type
    ) throws -> Response {
        if http.statusCode == 200 {
            do {
                return try JSONDecoder().decode(Response.self, from: data)
            } catch {
                throw ClipboardSyncError.invalidResponse("无法解析同步中继返回的 JSON 数据。")
            }
        }

        let serverCode = (try? JSONDecoder().decode(ClipboardSyncServerErrorBody.self, from: data))?.error
        switch http.statusCode {
        case 403:
            throw ClipboardSyncError.unauthorized
        case 413:
            throw ClipboardSyncError.payloadTooLarge
        case 429:
            let retryHeader = http.value(forHTTPHeaderField: "Retry-After")?.trimmingCharacters(in: .whitespacesAndNewlines)
            let retryAfter = retryHeader.flatMap { Int($0) }.flatMap { $0 > 0 ? $0 : nil }
            throw ClipboardSyncError.rateLimited(retryAfterSeconds: retryAfter)
        case 400, 404, 405:
            throw ClipboardSyncError.badRequest(serverCode)
        default:
            throw ClipboardSyncError.serverError(statusCode: http.statusCode, code: serverCode)
        }
    }
}
