import AppKit
import CubeCore
import Metal
import MetalKit
import simd

enum MetalSortPass: Int32, Comparable {
    case prePass = 0
    case main = 1
    case postPass = 2
    case planarUI = 3

    static func < (lhs: MetalSortPass, rhs: MetalSortPass) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

struct MetalVertex {
    var position: SIMD3<Float>
    var normal: SIMD3<Float>
    var uv: SIMD2<Float>
}

@MainActor
final class MetalTexture {
    let mtlTexture: MTLTexture
    let width: Int
    let height: Int
    let isPremultiplied: Bool
    let isEncodedSRGB: Bool

    init(mtlTexture: MTLTexture, isPremultiplied: Bool, isEncodedSRGB: Bool = false) {
        self.mtlTexture = mtlTexture
        self.width = mtlTexture.width
        self.height = mtlTexture.height
        self.isPremultiplied = isPremultiplied
        self.isEncodedSRGB = isEncodedSRGB
    }
}

@MainActor
final class MetalMesh {
    let name: String
    let vertexBuffer: MTLBuffer
    let indexBuffer: MTLBuffer
    let vertexCount: Int
    let indexCount: Int
    let isDynamic: Bool

    init?(
        device: MTLDevice,
        name: String,
        positions: [SIMD3<Float>],
        normals: [SIMD3<Float>],
        uvs: [SIMD2<Float>],
        indices: [UInt32],
        isDynamic: Bool = false
    ) {
        guard !positions.isEmpty, positions.count == normals.count, positions.count == uvs.count, !indices.isEmpty else {
            return nil
        }
        var vertices: [MetalVertex] = []
        vertices.reserveCapacity(positions.count)
        for index in positions.indices {
            vertices.append(MetalVertex(position: positions[index], normal: normals[index], uv: uvs[index]))
        }
        let vertexByteCount = vertices.count * MemoryLayout<MetalVertex>.stride
        let indexByteCount = indices.count * MemoryLayout<UInt32>.stride
        guard let vBuf = device.makeBuffer(bytes: vertices, length: vertexByteCount, options: .storageModeShared),
              let iBuf = device.makeBuffer(bytes: indices, length: indexByteCount, options: .storageModeShared) else {
            return nil
        }
        self.name = name
        self.vertexBuffer = vBuf
        self.indexBuffer = iBuf
        self.vertexCount = vertices.count
        self.indexCount = indices.count
        self.isDynamic = isDynamic
    }

    func updateVertices(positions: [SIMD3<Float>], normals: [SIMD3<Float>]) {
        guard positions.count == vertexCount, normals.count == vertexCount else { return }
        let pointer = vertexBuffer.contents().bindMemory(to: MetalVertex.self, capacity: vertexCount)
        for index in 0..<vertexCount {
            pointer[index].position = positions[index]
            pointer[index].normal = normals[index]
        }
    }

    func readPositions() -> [SIMD3<Float>] {
        let pointer = vertexBuffer.contents().bindMemory(to: MetalVertex.self, capacity: vertexCount)
        var result: [SIMD3<Float>] = []
        result.reserveCapacity(vertexCount)
        for index in 0..<vertexCount {
            result.append(pointer[index].position)
        }
        return result
    }

    static func sphere(device: MTLDevice, name: String, radius: Float, rings: Int = 20, sectors: Int = 32) -> MetalMesh? {
        var positions: [SIMD3<Float>] = []
        var normals: [SIMD3<Float>] = []
        var uvs: [SIMD2<Float>] = []
        var indices: [UInt32] = []
        for r in 0...rings {
            let v = Float(r) / Float(rings)
            let theta = v * .pi
            let sinT = sin(theta)
            let cosT = cos(theta)
            for s in 0...sectors {
                let u = Float(s) / Float(sectors)
                let phi = u * 2 * .pi
                let normal = SIMD3<Float>(sinT * cos(phi), cosT, sinT * sin(phi))
                positions.append(normal * radius)
                normals.append(normal)
                uvs.append(SIMD2(u, 1 - v))
            }
        }
        let stride = UInt32(sectors + 1)
        for r in 0..<rings {
            for s in 0..<sectors {
                let a = UInt32(r) * stride + UInt32(s)
                let b = a + 1
                let c = a + stride
                let d = c + 1
                indices.append(contentsOf: [a, c, b, b, c, d])
            }
        }
        return MetalMesh(device: device, name: name, positions: positions, normals: normals, uvs: uvs, indices: indices)
    }
}

struct MetalMaterial {
    enum Kind: Equatable {
        case unlit
        case glass(slime: Bool)
    }

    enum FaceCulling: Equatable {
        case none
        case back
        case front
    }

    enum WrapMode: Equatable {
        case clamp
        case repeatUClampV
    }

