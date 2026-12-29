// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "TCube",
    platforms: [.macOS(.v15)],
    products: [
        .library(name: "CubeCore", targets: ["CubeCore"]),
        .library(name: "TCubeHost", targets: ["TCubeHost"]),
        .executable(name: "TCube", targets: ["TCube"]),
    ],
    dependencies: [
        .package(url: "https://github.com/sparkle-project/Sparkle", exact: "2.10.0")
    ],
    targets: [
        .target(name: "CubeCore"),
        .target(name: "DisplayBrightnessBridge", linkerSettings: [.linkedFramework("CoreGraphics"), .linkedFramework("IOKit"), .linkedFramework("CoreFoundation")]),
        .target(
            name: "TCubeHost",
            dependencies: ["CubeCore", "DisplayBrightnessBridge", .product(name: "Sparkle", package: "Sparkle")]
        ),
        .executableTarget(
            name: "TCube",
            dependencies: ["TCubeHost", "CubeCore"],
            linkerSettings: [.unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"])]
        ),
        .testTarget(name: "CubeCoreTests", dependencies: ["CubeCore"]),
        .testTarget(name: "TCubeTests", dependencies: ["TCubeHost", "CubeCore"])
    ]
)
