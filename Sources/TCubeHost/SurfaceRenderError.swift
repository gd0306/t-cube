import Foundation

enum SurfaceRenderError: LocalizedError {
    case metalUnavailable

    var errorDescription: String? { "Metal GPU 设备不可用，无法初始化表面渲染。" }
}