    var kind: Kind = .unlit
    var texture: MetalTexture?
    var tint: NSColor = .white
    var uvOffset: SIMD2<Float> = .zero
    var opacity: Float = 1.0
    var faceCulling: FaceCulling = .back
    var readsDepth: Bool = true
    var writesDepth: Bool = false
    var wrapMode: WrapMode = .clamp
}

@MainActor
final class MetalSceneNode {
    var name: String
    weak var parent: MetalSceneNode?
    private(set) var children: [MetalSceneNode] = []
    var position: SIMD3<Float> = .zero
    var orientation: simd_quatf = simd_quatf(real: 1, imag: .zero)
    var scale: SIMD3<Float> = SIMD3(repeating: 1)
    var isEnabled: Bool = true
    var opacity: Float = 1.0
    var mesh: MetalMesh?
    var material: MetalMaterial?
    var sortPass: MetalSortPass = .main
    var sortOrder: Int32 = 0

    init(name: String = "", mesh: MetalMesh? = nil, material: MetalMaterial? = nil) {
        self.name = name
        self.mesh = mesh
        self.material = material
    }

    func addChild(_ child: MetalSceneNode) {
        child.removeFromParent()
        child.parent = self
        children.append(child)
    }

    func removeFromParent() {
        guard let parent else { return }
        parent.children.removeAll { $0 === self }
        self.parent = nil
    }

    func findNode(named target: String) -> MetalSceneNode? {
        if name == target { return self }
        for child in children {
            if let found = child.findNode(named: target) {
                return found
            }
        }
        return nil
    }

    func findEntity(named target: String) -> MetalSceneNode? {
        findNode(named: target)
    }

    var localTransform: simd_float4x4 {
        var matrix = simd_float4x4(orientation)
        matrix.columns.0 *= scale.x
        matrix.columns.1 *= scale.y
        matrix.columns.2 *= scale.z
        matrix.columns.3 = SIMD4(position.x, position.y, position.z, 1)
        return matrix
    }

    var worldTransform: simd_float4x4 {
        if let parent {
            return simd_mul(parent.worldTransform, localTransform)
        }
        return localTransform
    }

    func convert(position point: SIMD3<Float>, to reference: MetalSceneNode?) -> SIMD3<Float> {
        let world4 = simd_mul(worldTransform, SIMD4(point.x, point.y, point.z, 1))
        guard let reference else {
            return SIMD3(world4.x, world4.y, world4.z)
        }
        let local4 = simd_mul(reference.worldTransform.inverse, world4)
        return SIMD3(local4.x, local4.y, local4.z)
    }

    func convert(position point: SIMD3<Float>, from reference: MetalSceneNode?) -> SIMD3<Float> {
        let world4: SIMD4<Float>
        if let reference {
            world4 = simd_mul(reference.worldTransform, SIMD4(point.x, point.y, point.z, 1))
        } else {
            world4 = SIMD4(point.x, point.y, point.z, 1)
        }
        let local4 = simd_mul(worldTransform.inverse, world4)
        return SIMD3(local4.x, local4.y, local4.z)
    }

    func convert(direction vector: SIMD3<Float>, from reference: MetalSceneNode?) -> SIMD3<Float> {
        let world4: SIMD4<Float>
        if let reference {
            world4 = simd_mul(reference.worldTransform, SIMD4(vector.x, vector.y, vector.z, 0))
        } else {
            world4 = SIMD4(vector.x, vector.y, vector.z, 0)
        }
        let local4 = simd_mul(worldTransform.inverse, world4)
        return SIMD3(local4.x, local4.y, local4.z)
    }
}

struct MetalCamera {
    var position: SIMD3<Float> = [0, 0, 3.45]
    var fovYDegrees: Float = 32
    var nearZ: Float = 0.05
    var farZ: Float = 20.0

    var viewMatrix: simd_float4x4 {
        var m = matrix_identity_float4x4
        m.columns.3 = SIMD4(-position.x, -position.y, -position.z, 1)
        return m
    }

    func projectionMatrix(aspect: Float) -> simd_float4x4 {
        let safeAspect = max(0.01, aspect)
        let ys = 1.0 / tan(fovYDegrees * .pi / 360.0)
        let xs = ys / safeAspect
        let zs = farZ / (nearZ - farZ)
        let wz = nearZ * zs
        return simd_float4x4(
            SIMD4(xs, 0, 0, 0),
            SIMD4(0, ys, 0, 0),
            SIMD4(0, 0, zs, -1),
            SIMD4(0, 0, wz, 0)
        )
    }

