import AppKit
import CubeCore

/// Calibration help opened from the per-display setup view.
@MainActor enum DisplayInputHelp {
    static func makeAlert() -> NSAlert {
        let alert = NSAlert()
        alert.icon = NSImage(systemSymbolName: "display", accessibilityDescription: "显示器")
        alert.messageText = "如何获取显示器输入代码"
        alert.informativeText = """
        输入代码由显示器固件决定。T-Cube 自动检测外接显示器并读取当前代码，不读取全部可用值。VCP 0x60 是功能编号，不是要填写的端口值。

        1. 在显示器实体菜单中开启 DDC/CI，连接 Type-C 与 HDMI 的两台主机，并保持主机唤醒。先确认显示器名称及 ID；同名时可暂时断开其他屏幕再刷新。

        2. 用显示器实体菜单选中 Type-C。在当前显示画面的主机上打开 T-Cube 输入源控制（macOS 状态栏 / Windows 托盘），刷新对应屏幕，再打开输入代码设置，记下当前十进制代码。

        3. 用实体菜单选中 HDMI。在 HDMI 连接的活动主机上打开 T-Cube 的显示器输入源控制并刷新，记下当前代码。不能只在已经失去画面的主机上反复读取。

        4. 回到需要配置的主机，在对应屏幕的输入代码设置中填写两个实测代码（0–65535，且不同），点击保存。每台主机分别保存；保存本身不会切换输入。

        5. 确认有实体菜单可切回，再点击 Type-C 或 HDMI 验证画面及回读。只有回读确认才高亮；「无法确认」可能表示画面已切走，请从当前活动主机或实体菜单切回。

        无法读取？先检查 DDC/CI、线缆和转接器，尝试直连后刷新。当前 macOS 外接输入控制仅支持 Apple Silicon；Intel Mac 暂不支持。部分扩展坞、转接器或显示器也可能不支持。未返回代码时不要猜值，使用实体菜单或咨询厂商。自动检测不代表硬件已验证兼容。
        """
        alert.addButton(withTitle: "知道了")
        let width = NSView(frame: NSRect(x: 0, y: 0, width: 470, height: 1))
        alert.accessoryView = width
        return alert
    }
}

@MainActor final class DisplayInputSetupView: NSView {
    let typeC: NSTextField
    let hdmi: NSTextField
    let labelFields: [NSTextField]
    let codeFields: [NSTextField]
    private let onHelp: () -> Void
    private let onReset: (() -> Void)?

    static func makeAlert(row: DisplayInputRow, onHelp: @escaping () -> Void, onReset: (() -> Void)? = nil) -> NSAlert {
        let alert = NSAlert()
        alert.icon = NSImage(systemSymbolName: "display", accessibilityDescription: "显示器")
        alert.messageText = "设置 \(row.target.name) 的输入代码"
        alert.informativeText = "显示器 ID：\(row.target.id)\n当前输入代码：\(row.current.map(String.init) ?? "无法读取")\n至少填写前两路端口名称与不同的十进制代码（0–65535），第 3、4 路留空则不启用。保存不会切换输入。"
        alert.addButton(withTitle: "保存"); alert.addButton(withTitle: "取消")
        if row.mapping != nil, onReset != nil {
            alert.addButton(withTitle: "清除映射")
        }
        alert.accessoryView = DisplayInputSetupView(row: row, onHelp: onHelp, onReset: onReset)
        return alert
    }

    init(row: DisplayInputRow, onHelp: @escaping () -> Void, onReset: (() -> Void)? = nil) {
        self.onHelp = onHelp
        self.onReset = onReset
        let ports = row.mapping?.ports ?? []
        let defaults = ["Type-C", "HDMI", "DP / HDMI 2", "主机 4"]
        let labels = (0..<4).map { index -> NSTextField in
            let text = index < ports.count ? ports[index].label : (index < 2 ? defaults[index] : "")
            let field = NSTextField(string: text)
            field.placeholderString = defaults[index]
            field.setAccessibilityLabel("端口 \(index + 1) 名称")
            return field
        }
        let codes = (0..<4).map { index -> NSTextField in
            let text = index < ports.count ? String(ports[index].code) : ""
            let field = NSTextField(string: text)
            field.placeholderString = index < 2 ? "必填，如 15" : "可选代码"
            field.setAccessibilityLabel("端口 \(index + 1) 十进制输入代码")
            return field
        }
        labelFields = labels
        codeFields = codes
        typeC = codes[0]
        hdmi = codes[1]
        super.init(frame: NSRect(x: 0, y: 0, width: 420, height: 184))
        let nameHeader = NSTextField(labelWithString: "端口名称（可自定义主机名）")
        let codeHeader = NSTextField(labelWithString: "输入代码（0–65535）")
        nameHeader.font = .systemFont(ofSize: NSFont.smallSystemFontSize, weight: .medium)
        codeHeader.font = .systemFont(ofSize: NSFont.smallSystemFontSize, weight: .medium)
        nameHeader.textColor = .secondaryLabelColor
        codeHeader.textColor = .secondaryLabelColor
        nameHeader.frame = NSRect(x: 0, y: 162, width: 190, height: 16)
        codeHeader.frame = NSRect(x: 202, y: 162, width: 180, height: 16)
        addSubview(nameHeader)
        addSubview(codeHeader)
        for index in 0..<4 {
            let y = CGFloat(130 - index * 32)
            labels[index].frame = NSRect(x: 0, y: y, width: 190, height: 22)
            codes[index].frame = NSRect(x: 202, y: y, width: 180, height: 22)
            addSubview(labels[index])
            addSubview(codes[index])
        }
        // Keep help as the first NSButton subview for predictable accessibility & test lookup.
        let help = NSButton(title: "如何获取输入代码…", target: self, action: #selector(showHelp))
        help.bezelStyle = .rounded
        help.controlSize = .small
        help.frame = NSRect(x: 0, y: 2, width: 180, height: 25)
        addSubview(help)
    }

    func buildMapping() -> DisplayInputMapping? {
        var result: [DisplayInputPort] = []
        for index in 0..<4 {
            let rawCode = codeFields[index].stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            let rawLabel = labelFields[index].stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if index >= 2 && rawCode.isEmpty && rawLabel.isEmpty { continue }
            guard let code = UInt16(rawCode) else { return nil }
            let label = rawLabel.isEmpty ? (index == 0 ? "Type-C" : index == 1 ? "HDMI" : "端口 \(index + 1)") : rawLabel
            guard let port = DisplayInputPort(label: label, code: code) else { return nil }
            result.append(port)
        }
        return DisplayInputMapping(ports: result)
    }

    required init?(coder: NSCoder) { nil }
    @objc private func showHelp() { onHelp() }
}
