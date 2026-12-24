import CubeCore
import Metal
import simd

/// Reuses one Metal mesh across all optical layers and streams only vertex buffers.
/// Topology and UVs never change, so movement does not rebuild GPU resources.
@MainActor
final class SlimeShellMesh {
    let mesh: MetalMesh
    private let geometry = SoftGlassGeometry(segments: 32)
    private var deformedPositions: [SIMD3<Float>]
    private var deformedNormals: [SIMD3<Float>]

    init() throws {
        guard let context = MetalRenderContext.shared,
              let mesh = MetalMesh(
                  device: context.device,
                  name: "slime-shell-body",
                  positions: geometry.positions,
                  normals: geometry.normals,
                  uvs: geometry.textureCoordinates,
                  indices: geometry.indices,
                  isDynamic: true
              ) else {
            throw CollectibleShaderError.metalUnavailable
        }
        self.mesh = mesh
        self.deformedPositions = geometry.positions
        self.deformedNormals = geometry.normals
    }

    func update(_ deformation: SlimeDeformation) {
        for index in geometry.positions.indices {
            deformedPositions[index] = deformation.position(geometry.positions[index])
            deformedNormals[index] = deformation.normal(geometry.normals[index], at: geometry.positions[index])
        }
        mesh.updateVertices(positions: deformedPositions, normals: deformedNormals)
    }
}
