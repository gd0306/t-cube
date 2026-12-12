import Foundation

public struct AIChatRequest: Equatable, Sendable {
    public var systemPrompt: String
    public var userPrompt: String
    public var temperature: Double?
    public var maxTokens: Int?
    public var expectJSON: Bool

    public init(
        systemPrompt: String,
        userPrompt: String,
        temperature: Double? = nil,
        maxTokens: Int? = nil,
        expectJSON: Bool = false
    ) {
        self.systemPrompt = systemPrompt
        self.userPrompt = userPrompt
        self.temperature = temperature
        self.maxTokens = maxTokens
        self.expectJSON = expectJSON
    }
}

public struct AIChatResponse: Equatable, Sendable {
    public var text: String
    public var model: String

    public init(text: String, model: String) {
        self.text = text
        self.model = model
    }
}

public enum AIError: Error, Equatable, LocalizedError, Sendable {
    case notConfigured
    case missingAPIKey
    case invalidEndpoint(String)
    case unauthorized
    case notFound
    case rateLimited
    case timeout
    case networkUnavailable
    case httpError(Int, String)
    case invalidResponse(String)
    case cancelled
    case previewChanged

    public var errorDescription: String? {
        switch self {
        case .notConfigured: "尚未配置大模型，请前往「设置 → AI 助手」添加模型。"
        case .missingAPIKey: "当前模型需要填写 API Key，请前往「设置 → AI 助手」配置。"
        case .invalidEndpoint(let detail): "模型接口地址无效：\(detail)"
        case .unauthorized: "API Key 无效或无权限（401/403），请检查密钥与额度。"
        case .notFound: "模型名称或接口地址不存在（404），请检查配置。"
        case .rateLimited: "请求过于频繁或触发限流（429），请稍后重试。"
        case .timeout: "模型响应超时，请稍后重试或适当调大超时时间。"
        case .networkUnavailable: "无法连接到模型服务，请检查网络或代理设置。"
        case .httpError(let code, let snippet):
            snippet.isEmpty ? "模型服务返回错误（HTTP \(code)）。" : "模型服务返回错误（HTTP \(code)）：\(snippet)"
        case .invalidResponse(let detail): "无法解析模型返回结果：\(detail)"
        case .cancelled: "已取消 AI 请求。"
        case .previewChanged: "模型或汇总内容已变化，请重新预览后生成。"
        }
    }
}

public enum AIProtocolCodec {
    public static let maximumResponseBytes = 2 * 1024 * 1024

