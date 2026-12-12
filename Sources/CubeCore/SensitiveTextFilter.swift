import Foundation

/// Local pre-filter that detects obvious credential patterns before archiving or sending to LLMs.
public enum SensitiveTextFilter {
    private static let patterns: [NSRegularExpression] = {
        let rawPatterns = [
            #"tcube-(?:[a-z0-9]{6}-){3}[a-z0-9]{6}"#,
            // PEM private keys
            #"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"#,
            // OpenAI / Anthropic / common sk- tokens (at least 20 trailing token chars)
            #"\bsk-(?:proj-|ant-[a-z0-9-]+-)?[A-Za-z0-9_-]{20,}\b"#,
            // GitHub personal access tokens
            #"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b"#,
            #"\bgithub_pat_[A-Za-z0-9_]{22,}\b"#,
            // AWS Access Key ID
            #"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"#,
            // Google API keys
            #"\bAIza[0-9A-Za-z_-]{32,}\b"#,
            // Standard three-part JWT (header.payload.signature)
            #"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"#
        ]
        return rawPatterns.compactMap { try? NSRegularExpression(pattern: $0) }
    }()

    public static func isSensitive(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let range = NSRange(trimmed.startIndex..., in: trimmed)
        for regex in patterns {
            if regex.firstMatch(in: trimmed, range: range) != nil {
                return true
            }
        }
        return false
    }

    public static func isSensitive(_ snippet: TextSnippet) -> Bool {
        if isSensitive(snippet.title) || isSensitive(snippet.group) || isSensitive(snippet.body) { return true }
        return snippet.fields.contains { isSensitive($0.label) || isSensitive($0.value) }
    }
}