    func ray(through point: NSPoint, in size: NSSize) -> (origin: SIMD3<Float>, direction: SIMD3<Float>)? {
        guard size.width > 0, size.height > 0 else { return nil }
        let aspect = Float(size.width / size.height)
        let ys = 1.0 / tan(fovYDegrees * .pi / 360.0)
        let xs = ys / max(0.01, aspect)
        let ndcX = Float(point.x / size.width) * 2 - 1
        let ndcY = Float(point.y / size.height) * 2 - 1
        let direction = simd_normalize(SIMD3<Float>(ndcX / xs, ndcY / ys, -1))
        return (origin: position, direction: direction)
    }

    func project(_ worldPoint: SIMD3<Float>, in size: NSSize) -> NSPoint? {
        guard size.width > 0, size.height > 0 else { return nil }
        let aspect = Float(size.width / size.height)
        let vp = simd_mul(projectionMatrix(aspect: aspect), viewMatrix)
        let clip = simd_mul(vp, SIMD4(worldPoint.x, worldPoint.y, worldPoint.z, 1))
        guard clip.w > 0.0001 else { return nil }
        let ndc = SIMD3(clip.x, clip.y, clip.z) / clip.w
        let x = CGFloat((ndc.x + 1) * 0.5) * size.width
        let y = CGFloat((ndc.y + 1) * 0.5) * size.height
        return NSPoint(x: x, y: y)
    }
}

private struct MetalDrawUniforms {
    var modelMatrix: simd_float4x4
    var viewProjectionMatrix: simd_float4x4
    var normalMatrix: simd_float4x4
    var cameraPosition: SIMD4<Float>
    var tintLinear: SIMD4<Float>
    var uvOffsetAndFlags: SIMD4<Float> // x: uvOffset.x, y: uvOffset.y, z: hasTexture, w: isPremultiplied
    var params: SIMD4<Float>           // x: opacity, y: isSlime, z: studioBoost, w: isEncodedSRGB
}

@MainActor
final class MetalRenderContext {
    static let sampleCount = 4
    static let outputPixelFormat: MTLPixelFormat = .bgra8Unorm_srgb
    static let depthPixelFormat: MTLPixelFormat = .depth32Float

    static let shared: MetalRenderContext? = MetalRenderContext()

    let device: MTLDevice
    let commandQueue: MTLCommandQueue
    let unlitPipeline: MTLRenderPipelineState
    let glassPipeline: MTLRenderPipelineState
    let depthNone: MTLDepthStencilState
    let depthReadOnly: MTLDepthStencilState
    let depthWriteOnly: MTLDepthStencilState
    let depthReadWrite: MTLDepthStencilState
    let clampSampler: MTLSamplerState
    let repeatUClampVSampler: MTLSamplerState
    let fallbackTexture: MTLTexture

