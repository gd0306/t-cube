import Foundation

public struct SnippetTemplateField: Equatable, Sendable, Identifiable {
    public var id: String { name }
    public let name: String
    public let defaultValue: String?
    public var isOptional: Bool { defaultValue != nil }

    public init(name: String, defaultValue: String? = nil) {
        self.name = name
        self.defaultValue = defaultValue
    }
}

public struct SnippetTemplate {
    private let text: String
    private let matches: [NSTextCheckingResult]
    private static let pattern = try! NSRegularExpression(pattern: #"\{\{([^{}\r\n]+)\}\}"#)

    public init(_ text: String) {
        self.text = text
        self.matches = Self.pattern.matches(in: text, range: NSRange(text.startIndex..., in: text))
    }

    private enum Token {
        case builtIn(BuiltIn)
        case variable(name: String, defaultValue: String?)

        enum BuiltIn {
            case date, time, dateTime, clipboard
        }
    }

    private static func parse(_ raw: String) -> Token? {
        guard !raw.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        let normalized = raw.trimmingCharacters(in: .whitespaces).lowercased()
        switch normalized {
        case "date", "日期": return .builtIn(.date)
        case "time", "时间": return .builtIn(.time)
        case "datetime", "日期时间": return .builtIn(.dateTime)
        case "clipboard", "剪贴板": return .builtIn(.clipboard)
        default: break
        }
        if let separator = raw.firstIndex(where: { $0 == ":" || $0 == "：" }) {
            let name = String(raw[..<separator])
            if !name.trimmingCharacters(in: .whitespaces).isEmpty {
                let defaultValue = String(raw[raw.index(after: separator)...])
                return .variable(name: name, defaultValue: defaultValue)
            }
        }
        return .variable(name: raw, defaultValue: nil)
    }

    public var fields: [SnippetTemplateField] {
        var seen = Set<String>()
        var result: [SnippetTemplateField] = []
        for match in matches {
            guard let range = Range(match.range(at: 1), in: text) else { continue }
            guard case let .variable(name, defaultValue) = Self.parse(String(text[range])) else { continue }
            if seen.insert(name).inserted {
                result.append(SnippetTemplateField(name: name, defaultValue: defaultValue))
            } else if let defaultValue, let index = result.firstIndex(where: { $0.name == name }), result[index].defaultValue == nil {
                result[index] = SnippetTemplateField(name: name, defaultValue: defaultValue)
            }
        }
        return result
    }

    public var variables: [String] { fields.map(\.name) }

    public var hasBuiltInVariables: Bool {
        matches.contains { match in
            guard let range = Range(match.range(at: 1), in: text) else { return false }
            if case .builtIn = Self.parse(String(text[range])) { return true }
            return false
        }
    }

    public func render(_ values: [String: String], now: Date = Date(), clipboard: String? = nil, timeZone: TimeZone = .current) -> String {
        var output = ""
        var cursor = text.startIndex
        for match in matches {
            guard let range = Range(match.range, in: text), let nameRange = Range(match.range(at: 1), in: text) else { continue }
            output += text[cursor..<range.lowerBound]
            let raw = String(text[nameRange])
            if let direct = values[raw] {
                output += direct
            } else if let token = Self.parse(raw) {
                switch token {
                case .builtIn(let kind):
                    output += Self.resolveBuiltIn(kind, now: now, clipboard: clipboard, timeZone: timeZone)
                case .variable(let name, let defaultValue):
                    if let provided = values[name] {
                        output += provided
                    } else if let defaultValue {
                        output += defaultValue
                    } else {
                        output += String(text[range])
                    }
                }
            } else {
                output += String(text[range])
            }
            cursor = range.upperBound
        }
        output += text[cursor...]
        return output
    }

    private static func resolveBuiltIn(_ kind: Token.BuiltIn, now: Date, clipboard: String?, timeZone: TimeZone) -> String {
        switch kind {
        case .clipboard:
            return clipboard ?? ""
        case .date, .time, .dateTime:
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.timeZone = timeZone
            switch kind {
            case .date: formatter.dateFormat = "yyyy-MM-dd"
            case .time: formatter.dateFormat = "HH:mm"
            case .dateTime: formatter.dateFormat = "yyyy-MM-dd HH:mm"
            case .clipboard: break
            }
            return formatter.string(from: now)
        }
    }
}
