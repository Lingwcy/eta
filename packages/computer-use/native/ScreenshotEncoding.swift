import CoreGraphics
import Foundation
import ImageIO

// The reported size maps model coordinates back to the window, so it must be the exact pixel
// size of the encoded image. AppKit's lockFocus renders at the display's backing scale and
// produced images twice as large as reported; draw into a bitmap of explicit size instead.
enum ScreenshotEncoding {
  struct Result {
    let base64: String
    let mime: String
    let width: Int
    let height: Int
  }

  static func encode(_ image: CGImage, budget: Int, quality: Double) throws -> Result {
    let png = try data(image, type: "public.png", quality: nil).base64EncodedString()
    if png.count <= budget {
      return Result(base64: png, mime: "image/png", width: image.width, height: image.height)
    }
    var width = image.width
    var height = image.height
    for attempt in 0..<5 {
      if attempt > 0 {
        width = max(1, width / 2)
        height = max(1, height / 2)
      }
      let jpeg = try data(resized(image, width, height), type: "public.jpeg", quality: quality)
        .base64EncodedString()
      if jpeg.count <= budget {
        return Result(base64: jpeg, mime: "image/jpeg", width: width, height: height)
      }
    }
    throw BridgeError("截图无法满足模型图片大小限制")
  }

  private static func resized(_ image: CGImage, _ width: Int, _ height: Int) throws -> CGImage {
    guard
      let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: image.colorSpace.flatMap { $0.model == .rgb ? $0 : nil } ?? CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw BridgeError("无法编码窗口截图") }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    guard let result = context.makeImage() else { throw BridgeError("无法编码窗口截图") }
    return result
  }

  private static func data(_ image: CGImage, type: String, quality: Double?) throws -> Data {
    let output = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(output, type as CFString, 1, nil) else {
      throw BridgeError("无法编码窗口截图")
    }
    let options = quality.map { [kCGImageDestinationLossyCompressionQuality: $0] as CFDictionary }
    CGImageDestinationAddImage(destination, image, options)
    guard CGImageDestinationFinalize(destination) else { throw BridgeError("无法编码窗口截图") }
    return output as Data
  }
}
