import CubeCore
import Foundation

protocol AIChatTransport: Sendable {
    func send(profile: AIProviderProfile, apiKey: String?, request: AIChatRequest) async throws -> AIChatResponse
}

/// Ephemeral URLSession client for LLM APIs. Disables redirects, cookies, and credential caches.
final class AIHTTPClient: AIChatTransport, @unchecked Sendable {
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
        settings.waitsForConnectivity = false
        session = URLSession(configuration: settings, delegate: RejectRedirects(), delegateQueue: nil)
    }

    deinit {
        session.invalidateAndCancel()
    }

    func send(profile: AIProviderProfile, apiKey: String?, request: AIChatRequest) async throws -> AIChatResponse {
        let urlRequest = try AIProtocolCodec.buildRequest(profile: profile, apiKey: apiKey, request: request)
        do {
            let (bytes, response) = try await session.bytes(for: urlRequest)
            defer { bytes.task.cancel() }
            guard let http = response as? HTTPURLResponse else {
                throw AIError.invalidResponse("未收到有效的 HTTP 响应。")
            }
            if response.expectedContentLength > Int64(AIProtocolCodec.maximumResponseBytes) {
                throw AIError.invalidResponse("模型返回体超过 2 MiB 上限。")
            }
            var data = Data()
            data.reserveCapacity(8_192)
            for try await byte in bytes {
                try Task.checkCancellation()
                guard data.count < AIProtocolCodec.maximumResponseBytes else {
                    throw AIError.invalidResponse("模型返回体超过 2 MiB 上限。")
                }
                data.append(byte)
            }
            return try AIProtocolCodec.decodeResponse(
                protocolKind: profile.protocolKind,
                statusCode: http.statusCode,
                data: data,
                fallbackModel: profile.model
            )
        } catch let error as AIError {
            throw error
        } catch is CancellationError {
            throw AIError.cancelled
        } catch let urlError as URLError {
            switch urlError.code {
            case .cancelled:
                throw AIError.cancelled
            case .timedOut:
                throw AIError.timeout
            case .notConnectedToInternet, .cannotFindHost, .cannotConnectToHost, .networkConnectionLost, .dnsLookupFailed:
                throw AIError.networkUnavailable
            default:
                throw AIError.networkUnavailable
            }
        } catch {
            throw AIError.networkUnavailable
        }
    }
}
