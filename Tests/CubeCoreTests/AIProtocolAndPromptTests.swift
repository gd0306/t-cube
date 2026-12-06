import CubeCore
import Foundation
import Testing

struct AIProtocolAndPromptTests {
    @Test func openAICompatibleRequestAndResponseRoundTrip() throws {
        let profile = AIProviderProfile(
            name: "DeepSeek",
            preset: .deepseek,
            protocolKind: .openAICompatible,
            baseURL: "https://api.deepseek.com/v1///",
            model: "deepseek-chat"
        )
        let request = AIChatRequest(systemPrompt: "sys", userPrompt: "hello", temperature: 0.2, maxTokens: 128)
        let urlRequest = try AIProtocolCodec.buildRequest(profile: profile, apiKey: "sk-test-1234", request: request)
        #expect(urlRequest.url?.absoluteString == "https://api.deepseek.com/v1/chat/completions")
        #expect(urlRequest.httpMethod == "POST")
        #expect(urlRequest.value(forHTTPHeaderField: "Authorization") == "Bearer sk-test-1234")
        #expect(urlRequest.value(forHTTPHeaderField: "Content-Type") == "application/json")

        let ollama = AIProviderPreset.ollama.makeDefaultProfile()
        let ollamaReq = try AIProtocolCodec.buildRequest(profile: ollama, apiKey: nil, request: request)
        #expect(ollamaReq.url?.absoluteString == "http://localhost:11434/v1/chat/completions")
        #expect(ollamaReq.value(forHTTPHeaderField: "Authorization") == nil)

        let body = Data(#"{"model":"deepseek-chat","choices":[{"message":{"content":"OK"}}]}"#.utf8)
        let response = try AIProtocolCodec.decodeResponse(protocolKind: .openAICompatible, statusCode: 200, data: body, fallbackModel: "deepseek-chat")
        #expect(response.text == "OK")
        #expect(response.model == "deepseek-chat")
    }

    @Test func anthropicRequestAndResponseRoundTrip() throws {
        let profile = AIProviderPreset.anthropic.makeDefaultProfile()
        let request = AIChatRequest(systemPrompt: "sys", userPrompt: "hi", temperature: 0.3, maxTokens: 256)
        let urlRequest = try AIProtocolCodec.buildRequest(profile: profile, apiKey: "sk-ant-key", request: request)
        #expect(urlRequest.url?.absoluteString == "https://api.anthropic.com/v1/messages")
        #expect(urlRequest.value(forHTTPHeaderField: "x-api-key") == "sk-ant-key")
        #expect(urlRequest.value(forHTTPHeaderField: "anthropic-version") == "2023-06-01")

        let body = Data(#"{"model":"claude-3-5-haiku-latest","content":[{"type":"text","text":"Part 1"},{"type":"text","text":" Part 2"}]}"#.utf8)
        let response = try AIProtocolCodec.decodeResponse(protocolKind: .anthropic, statusCode: 200, data: body, fallbackModel: profile.model)
        #expect(response.text == "Part 1 Part 2")
        #expect(response.model == "claude-3-5-haiku-latest")
    }

    @Test func geminiUsesHeaderAuthNeverQueryString() throws {
        let profile = AIProviderPreset.gemini.makeDefaultProfile()
        let request = AIChatRequest(systemPrompt: "sys", userPrompt: "hi", temperature: 0.2, maxTokens: 64)
        let urlRequest = try AIProtocolCodec.buildRequest(profile: profile, apiKey: "gemini-secret-key", request: request)
        let urlString = urlRequest.url?.absoluteString ?? ""
        #expect(urlString == "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent")
        #expect(!urlString.contains("gemini-secret-key"))
        #expect(urlRequest.value(forHTTPHeaderField: "x-goog-api-key") == "gemini-secret-key")

        let body = Data(#"{"candidates":[{"content":{"parts":[{"text":"Gemini OK"}]}}]}"#.utf8)
        let response = try AIProtocolCodec.decodeResponse(protocolKind: .gemini, statusCode: 200, data: body, fallbackModel: profile.model)
        #expect(response.text == "Gemini OK")
    }

    @Test func errorMappingCoversCommonHTTPStatusCodes() throws {
        let empty = Data()
        #expect(throws: AIError.unauthorized) {
            try AIProtocolCodec.decodeResponse(protocolKind: .openAICompatible, statusCode: 401, data: empty, fallbackModel: "m")
        }
        #expect(throws: AIError.unauthorized) {
            try AIProtocolCodec.decodeResponse(protocolKind: .anthropic, statusCode: 403, data: empty, fallbackModel: "m")
        }
        #expect(throws: AIError.notFound) {
            try AIProtocolCodec.decodeResponse(protocolKind: .gemini, statusCode: 404, data: empty, fallbackModel: "m")
        }
        #expect(throws: AIError.rateLimited) {
            try AIProtocolCodec.decodeResponse(protocolKind: .openAICompatible, statusCode: 429, data: empty, fallbackModel: "m")
        }
        do {
            _ = try AIProtocolCodec.decodeResponse(protocolKind: .openAICompatible, statusCode: 502, data: Data("Bad Gateway".utf8), fallbackModel: "m")
            Issue.record("Expected HTTP 502 error")
        } catch let error as AIError {
            if case .httpError(let code, _) = error {
                #expect(code == 502)
            } else {
                Issue.record("Unexpected error: \(error)")
            }
        }
    }

    @Test func jsonExtractionHandlesMarkdownFencesAndPreambleText() throws {
        let id1 = UUID()
        let id2 = UUID()
        let unknownID = UUID()
        let raw = """
        好的，这是分类结果：
        ```json
        [
          {"id": "\(id1.uuidString)", "category": "开发与代码"},
          {"id": "\(id2.uuidString)", "category": "未知分类"},
          {"id": "\(unknownID.uuidString)", "category": "链接与资料"}
        ]
        ```
        希望有帮助！
        """
        let map = try AIPromptBuilder.parseCategoryAssignments(raw, validIDs: [id1, id2])
        #expect(map.count == 2)
        #expect(map[id1] == "开发与代码")
        #expect(map[id2] == "其他")
        #expect(map[unknownID] == nil)
    }

    @Test func promptBuildersTruncateLongItemsAndParseStructuredSnippet() throws {
        let id = UUID()
        let longText = String(repeating: "A", count: 1200)
        let req = AIPromptBuilder.clipboardCategorizeRequest(items: [(id: id, text: longText)])
        #expect(req.userPrompt.count < 1100)
        #expect(req.expectJSON == true)

        let rawSnippet = """
        Here is the JSON:
        ```json
        {
          "title": "项目周报模板",
          "group": "工作模板",
          "body": "本周完成了 {{任务名}}，下周计划 {{下周计划}}。",
          "fields": [{"label": "负责人", "value": "张三"}],
          "isTemplate": true
        }
        ```
        """
        let draft = try AIPromptBuilder.parseStructuredSnippet(rawSnippet, fallbackText: "原始文本")
        #expect(draft.title == "项目周报模板")
        #expect(draft.group == "工作模板")
        #expect(draft.body.contains("{{任务名}}"))
        #expect(draft.fields.count == 1)
        #expect(draft.fields[0].label == "负责人")
        #expect(draft.fields[0].value == "张三")
        #expect(draft.isTemplate == true)
    }

    @Test func thinkingModelsDoNotGetTruncatedBySmallLimitsAndSkipThoughtParts() throws {
        let geminiProfile = AIProviderProfile(
            name: "Google Gemini",
            preset: .gemini,
            protocolKind: .gemini,
            baseURL: "https://generativelanguage.googleapis.com/v1beta",
            model: "gemini-4-hydrogen"
        )
        let connReq = AIPromptBuilder.connectionTestRequest()
        let urlReq = try AIProtocolCodec.buildRequest(profile: geminiProfile, apiKey: "test-key", request: connReq)
        let rawBody = try #require(urlReq.httpBody)
        let bodyDict = try #require(try JSONSerialization.jsonObject(with: rawBody) as? [String: Any])
        let genConfig = bodyDict["generationConfig"] as? [String: Any]
        // Must not cap Gemini thinking models with a tiny maxOutputTokens like 16
        if let maxOut = genConfig?["maxOutputTokens"] as? Int {
            #expect(maxOut >= 1024)
        }

        // Gemini response containing thought part + final answer part must return only final answer
        let thinkingPayload = Data("""
        {
          "candidates": [{
            "content": {
              "role": "model",
              "parts": [
                {"thought": true, "text": "Let me think step by step..."},
                {"text": "OK"}
              ]
            },
            "finishReason": "STOP"
          }]
        }
        """.utf8)
        let decoded = try AIProtocolCodec.decodeResponse(
            protocolKind: .gemini,
            statusCode: 200,
            data: thinkingPayload,
            fallbackModel: "gemini-4-hydrogen"
        )
        #expect(decoded.text == "OK")

        // Empty candidate with finishReason MAX_TOKENS should report diagnostic reason
        let truncatedPayload = Data("""
        {
          "candidates": [{
            "content": { "role": "model" },
            "finishReason": "MAX_TOKENS"
          }]
        }
        """.utf8)
        do {
            _ = try AIProtocolCodec.decodeResponse(
                protocolKind: .gemini,
                statusCode: 200,
                data: truncatedPayload,
                fallbackModel: "gemini-4-hydrogen"
            )
            Issue.record("Expected invalidResponse error")
        } catch let error as AIError {
            if case .invalidResponse(let detail) = error {
                #expect(detail.contains("MAX_TOKENS"))
            } else {
                Issue.record("Unexpected error: \(error)")
            }
        }
    }
}