    public static func buildRequest(
        profile: AIProviderProfile,
        apiKey: String?,
        request: AIChatRequest,
        timeoutOverride: TimeInterval? = nil
    ) throws -> URLRequest {
        do {
            try profile.validate()
        } catch {
            throw AIError.invalidEndpoint(error.localizedDescription)
        }
        let cleanedKey = profile.requiresAPIKey ? apiKey?.trimmingCharacters(in: .whitespacesAndNewlines) : nil
        if profile.requiresAPIKey, (cleanedKey == nil || cleanedKey!.isEmpty) {
            throw AIError.missingAPIKey
        }

        let base = profile.normalizedBaseURL
        let model = profile.model.trimmingCharacters(in: .whitespacesAndNewlines)
        let endpointString: String
        let payload: [String: Any]
        switch profile.protocolKind {
        case .openAICompatible:
            endpointString = "\(base)/chat/completions"
            var messages: [[String: String]] = []
            if !request.systemPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                messages.append(["role": "system", "content": request.systemPrompt])
            }
            messages.append(["role": "user", "content": request.userPrompt])
            var body: [String: Any] = [
                "model": model,
                "messages": messages
            ]
            if let temperature = request.temperature {
                body["temperature"] = temperature
            }
            if let maxTokens = request.maxTokens {
                body["max_tokens"] = maxTokens
            }
            payload = body
        case .anthropic:
            endpointString = "\(base)/messages"
            var body: [String: Any] = [
                "model": model,
                "max_tokens": request.maxTokens ?? 4096,
                "messages": [["role": "user", "content": request.userPrompt]]
            ]
            if let temperature = request.temperature {
                body["temperature"] = temperature
            }
            if !request.systemPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                body["system"] = request.systemPrompt
            }
            payload = body
        case .gemini:
            let encodedModel = model.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? model
            endpointString = "\(base)/models/\(encodedModel):generateContent"
            var body: [String: Any] = [
                "contents": [
                    ["role": "user", "parts": [["text": request.userPrompt]]]
                ]
            ]
            var generationConfig: [String: Any] = [:]
            if let temperature = request.temperature {
                generationConfig["temperature"] = temperature
            }
            if let maxTokens = request.maxTokens {
                generationConfig["maxOutputTokens"] = maxTokens
            }
            if !generationConfig.isEmpty {
                body["generationConfig"] = generationConfig
            }
            if !request.systemPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                body["system_instruction"] = [
                    "parts": [["text": request.systemPrompt]]
                ]
            }
            payload = body
        }

        guard let url = URL(string: endpointString) else {
            throw AIError.invalidEndpoint("无法构造请求 URL。")
        }

        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = "POST"
        urlRequest.timeoutInterval = timeoutOverride ?? TimeInterval(profile.timeoutSeconds)
        urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")

        switch profile.protocolKind {
        case .openAICompatible:
            if let cleanedKey, !cleanedKey.isEmpty {
                urlRequest.setValue("Bearer \(cleanedKey)", forHTTPHeaderField: "Authorization")
            }
        case .anthropic:
            if let cleanedKey, !cleanedKey.isEmpty {
                urlRequest.setValue(cleanedKey, forHTTPHeaderField: "x-api-key")
            }
            urlRequest.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        case .gemini:
            if let cleanedKey, !cleanedKey.isEmpty {
                urlRequest.setValue(cleanedKey, forHTTPHeaderField: "x-goog-api-key")
            }
        }

        urlRequest.httpBody = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        return urlRequest
    }

    public static func decodeResponse(
        protocolKind: AIProtocolKind,
        statusCode: Int,
        data: Data,
        fallbackModel: String
    ) throws -> AIChatResponse {
        switch statusCode {
        case 200...299:
            break
        case 401, 403:
            throw AIError.unauthorized
        case 404:
            throw AIError.notFound
        case 429:
            throw AIError.rateLimited
        default:
            let snippet = extractErrorSnippet(from: data)
            throw AIError.httpError(statusCode, snippet)
        }

        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw AIError.invalidResponse("返回体不是有效的 JSON。")
        }

        let resolvedModel = (object["model"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? fallbackModel
        let text: String?
        switch protocolKind {
        case .openAICompatible:
            text = extractOpenAIText(from: object)
        case .anthropic:
            text = extractAnthropicText(from: object)
        case .gemini:
            text = extractGeminiText(from: object)
        }

        guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
            let reason = extractEmptyDiagnostic(protocolKind: protocolKind, from: object)
            throw AIError.invalidResponse(reason)
        }
        return AIChatResponse(text: text, model: resolvedModel)
    }

    /// Strips optional markdown fences and extracts the first complete JSON object or array.
    public static func extractJSON(from rawText: String) -> String? {
        let stripped = stripMarkdownFence(from: rawText)
        if let extracted = scanFirstJSONValue(in: stripped) {
            return extracted
        }
        return scanFirstJSONValue(in: rawText)
    }

    private static func stripMarkdownFence(from text: String) -> String {
        guard let fenceStart = text.range(of: "```") else { return text }
        let afterFence = text[fenceStart.upperBound...]
        guard let newline = afterFence.firstIndex(of: "\n") else { return text }
        let contentStart = afterFence.index(after: newline)
        if let fenceEnd = afterFence[contentStart...].range(of: "```") {
            return String(afterFence[contentStart..<fenceEnd.lowerBound])
        }
        return String(afterFence[contentStart...])
    }

    private static func scanFirstJSONValue(in text: String) -> String? {
        var startIndex: String.Index?
        var openChar: Character = "{"
        var closeChar: Character = "}"
        var depth = 0
        var inString = false
        var escaped = false

        var index = text.startIndex
        while index < text.endIndex {
            let ch = text[index]
            if startIndex == nil {
                if ch == "{" || ch == "[" {
                    startIndex = index
                    openChar = ch
                    closeChar = (ch == "{") ? "}" : "]"
                    depth = 1
                }
            } else {
                if inString {
                    if escaped {
                        escaped = false
                    } else if ch == "\\" {
                        escaped = true
                    } else if ch == "\"" {
                        inString = false
                    }
                } else {
                    if ch == "\"" {
                        inString = true
                    } else if ch == openChar {
                        depth += 1
                    } else if ch == closeChar {
                        depth -= 1
                        if depth == 0, let start = startIndex {
                            return String(text[start...index])
                        }
                    }
                }
            }
            index = text.index(after: index)
        }
        return nil
    }

    private static func extractOpenAIText(from object: [String: Any]) -> String? {
        guard let choices = object["choices"] as? [[String: Any]],
              let first = choices.first,
              let message = first["message"] as? [String: Any] else { return nil }
        if let content = message["content"] as? String {
            return content
        }
        if let parts = message["content"] as? [[String: Any]] {
            let joined = parts.compactMap { $0["text"] as? String }.joined()
            return joined.isEmpty ? nil : joined
        }
        return nil
    }

    private static func extractAnthropicText(from object: [String: Any]) -> String? {
        guard let content = object["content"] as? [[String: Any]] else { return nil }
        let parts = content.compactMap { block -> String? in
            guard (block["type"] as? String) == "text" else { return nil }
            return block["text"] as? String
        }
        return parts.isEmpty ? nil : parts.joined()
    }

    private static func extractGeminiText(from object: [String: Any]) -> String? {
        guard let candidates = object["candidates"] as? [[String: Any]],
              let first = candidates.first,
              let content = first["content"] as? [String: Any],
              let parts = content["parts"] as? [[String: Any]] else { return nil }
        // Exclude thinking/reasoning parts (`thought: true`) so model thoughts never pollute answers or JSON.
        let answerTexts = parts.compactMap { part -> String? in
            if (part["thought"] as? Bool) == true { return nil }
            return part["text"] as? String
        }
        let joined = answerTexts.joined()
        return joined.isEmpty ? nil : joined
    }

    private static func extractEmptyDiagnostic(protocolKind: AIProtocolKind, from object: [String: Any]) -> String {
        switch protocolKind {
        case .gemini:
            if let promptFeedback = object["promptFeedback"] as? [String: Any],
               let blockReason = promptFeedback["blockReason"] as? String, !blockReason.isEmpty {
                return "请求被模型拦截（blockReason: \(blockReason)）。"
            }
            if let candidates = object["candidates"] as? [[String: Any]],
               let first = candidates.first,
               let finishReason = first["finishReason"] as? String, !finishReason.isEmpty {
                if finishReason == "MAX_TOKENS" {
                    return "模型返回内容为空（finishReason: MAX_TOKENS，输出上限可能被思考过程耗尽）。"
                }
                return "模型返回内容为空（finishReason: \(finishReason)）。"
            }
            return "模型返回内容为空。"
        case .openAICompatible:
            if let choices = object["choices"] as? [[String: Any]],
               let first = choices.first,
               let finishReason = first["finish_reason"] as? String, !finishReason.isEmpty {
                return "模型返回内容为空（finish_reason: \(finishReason)）。"
            }
            return "模型返回内容为空。"
        case .anthropic:
            if let stopReason = object["stop_reason"] as? String, !stopReason.isEmpty {
                return "模型返回内容为空（stop_reason: \(stopReason)）。"
            }
            return "模型返回内容为空。"
        }
    }

    private static func extractErrorSnippet(from data: Data) -> String {
        if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let errorDict = object["error"] as? [String: Any],
               let message = errorDict["message"] as? String, !message.isEmpty {
                return String(message.prefix(160))
            }
            if let message = object["message"] as? String, !message.isEmpty {
                return String(message.prefix(160))
            }
        }
        let raw = String(decoding: data.prefix(200), as: UTF8.self)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return String(raw.prefix(160))
    }
}