    private init?() {
        guard let device = MTLCreateSystemDefaultDevice(),
              let commandQueue = device.makeCommandQueue() else { return nil }
        self.device = device
        self.commandQueue = commandQueue

        let library: MTLLibrary
        do {
            library = try device.makeLibrary(source: Self.shaderSource, options: nil)
        } catch {
            return nil
        }
        guard let vertexFn = library.makeFunction(name: "cubeVertex"),
              let unlitFn = library.makeFunction(name: "cubeUnlitFragment"),
              let glassFn = library.makeFunction(name: "cubeGlassFragment") else {
            return nil
        }

        let vertexDescriptor = MTLVertexDescriptor()
        vertexDescriptor.attributes[0].format = .float3
        vertexDescriptor.attributes[0].offset = MemoryLayout<MetalVertex>.offset(of: \.position) ?? 0
        vertexDescriptor.attributes[0].bufferIndex = 0
        vertexDescriptor.attributes[1].format = .float3
        vertexDescriptor.attributes[1].offset = MemoryLayout<MetalVertex>.offset(of: \.normal) ?? 16
        vertexDescriptor.attributes[1].bufferIndex = 0
        vertexDescriptor.attributes[2].format = .float2
        vertexDescriptor.attributes[2].offset = MemoryLayout<MetalVertex>.offset(of: \.uv) ?? 32
        vertexDescriptor.attributes[2].bufferIndex = 0
        vertexDescriptor.layouts[0].stride = MemoryLayout<MetalVertex>.stride

        func makeScenePipeline(fragment: MTLFunction) -> MTLRenderPipelineState? {
            let desc = MTLRenderPipelineDescriptor()
            desc.vertexFunction = vertexFn
            desc.fragmentFunction = fragment
            desc.vertexDescriptor = vertexDescriptor
            desc.rasterSampleCount = Self.sampleCount
            desc.colorAttachments[0].pixelFormat = Self.outputPixelFormat
            desc.colorAttachments[0].isBlendingEnabled = true
            desc.colorAttachments[0].rgbBlendOperation = .add
            desc.colorAttachments[0].alphaBlendOperation = .add
            desc.colorAttachments[0].sourceRGBBlendFactor = .one
            desc.colorAttachments[0].destinationRGBBlendFactor = .oneMinusSourceAlpha
            desc.colorAttachments[0].sourceAlphaBlendFactor = .one
            desc.colorAttachments[0].destinationAlphaBlendFactor = .oneMinusSourceAlpha
            desc.depthAttachmentPixelFormat = Self.depthPixelFormat
            return try? device.makeRenderPipelineState(descriptor: desc)
        }

        guard let unlit = makeScenePipeline(fragment: unlitFn),
              let glass = makeScenePipeline(fragment: glassFn) else {
            return nil
        }
        self.unlitPipeline = unlit
        self.glassPipeline = glass

        func makeDepth(read: Bool, write: Bool) -> MTLDepthStencilState? {
            let desc = MTLDepthStencilDescriptor()
            desc.depthCompareFunction = read ? .lessEqual : .always
            desc.isDepthWriteEnabled = write
            return device.makeDepthStencilState(descriptor: desc)
        }
        guard let dNone = makeDepth(read: false, write: false),
              let dRead = makeDepth(read: true, write: false),
              let dWrite = makeDepth(read: false, write: true),
              let dReadWrite = makeDepth(read: true, write: true) else {
            return nil
        }
        self.depthNone = dNone
        self.depthReadOnly = dRead
        self.depthWriteOnly = dWrite
        self.depthReadWrite = dReadWrite

        let clampDesc = MTLSamplerDescriptor()
        clampDesc.minFilter = .linear
        clampDesc.magFilter = .linear
        clampDesc.sAddressMode = .clampToEdge
        clampDesc.tAddressMode = .clampToEdge
        let repeatDesc = MTLSamplerDescriptor()
        repeatDesc.minFilter = .linear
        repeatDesc.magFilter = .linear
        repeatDesc.sAddressMode = .repeat
        repeatDesc.tAddressMode = .clampToEdge
        guard let clamp = device.makeSamplerState(descriptor: clampDesc),
              let repeatU = device.makeSamplerState(descriptor: repeatDesc) else {
            return nil
        }
        self.clampSampler = clamp
        self.repeatUClampVSampler = repeatU

        let texDesc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba8Unorm,
            width: 1,
            height: 1,
            mipmapped: false
        )
        texDesc.usage = .shaderRead
        guard let fallback = device.makeTexture(descriptor: texDesc) else { return nil }
        var white: [UInt8] = [255, 255, 255, 255]
        fallback.replace(region: MTLRegionMake2D(0, 0, 1, 1), mipmapLevel: 0, withBytes: &white, bytesPerRow: 4)
        self.fallbackTexture = fallback
    }

    func depthState(readsDepth: Bool, writesDepth: Bool) -> MTLDepthStencilState {
        switch (readsDepth, writesDepth) {
        case (false, false): depthNone
        case (true, false): depthReadOnly
        case (false, true): depthWriteOnly
        case (true, true): depthReadWrite
        }
    }

