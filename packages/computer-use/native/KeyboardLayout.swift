import Carbon
import Foundation

// Shortcuts are matched by the character a key produces, so a chord must use the key that
// types that character in the user's layout. IMEs report their ASCII-capable base layout.
enum KeyboardLayout {
  struct Key: Equatable {
    let code: CGKeyCode
    let shift: Bool
  }

  static let characters = Set("abcdefghijklmnopqrstuvwxyz0123456789-=[]\\;',./`")

  static let ansi: [Character: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
    "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21,
    "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31,
    "u": 32, "[": 33, "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42,
    ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50,
  ]

  /// Prefer the unshifted key; fall back to ANSI only for characters the layout cannot type.
  static func keys(translate: (CGKeyCode, Bool) -> Character?) -> [Character: Key] {
    var result: [Character: Key] = [:]
    for shift in [false, true] {
      for code in Set(ansi.values).union([10]).sorted() {
        guard let character = translate(code, shift), characters.contains(character),
          result[character] == nil
        else { continue }
        result[character] = Key(code: code, shift: shift)
      }
    }
    for (character, code) in ansi where result[character] == nil {
      result[character] = Key(code: code, shift: false)
    }
    return result
  }

  static func current() -> [Character: Key] {
    guard let source = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
      let property = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData)
    else { return keys { _, _ in nil } }
    let data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue() as Data
    return data.withUnsafeBytes { bytes in
      guard let layout = bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress else {
        return keys { _, _ in nil }
      }
      return keys { code, shift in
        var dead: UInt32 = 0
        var length = 0
        var units = [UniChar](repeating: 0, count: 4)
        let status = UCKeyTranslate(
          layout, code, UInt16(kUCKeyActionDown), shift ? UInt32(shiftKey >> 8) : 0,
          UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, units.count,
          &length, &units)
        guard status == noErr, length == 1 else { return nil }
        return String(utf16CodeUnits: units, count: 1).first
      }
    }
  }
}
