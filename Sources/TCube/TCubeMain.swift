import Foundation
import CubeCore
import TCubeHost

private let embeddedBuildSignature = "TCUBE_BUILD_SIGNATURE:channel=community;platform=macos;features="

@main
enum TCubeApp {
    @MainActor static func main() {
        let args = Array(CommandLine.arguments.dropFirst())
        if let idx = args.firstIndex(of: "--verify-build-channel") {
            let expected = args.indices.contains(idx + 1) ? args[idx + 1] : ""
            if expected == DistributionChannel.community.rawValue {
                print(embeddedBuildSignature)
                Foundation.exit(0)
            }
            fputs("Build channel mismatch: binary is community, expected '\(expected)'.\n", stderr)
            Foundation.exit(1)
        }
        withExtendedLifetime(embeddedBuildSignature) {
            TCubeHostBootstrap.run(distribution: .community, extensions: [])
        }
    }
}
