import { readFileSync } from "node:fs";
import { join } from "node:path";

export const nodeVersion = "v24.24.0";
// https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
export const slices = [
  { arch: "arm64", target: "aarch64-apple-darwin", cpu: 0x0100000c,
    digest: "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14" },
  { arch: "x64", target: "x86_64-apple-darwin", cpu: 0x01000007,
    digest: "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272" },
];

export function infoPlist(config, version) {
  if (config.version !== version || !/^\d+\.\d+\.\d+$/.test(version) ||
      config.identifier !== "app.d4t4gent.desktop" || !/^\d+\.\d+$/.test(config.bundle.macOS.minimumSystemVersion))
    throw Error("Invalid desktop version or application identity");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>D4t4gent</string>
  <key>CFBundleName</key><string>D4t4gent</string>
  <key>CFBundleDisplayName</key><string>D4t4gent</string>
  <key>CFBundleIdentifier</key><string>${config.identifier}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleIconFile</key><string>D4t4gent.icns</string>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>CFBundleLocalizations</key><array><string>zh-Hans</string></array>
  <key>LSMinimumSystemVersion</key><string>${config.bundle.macOS.minimumSystemVersion}</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSLocalNetworkUsageDescription</key><string>连接你指定的局域网数据库和本地模型服务。</string>
  <key>NSDownloadsFolderUsageDescription</key><string>将你导出的表格、图表和 SQL 保存到下载文件夹。</string>
  <key>NSDocumentsFolderUsageDescription</key><string>访问你为工作台数据和导出文件选择的文稿目录。</string>
  <key>NSDesktopFolderUsageDescription</key><string>访问你为工作台数据和导出文件选择的桌面目录。</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSExceptionDomains</key><dict>
      <key>127.0.0.1</key><dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
    </dict>
  </dict>
</dict>
</plist>
`;
}

// Icon services can read the original PNGs directly from ICNS chunks.
export function appIcon(brand) {
  const chunk = (kind, payload) => {
    const header = Buffer.alloc(8);
    header.write(kind, "ascii");
    header.writeUInt32BE(payload.length + 8, 4);
    return Buffer.concat([header, payload]);
  };
  return chunk("icns", Buffer.concat([
    chunk("icp5", readFileSync(join(brand, "icon-32.png"))),
    chunk("ic09", readFileSync(join(brand, "icon-512.png"))),
  ]));
}

// Reject a thin, truncated or wrong-platform executable even on a cross-build host.
export function verifyUniversal(bytes, signed = true) {
  if (bytes.readUInt32BE(0) !== 0xcafebabe || bytes.readUInt32BE(4) !== 2)
    throw Error("Expected a universal Mach-O with exactly two slices");
  const expected = new Set(slices.map(s => s.cpu));
  const ranges = [];
  for (const i of [8, 28]) {
    const cpu = bytes.readUInt32BE(i);
    const offset = bytes.readUInt32BE(i + 8), size = bytes.readUInt32BE(i + 12), alignment = bytes.readUInt32BE(i + 16);
    if (!expected.delete(cpu) || offset < 48 || offset + size > bytes.length || size < 32 ||
        alignment < (cpu === 0x0100000c ? 14 : 12) || alignment > 30 || offset % 2 ** alignment !== 0 ||
        ranges.some(([start, end]) => offset < end && offset + size > start) ||
        bytes.readUInt32LE(offset) !== 0xfeedfacf || bytes.readUInt32LE(offset + 4) !== cpu ||
        bytes.readUInt32LE(offset + 8) !== bytes.readUInt32BE(i + 4) ||
        bytes.readUInt32LE(offset + 12) !== 2) throw Error("Invalid macOS executable slice");
    ranges.push([offset, offset + size]);
    let signature = false, macos = false;
    const end = offset + 32 + bytes.readUInt32LE(offset + 20);
    let commands = bytes.readUInt32LE(offset + 16);
    if (end > offset + size) throw Error("Malformed Mach-O header");
    for (let cursor = offset + 32; cursor < end;) {
      if (--commands < 0 || cursor + 8 > end) throw Error("Malformed load command count");
      const cmd = bytes.readUInt32LE(cursor), length = bytes.readUInt32LE(cursor + 4);
      if (length < 8 || length % 8 || cursor + length > end) throw Error("Malformed load command");
      if (cmd === 0x32 && length >= 24 && bytes.readUInt32LE(cursor + 8) === 1 && bytes.readUInt32LE(cursor + 12) <= 0x0e0000)
        macos = true;
      if (cmd === 0x1d && length === 16) {
        const start = bytes.readUInt32LE(cursor + 8), length = bytes.readUInt32LE(cursor + 12);
        signature = start >= end - offset && length >= 12 && start + length <= size &&
          bytes.readUInt32BE(offset + start) === 0xfade0cc0 && bytes.readUInt32BE(offset + start + 4) <= length;
      }
      cursor += length;
    }
    if (commands !== 0 || !macos || (signed && !signature)) throw Error("Missing signature or incompatible macOS target");
  }
}
