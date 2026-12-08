// Re-sign the macOS app bundle ad hoc, inside-out, so nested code is valid before the app itself.
// No-op on every platform except darwin.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function sign(target) {
  execFileSync("codesign", ["--force", "-s", "-", "--timestamp=none", target], { stdio: "inherit" });
}

function isMachO(file) {
  try {
    const fd = fs.openSync(file, "r");
    const b = Buffer.alloc(4);
    fs.readSync(fd, b, 0, 4, 0);
    fs.closeSync(fd);
    const m = b.readUInt32BE(0);
    return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(m);
  } catch {
    return false;
  }
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) {
      if (/\.(app|framework|xpc)$/.test(e.name)) out.bundles.push(p);
      walk(p, out);
    } else if (e.isFile() && isMachO(p)) {
      out.files.push(p);
    }
  }
}

exports.default = async function afterPack(context) {
  if (process.platform !== "darwin" || context.electronPlatformName !== "darwin") return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const found = { files: [], bundles: [] };
  walk(app, found);
  const depth = (p) => p.split(path.sep).length;
  // 1. loose Mach-O files (dylibs, helpers' executables, resources/bin/uv), deepest first
  for (const f of found.files.sort((a, b) => depth(b) - depth(a))) sign(f);
  // 2. nested bundles (frameworks, helper apps, xpc), deepest first
  for (const b of found.bundles.sort((a, c) => depth(c) - depth(a))) sign(b);
  // 3. the app itself
  sign(app);
};
