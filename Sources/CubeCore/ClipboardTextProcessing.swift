import Foundation

public enum ClipboardTextProcessingError: Error, LocalizedError, Sendable {
    case invalidInput, emptyResult, outputTooLarge, invalidJSON, invalidURL, invalidBase64, invalidTimestamp, noURLFound
    public var errorDescription: String? {
        switch self {
        case .invalidInput: "文字为空、含空字符或超过 64 KiB。"
        case .emptyResult: "处理后没有可复制的文字。"
        case .outputTooLarge: "处理结果超过 64 KiB，请减少内容；原文保持不变。"
        case .invalidJSON: "JSON 格式不正确或嵌套超过 128 层；原文保持不变。"
        case .invalidURL: "URL 编码不完整或不是有效的 UTF-8；原文保持不变。"
        case .invalidBase64: "不是有效的 Base64 或 UTF-8 文本；原文保持不变。"
        case .invalidTimestamp: "无法识别为 Unix 时间戳（10/13 位）或常见日期格式（如 2026-12-01 10:30:00）。"
        case .noURLFound: "文本中未找到 HTTP 或 HTTPS 链接。"
        }
    }
}

public enum ClipboardTextAction: String, CaseIterable, Identifiable, Sendable {
    case original, cleanWhitespace, trimLines, collapseBlankLines, deduplicateLines, sortLines, joinSingleLine
    case uppercase, lowercase, jsonPretty, jsonCompact, urlEncode, urlDecode, base64Encode, base64Decode, extractURLs, timestampConvert
    public var id: Self { self }
    public var title: String {
        switch self {
        case .original: "原文（纯文本）"
        case .cleanWhitespace: "一键整理空白"
        case .trimLines: "去除每行首尾空白"
        case .collapseBlankLines: "合并连续空行"
        case .deduplicateLines: "按行去重"
        case .sortLines: "按行排序"
        case .joinSingleLine: "合并为单行"
        case .uppercase: "转为大写"
        case .lowercase: "转为小写"
        case .jsonPretty: "JSON 格式化"
        case .jsonCompact: "JSON 压缩"
        case .urlEncode: "URL 编码（参数值）"
        case .urlDecode: "URL 解码"
        case .base64Encode: "Base64 编码"
        case .base64Decode: "Base64 解码"
        case .extractURLs: "提取链接（URL）"
        case .timestampConvert: "时间戳 ↔ 日期"
        }
    }