    func makeTexture(rgbaBytes: [UInt8], width: Int, height: Int, srgb: Bool = true, premultiplied: Bool = false) -> MetalTexture? {
        guard width > 0, height > 0, rgbaBytes.count == width * height * 4 else { return nil }
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: srgb ? .rgba8Unorm_srgb : .rgba8Unorm,
            width: width,
            height: height,
            mipmapped: false
        )
        descriptor.usage = .shaderRead
        descriptor.storageMode = .shared
        guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
        rgbaBytes.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            texture.replace(
                region: MTLRegionMake2D(0, 0, width, height),
                mipmapLevel: 0,
                withBytes: base,
                bytesPerRow: width * 4
            )
        }
        return MetalTexture(mtlTexture: texture, isPremultiplied: premultiplied)
    }

    func makeTexture(from cgImage: CGImage, srgb: Bool = true) -> MetalTexture? {
        let width = cgImage.width
        let height = cgImage.height
        guard width > 0, height > 0 else { return nil }
        // Preserve straight-alpha RGBA8 byte buffers directly (e.g. `IconTexture.preparedImage`
        // color-padded icon atlases) so edge color bleed is not zeroed by premultiplication.
        let order = cgImage.bitmapInfo.intersection(.byteOrderMask)
        if cgImage.bitsPerComponent == 8,
           cgImage.bitsPerPixel == 32,
           cgImage.alphaInfo == .last,
           order == .byteOrder32Big || order == CGBitmapInfo(rawValue: 0),
           let data = cgImage.dataProvider?.data {
            let length = CFDataGetLength(data)
            let bytesPerRow = cgImage.bytesPerRow
            if bytesPerRow >= width * 4, length >= bytesPerRow * height {
                let descriptor = MTLTextureDescriptor.texture2DDescriptor(
                    pixelFormat: srgb ? .rgba8Unorm_srgb : .rgba8Unorm,
                    width: width,
                    height: height,
                    mipmapped: false
                )
                descriptor.usage = .shaderRead
                descriptor.storageMode = .shared
                if let texture = device.makeTexture(descriptor: descriptor),
                   let base = CFDataGetBytePtr(data) {
                    texture.replace(
                        region: MTLRegionMake2D(0, 0, width, height),
                        mipmapLevel: 0,
                        withBytes: base,
                        bytesPerRow: bytesPerRow
                    )
                    return MetalTexture(mtlTexture: texture, isPremultiplied: false)
                }
            }
        }

        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                  data: &bytes,
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bytesPerRow: width * 4,
                  space: colorSpace,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
              ) else {
            return nil
        }
        context.clear(CGRect(x: 0, y: 0, width: width, height: height))
        context.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
        for offset in stride(from: 0, to: bytes.count, by: 4) {
            let alpha = Int(bytes[offset + 3])
            if alpha > 0 && alpha < 255 {
                for c in 0..<3 {
                    bytes[offset + c] = UInt8(min(255, (Int(bytes[offset + c]) * 255 + alpha / 2) / alpha))
                }
            }
        }
        return makeTexture(rgbaBytes: bytes, width: width, height: height, srgb: srgb, premultiplied: false)
    }

    static func srgbToLinear(_ c: CGFloat) -> Float {
        let v = Float(max(0, min(1, c)))
        return v <= 0.04045 ? (v / 12.92) : pow((v + 0.055) / 1.055, 2.4)
    }

    static func linearColor(from nsColor: NSColor) -> SIMD4<Float> {
        let rgb = nsColor.usingColorSpace(.sRGB) ?? nsColor
        return SIMD4(
            srgbToLinear(rgb.redComponent),
            srgbToLinear(rgb.greenComponent),
            srgbToLinear(rgb.blueComponent),
            Float(max(0, min(1, rgb.alphaComponent)))
        )
    }

    static func linearClearColor(from nsColor: NSColor) -> MTLClearColor {
        let c = linearColor(from: nsColor)
        return MTLClearColor(
            red: Double(c.x * c.w),
            green: Double(c.y * c.w),
            blue: Double(c.z * c.w),
            alpha: Double(c.w)
        )
    }

    private struct DrawItem {
        let mesh: MetalMesh
        let material: MetalMaterial
        let worldTransform: simd_float4x4
        let effectiveOpacity: Float
        let sortPass: MetalSortPass
        let sortOrder: Int32
        let insertionIndex: Int
    }

    private func collectDrawItems(
        from node: MetalSceneNode,
        parentWorld: simd_float4x4,
        parentOpacity: Float,
        into items: inout [DrawItem]
    ) {
        guard node.isEnabled else { return }
        let world = simd_mul(parentWorld, node.localTransform)
        let opacity = parentOpacity * node.opacity
        if opacity > 0.0005, let mesh = node.mesh, let material = node.material {
            items.append(DrawItem(
                mesh: mesh,
                material: material,
                worldTransform: world,
                effectiveOpacity: opacity * material.opacity,
                sortPass: node.sortPass,
                sortOrder: node.sortOrder,
                insertionIndex: items.count
            ))
        }
        for child in node.children {
            collectDrawItems(from: child, parentWorld: world, parentOpacity: opacity, into: &items)
        }
    }

    func encodeScene(
        root: MetalSceneNode,
        camera: MetalCamera,
        viewportSize: CGSize,
        renderPassDescriptor: MTLRenderPassDescriptor,
        commandBuffer: MTLCommandBuffer,
        clearColor: NSColor,
        studioLightBoost: Float = 0
    ) {
        let width = Int(viewportSize.width.rounded())
        let height = Int(viewportSize.height.rounded())
        guard width > 0, height > 0 else { return }

        renderPassDescriptor.colorAttachments[0].clearColor = Self.linearClearColor(from: clearColor)
        renderPassDescriptor.colorAttachments[0].loadAction = .clear
        renderPassDescriptor.depthAttachment.clearDepth = 1.0
        renderPassDescriptor.depthAttachment.loadAction = .clear
        renderPassDescriptor.depthAttachment.storeAction = .dontCare

        guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: renderPassDescriptor) else { return }
        var items: [DrawItem] = []
        items.reserveCapacity(24)
        collectDrawItems(from: root, parentWorld: matrix_identity_float4x4, parentOpacity: 1.0, into: &items)
        items.sort { lhs, rhs in
            if lhs.sortPass != rhs.sortPass { return lhs.sortPass < rhs.sortPass }
            if lhs.sortOrder != rhs.sortOrder { return lhs.sortOrder < rhs.sortOrder }
            return lhs.insertionIndex < rhs.insertionIndex
        }

        let aspect = Float(width) / Float(max(1, height))
        let viewProj = simd_mul(camera.projectionMatrix(aspect: aspect), camera.viewMatrix)

        for item in items {
            guard item.effectiveOpacity > 0.0005 else { continue }
            let material = item.material
            let isSlime: Float
            switch material.kind {
            case .unlit:
                encoder.setRenderPipelineState(unlitPipeline)
                isSlime = 0
            case .glass(let slime):
                encoder.setRenderPipelineState(glassPipeline)
                isSlime = slime ? 1 : 0
            }

            encoder.setDepthStencilState(depthState(readsDepth: material.readsDepth, writesDepth: material.writesDepth))
            switch material.faceCulling {
            case .none: encoder.setCullMode(.none)
            case .back: encoder.setCullMode(.back)
            case .front: encoder.setCullMode(.front)
            }
            encoder.setFrontFacing(.counterClockwise)

            let normal3 = simd_float3x3(
                SIMD3(item.worldTransform.columns.0.x, item.worldTransform.columns.0.y, item.worldTransform.columns.0.z),
                SIMD3(item.worldTransform.columns.1.x, item.worldTransform.columns.1.y, item.worldTransform.columns.1.z),
                SIMD3(item.worldTransform.columns.2.x, item.worldTransform.columns.2.y, item.worldTransform.columns.2.z)
            ).inverse.transpose
            let normal4 = simd_float4x4(
                SIMD4(normal3.columns.0, 0),
                SIMD4(normal3.columns.1, 0),
                SIMD4(normal3.columns.2, 0),
                SIMD4(0, 0, 0, 1)
            )

            var uniforms = MetalDrawUniforms(
                modelMatrix: item.worldTransform,
                viewProjectionMatrix: viewProj,
                normalMatrix: normal4,
                cameraPosition: SIMD4(camera.position, 1),
                tintLinear: Self.linearColor(from: material.tint),
                uvOffsetAndFlags: SIMD4(
                    material.uvOffset.x,
                    material.uvOffset.y,
                    material.texture != nil ? 1 : 0,
                    material.texture?.isPremultiplied == true ? 1 : 0
                ),
                params: SIMD4(
                    item.effectiveOpacity,
                    isSlime,
                    studioLightBoost,
                    material.texture?.isEncodedSRGB == true ? 1 : 0
                )
            )

            encoder.setVertexBuffer(item.mesh.vertexBuffer, offset: 0, index: 0)
            encoder.setVertexBytes(&uniforms, length: MemoryLayout<MetalDrawUniforms>.stride, index: 1)
            encoder.setFragmentBytes(&uniforms, length: MemoryLayout<MetalDrawUniforms>.stride, index: 1)
            encoder.setFragmentTexture(material.texture?.mtlTexture ?? fallbackTexture, index: 0)
            encoder.setFragmentSamplerState(material.wrapMode == .repeatUClampV ? repeatUClampVSampler : clampSampler, index: 0)
            encoder.drawIndexedPrimitives(
                type: .triangle,
                indexCount: item.mesh.indexCount,
                indexType: .uint32,
                indexBuffer: item.mesh.indexBuffer,
                indexBufferOffset: 0
            )
        }
        encoder.endEncoding()
    }

    func renderSnapshot(
        root: MetalSceneNode,
        camera: MetalCamera,
        pointSize: NSSize,
        scaleFactor: CGFloat,
        clearColor: NSColor,
        studioLightBoost: Float = 0,
        beforeRender: ((MTLCommandBuffer) -> Void)? = nil
    ) -> NSImage? {
        let scale = max(1, scaleFactor)
        let pixelWidth = max(1, Int((pointSize.width * scale).rounded()))
        let pixelHeight = max(1, Int((pointSize.height * scale).rounded()))

        let msaaDesc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: Self.outputPixelFormat,
            width: pixelWidth,
            height: pixelHeight,
            mipmapped: false
        )
        msaaDesc.textureType = .type2DMultisample
        msaaDesc.sampleCount = Self.sampleCount
        msaaDesc.usage = .renderTarget
        msaaDesc.storageMode = .private

        let outDesc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: Self.outputPixelFormat,
            width: pixelWidth,
            height: pixelHeight,
            mipmapped: false
        )
        outDesc.usage = [.renderTarget, .shaderRead]
        outDesc.storageMode = .shared

        let depthDesc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: Self.depthPixelFormat,
            width: pixelWidth,
            height: pixelHeight,
            mipmapped: false
        )
        depthDesc.textureType = .type2DMultisample
        depthDesc.sampleCount = Self.sampleCount
        depthDesc.usage = .renderTarget
        depthDesc.storageMode = .private

        guard let msaaColor = device.makeTexture(descriptor: msaaDesc),
              let outTex = device.makeTexture(descriptor: outDesc),
              let msaaDepth = device.makeTexture(descriptor: depthDesc),
              let commandBuffer = commandQueue.makeCommandBuffer() else {
            return nil
        }

        beforeRender?(commandBuffer)

        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = msaaColor
        pass.colorAttachments[0].resolveTexture = outTex
        pass.colorAttachments[0].storeAction = .multisampleResolve
        pass.depthAttachment.texture = msaaDepth

        encodeScene(
            root: root,
            camera: camera,
            viewportSize: CGSize(width: pixelWidth, height: pixelHeight),
            renderPassDescriptor: pass,
            commandBuffer: commandBuffer,
            clearColor: clearColor,
            studioLightBoost: studioLightBoost
        )

        commandBuffer.commit()
        commandBuffer.waitUntilCompleted()

        let bytesPerRow = pixelWidth * 4
        var bgra = [UInt8](repeating: 0, count: bytesPerRow * pixelHeight)
        outTex.getBytes(&bgra, bytesPerRow: bytesPerRow, from: MTLRegionMake2D(0, 0, pixelWidth, pixelHeight), mipmapLevel: 0)

        let data = Data(bgra)
        guard let provider = CGDataProvider(data: data as CFData),
              let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let cgImage = CGImage(
                  width: pixelWidth,
                  height: pixelHeight,
                  bitsPerComponent: 8,
                  bitsPerPixel: 32,
                  bytesPerRow: bytesPerRow,
                  space: colorSpace,
                  bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue),
                  provider: provider,
                  decode: nil,
                  shouldInterpolate: true,
                  intent: .defaultIntent
              ) else {
            return nil
        }
        return NSImage(cgImage: cgImage, size: pointSize)
    }

    private static let shaderSource = """
    #include <metal_stdlib>
    using namespace metal;

    struct VertexIn {
        float3 position [[attribute(0)]];
        float3 normal   [[attribute(1)]];
        float2 uv       [[attribute(2)]];
    };

    struct VertexOut {
        float4 clipPos     [[position]];
        float3 worldPos;
        float3 worldNormal;
        float2 uv;
    };

    struct DrawUniforms {
        float4x4 modelMatrix;
        float4x4 viewProjectionMatrix;
        float4x4 normalMatrix;
        float4 cameraPosition;
        float4 tintLinear;
        float4 uvOffsetAndFlags;
        float4 params;
    };

    static float3 srgbToLinear(float3 c) {
        float3 clamped = clamp(c, 0.0, 1.0);
        float3 low = clamped / 12.92;
        float3 high = pow((clamped + 0.055) / 1.055, float3(2.4));
        return select(high, low, clamped <= float3(0.04045));
    }

    static float3 linearToSRGB(float3 c) {
        float3 clamped = clamp(c, 0.0, 1.0);
        float3 low = clamped * 12.92;
        float3 high = 1.055 * pow(clamped, float3(1.0 / 2.4)) - 0.055;
        return select(high, low, clamped <= float3(0.0031308));
    }

    vertex VertexOut cubeVertex(VertexIn in [[stage_in]], constant DrawUniforms &u [[buffer(1)]]) {
        VertexOut out;
        float4 world = u.modelMatrix * float4(in.position, 1.0);
        out.clipPos = u.viewProjectionMatrix * world;
        out.worldPos = world.xyz;
        out.worldNormal = normalize((u.normalMatrix * float4(in.normal, 0.0)).xyz);
        out.uv = in.uv;
        return out;
    }

    fragment float4 cubeUnlitFragment(
        VertexOut in [[stage_in]],
        constant DrawUniforms &u [[buffer(1)]],
        texture2d<float> colorTex [[texture(0)]],
        sampler samp [[sampler(0)]]
    ) {
        float opacity = clamp(u.params.x, 0.0, 1.0);
        float4 tint = u.tintLinear;
        bool hasTexture = u.uvOffsetAndFlags.z > 0.5;
        bool isPremultiplied = u.uvOffsetAndFlags.w > 0.5;

        if (!hasTexture) {
            float a = clamp(tint.a * opacity, 0.0, 1.0);
            return float4(tint.rgb * a, a);
        }

        float2 uv = float2(in.uv.x + u.uvOffsetAndFlags.x, 1.0 - (in.uv.y + u.uvOffsetAndFlags.y));
        float4 tex = colorTex.sample(samp, uv);

        float a = clamp(tex.a * tint.a * opacity, 0.0, 1.0);
        float3 straight = isPremultiplied ? (tex.a > 0.0001 ? tex.rgb / tex.a : float3(0.0)) : tex.rgb;
        bool isEncodedSRGB = u.params.w > 0.5;
        float3 linearRGB = (isEncodedSRGB ? srgbToLinear(straight) : straight) * tint.rgb;
        return float4(linearRGB * a, a);
    }

    static float ggxSpec(float3 N, float3 V, float3 L, float roughness) {
        float3 H = normalize(V + L);
        float ndoth = max(dot(N, H), 0.0);
        float ndotl = max(dot(N, L), 0.0);
        float ndotv = max(dot(N, V), 0.001);
        float a = max(roughness * roughness, 0.008);
        float a2 = a * a;
        float denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
        float D = a2 / (3.14159265 * denom * denom);
        float k = (roughness + 1.0);
        k = (k * k) / 8.0;
        float G = (ndotl / (ndotl * (1.0 - k) + k)) * (ndotv / (ndotv * (1.0 - k) + k));
        return (D * G) / max(4.0 * ndotv * ndotl, 0.001) * ndotl;
    }

    fragment float4 cubeGlassFragment(
        VertexOut in [[stage_in]],
        constant DrawUniforms &u [[buffer(1)]]
    ) {
        float opacity = clamp(u.params.x, 0.0, 1.0);
        bool isSlime = u.params.y > 0.5;
        float3 N = normalize(in.worldNormal);
        float3 V = normalize(u.cameraPosition.xyz - in.worldPos);
        if (dot(N, V) < 0.0) { N = -N; }
        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, isSlime ? 2.4 : 3.0);

        float3 L1 = normalize(float3(-2.0, 4.0, 4.0));
        float3 L2 = normalize(float3(3.0, -2.0, 1.0));
        float3 R = reflect(-V, N);
        float skyGrad = smoothstep(-0.20, 0.85, R.y);
        float topLight = smoothstep(-0.1, 0.9, N.y);

        if (isSlime) {
            // Replicates RealityKit studio IBL + clearcoat=1.0 + specular=0.50 on translucent gel shell.
            float spec1 = ggxSpec(N, V, L1, 0.10);
            float spec2 = ggxSpec(N, V, L2, 0.16);
            float coat1 = ggxSpec(N, V, L1, 0.065);
            float upperArc = pow(max(dot(R, normalize(float3(-0.32, 0.86, 0.38))), 0.0), 4.0);
            float3 studioEnv = mix(float3(0.05, 0.07, 0.11), float3(0.82, 0.89, 1.0), skyGrad);
            float3 diffuseLit = u.tintLinear.rgb * (0.40 + 0.85 * max(dot(N, L1), 0.0) + 0.30 * max(dot(N, L2), 0.0) + 0.45 * topLight);
            float baseAlpha = clamp(u.tintLinear.a * opacity, 0.0, 1.0);

            float3 envReflect = studioEnv * (0.06 + 0.78 * fresnel + 0.32 * upperArc) * opacity;
            float3 specReflect = float3(0.96, 0.99, 1.0) * clamp(spec1 * 0.28 + spec2 * 0.10 + coat1 * 0.75, 0.0, 2.2) * opacity;
            float outAlpha = clamp(baseAlpha + fresnel * 0.16 * opacity + min(coat1 * 0.12, 0.20) * opacity, 0.0, 0.88);
            float3 premulLinear = diffuseLit * baseAlpha + envReflect + specReflect;
            return float4(premulLinear, outAlpha);
        } else {
            // Clear optical glass shell matching RealityKit PhysicallyBasedMaterial (specular=0.02, clearcoat=0.025).
            float spec1 = ggxSpec(N, V, L1, 0.20);
            float spec2 = ggxSpec(N, V, L2, 0.24);
            float studioBoost = clamp(u.params.z, 0.0, 2.0);
            float baseAlpha = clamp(u.tintLinear.a * opacity * (1.0 + 0.10 * fresnel), 0.0, 0.65);
            float3 specReflect = float3(0.92, 0.96, 1.0) * clamp(spec1 * 0.05 + spec2 * 0.022, 0.0, 0.45) * (1.0 + 3.0 * studioBoost) * opacity;
            float3 rimReflect = float3(0.88, 0.94, 1.0) * fresnel * (0.016 + 0.026 * skyGrad + 0.28 * studioBoost) * opacity;
            float outAlpha = clamp(baseAlpha + (0.04 * studioBoost) * opacity, 0.0, 0.72);
            float3 premulLinear = u.tintLinear.rgb * baseAlpha + specReflect + rimReflect;
            return float4(premulLinear, outAlpha);
        }
    }
    """
}
