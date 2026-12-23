import CubeCore
import SwiftUI

struct ReleaseGuideView: View {
    @ObservedObject var controller: ReleaseGuideController

    var body: some View {
        VStack(spacing: 0) {
            if let entry = controller.entry, let page = controller.currentPage {
                header(entry: entry)
                Spacer(minLength: 10)
                pageContent(page: page)
                    .id(page.id)
                    .transition(.opacity)
                Spacer(minLength: 12)
                Divider()
                    .opacity(0.35)
                    .padding(.bottom, 14)
                footer(entry: entry)
            }
        }
        .padding(.horizontal, 28)
        .padding(.vertical, 22)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(.easeInOut(duration: 0.18), value: controller.pageIndex)
    }

    private func header(entry: ReleaseGuideEntry) -> some View {
        HStack {
            HStack(spacing: 6) {
                Image(systemName: "sparkles")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.tint)
                Text("v\(entry.version.description) \(entry.badge)")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(.primary.opacity(0.06), in: Capsule())

            Spacer()

            Button("跳过") {
                controller.dismiss()
            }
            .buttonStyle(.plain)
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
    }

    private func pageContent(page: ReleaseGuidePage) -> some View {
        let accent = color(fromHex: page.accentHex)
        return VStack(spacing: 14) {
            ZStack {
                Circle()
                    .fill(
                        LinearGradient(
                            colors: [accent.opacity(0.24), accent.opacity(0.08)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .frame(width: 82, height: 82)
                    .overlay(
                        Circle()
                            .strokeBorder(accent.opacity(0.32), lineWidth: 1)
                    )

                Image(systemName: page.symbol)
                    .font(.system(size: 32, weight: .semibold))
                    .foregroundStyle(accent)
            }
            .padding(.top, 4)

            Text(page.title)
                .font(.system(size: 20, weight: .bold))
                .multilineTextAlignment(.center)

            Text(page.summary)
                .font(.system(size: 13.5))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .lineSpacing(4)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 10)

            Text(page.tip)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(accent)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(accent.opacity(0.10), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)

            if let actionTitle = page.actionTitle, let action = page.action {
                Button(actionTitle) {
                    controller.triggerPageAction(action)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func footer(entry: ReleaseGuideEntry) -> some View {
        HStack {
            HStack(spacing: 6) {
                ForEach(0..<entry.pages.count, id: \.self) { index in
                    Button {
                        controller.pageIndex = index
                    } label: {
                        Capsule()
                            .fill(index == controller.pageIndex ? Color.accentColor : Color.primary.opacity(0.2))
                            .frame(width: index == controller.pageIndex ? 18 : 6, height: 6)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("第 \(index + 1) 页")
                }
            }

            Spacer()

            HStack(spacing: 10) {
                if !controller.isFirstPage {
                    Button("上一步") {
                        controller.goPrevious()
                    }
                    .buttonStyle(.bordered)
                }

                Button(controller.isLastPage ? "开始使用" : "下一步") {
                    controller.goNextOrFinish()
                }
                .buttonStyle(.borderedProminent)
            }
        }
    }

    private func color(fromHex hex: String) -> Color {
        let cleaned = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        guard cleaned.count == 6, let value = UInt64(cleaned, radix: 16) else {
            return .accentColor
        }
        let r = Double((value >> 16) & 0xFF) / 255.0
        let g = Double((value >> 8) & 0xFF) / 255.0
        let b = Double(value & 0xFF) / 255.0
        return Color(red: r, green: g, blue: b)
    }
}