    public func apply(to source: String) throws -> String {
        guard ClipboardHistory.accepts(source) else { throw ClipboardTextProcessingError.invalidInput }
        let result: String
        switch self {
        case .original: result = source
        case .cleanWhitespace:
            var previousBlank = false
            result = Self.lines(source).map { $0.trimmingCharacters(in: .whitespaces) }.filter { line in
                let blank = line.isEmpty
                defer { previousBlank = blank }
                return !blank || !previousBlank
            }.joined(separator: "\n").trimmingCharacters(in: .newlines)
        case .trimLines:
            result = Self.lines(source).map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: "\n")
        case .collapseBlankLines:
            var previousBlank = false
            result = Self.lines(source).filter { line in
                let blank = line.trimmingCharacters(in: .whitespaces).isEmpty
                defer { previousBlank = blank }
                return !blank || !previousBlank
            }.joined(separator: "\n")
        case .deduplicateLines:
            var seen = Set<String>()
            result = Self.lines(source).filter { seen.insert($0).inserted }.joined(separator: "\n")
        case .sortLines:
            result = Self.lines(source).sorted { $0.localizedStandardCompare($1) == .orderedAscending }.joined(separator: "\n")
        case .joinSingleLine:
            result = Self.lines(source).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
        case .uppercase: result = source.uppercased()
        case .lowercase: result = source.lowercased()
        case .jsonPretty, .jsonCompact:
            var formatter = ClipboardJSONLayout(source: source, pretty: self == .jsonPretty)
            result = try formatter.format()
        case .urlEncode:
            let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
            guard let encoded = source.addingPercentEncoding(withAllowedCharacters: unreserved) else { throw ClipboardTextProcessingError.invalidURL }
            result = encoded
        case .urlDecode:
            guard let decoded = source.removingPercentEncoding else { throw ClipboardTextProcessingError.invalidURL }
            result = decoded
        case .base64Encode:
            result = Data(source.utf8).base64EncodedString()
        case .base64Decode:
            let compact = source.components(separatedBy: .whitespacesAndNewlines).joined()
            guard !compact.isEmpty, let data = Data(base64Encoded: compact),
                  let decoded = String(bytes: data, encoding: .utf8) else {
                throw ClipboardTextProcessingError.invalidBase64
            }
            result = decoded
        case .extractURLs:
            let regex = try! NSRegularExpression(pattern: #"https?://[^\s<>()\[\]\"'，。；、！？）】》]+"#, options: .caseInsensitive)
            let range = NSRange(source.startIndex..., in: source)
            var seen = Set<String>()
            var urls: [String] = []
            for match in regex.matches(in: source, range: range) {
                guard let matchRange = Range(match.range, in: source) else { continue }
                var candidate = String(source[matchRange])
                while let last = candidate.last, ".,;:!?".contains(last) { candidate.removeLast() }
                if !candidate.isEmpty, seen.insert(candidate).inserted { urls.append(candidate) }
            }
            guard !urls.isEmpty else { throw ClipboardTextProcessingError.noURLFound }
            result = urls.joined(separator: "\n")
        case .timestampConvert:
            result = try Self.convertTimestamp(source)
        }
        guard result.utf8.count <= ClipboardHistory.maximumEntryUTF8Bytes else { throw ClipboardTextProcessingError.outputTooLarge }
        guard !result.utf8.contains(0) else { throw ClipboardTextProcessingError.invalidInput }
        guard !result.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw ClipboardTextProcessingError.emptyResult }
        return result
    }

    private static func convertTimestamp(_ source: String, timeZone: TimeZone = .current) throws -> String {
        let trimmed = source.trimmingCharacters(in: .whitespacesAndNewlines)
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        // 10-digit seconds or 13-digit milliseconds Unix timestamp
        if trimmed.range(of: #"^-?\d{10}$"#, options: .regularExpression) != nil, let seconds = Double(trimmed) {
            formatter.dateFormat = "yyyy-MM-dd HH:mm:ss"
            return formatter.string(from: Date(timeIntervalSince1970: seconds))
        }
        if trimmed.range(of: #"^-?\d{13}$"#, options: .regularExpression) != nil, let millis = Double(trimmed) {
            formatter.dateFormat = "yyyy-MM-dd HH:mm:ss.SSS"
            return formatter.string(from: Date(timeIntervalSince1970: millis / 1000))
        }
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = iso.date(from: trimmed) {
            return String(Int64(date.timeIntervalSince1970))
        }
        iso.formatOptions = [.withInternetDateTime]
        if let date = iso.date(from: trimmed) {
            return String(Int64(date.timeIntervalSince1970))
        }
        for format in ["yyyy-MM-dd HH:mm:ss", "yyyy-MM-dd HH:mm", "yyyy/MM/dd HH:mm:ss", "yyyy/MM/dd HH:mm", "yyyy-MM-dd", "yyyy/MM/dd"] {
            formatter.dateFormat = format
            if let date = formatter.date(from: trimmed) {
                return String(Int64(date.timeIntervalSince1970))
            }
        }
        throw ClipboardTextProcessingError.invalidTimestamp
    }

    public func notice(source: String, result: String) -> String? {
        if self == .original { return nil }
        if source.utf8.elementsEqual(result.utf8) {
            switch self {
            case .urlEncode: return "内容不含需要转义的字符，无需 URL 编码。"
            case .urlDecode: return "原内容没有需要解码的百分号编码，内容保持原样。"
            case .jsonPretty, .jsonCompact: return "内容已符合所选 JSON 格式，无需修改。"
            default: return "处理结果与原文相同，无需修改。"
            }
        }
        if self == .urlEncode, source.range(of: "%[0-9A-Fa-f]{2}", options: .regularExpression) != nil {
            return "内容含 %XX 序列，再编码会将 % 编为 %25，请确认预览。"
        }
        return nil
    }

    private static func lines(_ text: String) -> [String] {
        text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n")
    }
}

