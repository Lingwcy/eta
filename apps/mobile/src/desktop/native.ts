import {
  AESEncryptionKey,
  AESSealedData,
  aesDecryptAsync,
  aesEncryptAsync,
  randomUUID,
} from "expo-crypto";
import { desktopChannel } from "./channel.ts";

const encoder = new TextEncoder();
export const nativeChannel = desktopChannel({
  uuid: randomUUID,
  async encrypt(secret, aad, plain) {
    const key = await AESEncryptionKey.import(secret, "hex");
    const data = await aesEncryptAsync(encoder.encode(plain), key, {
      additionalData: encoder.encode(aad),
    });
    return data.combined("base64");
  },
  async decrypt(secret, aad, sealed) {
    const key = await AESEncryptionKey.import(secret, "hex");
    // Android fromCombined takes a native ByteArray, unlike iOS. fromParts accepts base64
    // on both platforms; the 12-byte IV ends on an exact 16-character base64 boundary.
    const combined = AESSealedData.fromParts(sealed.slice(0, 16), sealed.slice(16), 16);
    const bytes = await aesDecryptAsync(combined, key, { additionalData: encoder.encode(aad) });
    return new TextDecoder().decode(bytes);
  },
});
