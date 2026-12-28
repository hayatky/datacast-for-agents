const euc = new TextDecoder("euc-jp", { fatal: false });
export const decodeEucJp = (data: Uint8Array) => euc.decode(data);
/** Pass only the substitutions for the station and component being decoded. */
export function decodeEucJpWithDrcs(bytes: Uint8Array, drcsMap?: ReadonlyMap<number, string>): string {
  if (!drcsMap?.size) return decodeEucJp(bytes);
  let start = 0;
  let text = "";
  const graphic = (byte: number) => byte >= 0xa1 && byte <= 0xfe;
  for (let i = 0; i + 1 < bytes.length; i++) {
    const lead = bytes[i]!;
    const trail = bytes[i + 1]!;
    if (lead === 0x8e && graphic(trail) && trail <= 0xdf) {
      i++; // SS2 kana
    } else if (lead === 0x8f && graphic(trail)) {
      i += graphic(bytes[i + 2]!) ? 2 : 1; // SS3 auxiliary plane
    } else if (graphic(lead) && graphic(trail)) {
      const replacement = drcsMap.get((lead << 8) | trail);
      if (replacement !== undefined) {
        text += decodeEucJp(bytes.subarray(start, i)) + replacement;
        start = i + 2;
      }
      i++;
    }
  }
  return text + decodeEucJp(bytes.subarray(start));
}