/// Validate syntax and change whitespace only. Never decode/re-encode numbers or keys.
private struct ClipboardJSONLayout {
    let bytes: [UInt8]
    let pretty: Bool
    var index = 0
    var output = ""
    var outputBytes = 0

    init(source: String, pretty: Bool) { bytes = Array(source.utf8); self.pretty = pretty }

    mutating func format() throws -> String {
        try value(depth: 0)
        whitespace()
        guard index == bytes.count else { throw ClipboardTextProcessingError.invalidJSON }
        return output
    }

    mutating func emit(_ text: String) throws {
        outputBytes += text.utf8.count
        guard outputBytes <= ClipboardHistory.maximumEntryUTF8Bytes else { throw ClipboardTextProcessingError.outputTooLarge }
        output += text
    }

    mutating func whitespace() {
        while index < bytes.count && [9, 10, 13, 32].contains(bytes[index]) { index += 1 }
    }

    mutating func take(_ byte: UInt8) -> Bool {
        whitespace()
        guard index < bytes.count, bytes[index] == byte else { return false }
        index += 1
        return true
    }

    mutating func line(_ depth: Int) throws {
        if pretty { try emit("\n" + String(repeating: "  ", count: depth)) }
    }

    mutating func value(depth: Int) throws {
        whitespace()
        guard depth <= 128, index < bytes.count else { throw ClipboardTextProcessingError.invalidJSON }
        let byte = bytes[index]
        if byte == 123 || byte == 91 {
            let object = byte == 123, close: UInt8 = object ? 125 : 93
            index += 1
            try emit(object ? "{" : "[")
            if take(close) { try emit(object ? "}" : "]"); return }
            try line(depth + 1)
            while true {
                if object {
                    whitespace()
                    try string()
                    guard take(58) else { throw ClipboardTextProcessingError.invalidJSON }
                    try emit(pretty ? ": " : ":")
                }
                try value(depth: depth + 1)
                if take(close) { try line(depth); try emit(object ? "}" : "]"); return }
                guard take(44) else { throw ClipboardTextProcessingError.invalidJSON }
                try emit(","); try line(depth + 1)
            }
        } else if byte == 34 {
            try string()
        } else {
            let start = index
            while index < bytes.count && ![9, 10, 13, 32, 44, 93, 125].contains(bytes[index]) { index += 1 }
            let token = String(decoding: bytes[start..<index], as: UTF8.self)
            guard token.range(of: #"\A(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)\z"#, options: .regularExpression) != nil else {
                throw ClipboardTextProcessingError.invalidJSON
            }
            try emit(token)
        }
    }

    mutating func string() throws {
        guard index < bytes.count, bytes[index] == 34 else { throw ClipboardTextProcessingError.invalidJSON }
        let start = index
        index += 1
        while index < bytes.count {
            let byte = bytes[index]
            index += 1
            if byte == 34 { try emit(String(decoding: bytes[start..<index], as: UTF8.self)); return }
            guard byte >= 32 else { throw ClipboardTextProcessingError.invalidJSON }
            if byte == 92 {
                guard index < bytes.count else { throw ClipboardTextProcessingError.invalidJSON }
                let escape = bytes[index]; index += 1
                if escape == 117 {
                    guard index + 4 <= bytes.count, bytes[index..<(index + 4)].allSatisfy({
                        (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0)
                    }) else { throw ClipboardTextProcessingError.invalidJSON }
                    index += 4
                } else if ![34, 47, 92, 98, 102, 110, 114, 116].contains(escape) { throw ClipboardTextProcessingError.invalidJSON }
            }
        }
        throw ClipboardTextProcessingError.invalidJSON
    }
}
