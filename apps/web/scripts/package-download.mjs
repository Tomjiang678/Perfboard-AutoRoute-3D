/**
 * 把 electron-builder 的 win-unpacked 目录重新压成下载包，放进官网的 downloads。
 *
 *   npm run package:download
 *
 * 产物：apps/site/public/downloads/ProtoRoute3D_<日期>_<时分>.zip
 * 旧的同名产物会被删掉；文件名叫带日期，避免 /downloads/ 的一年缓存发旧包。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = join(here, "..");
const sourceDir = join(appRoot, "release", "win-unpacked");
const targetDir = join(appRoot, "..", "site", "public", "downloads");
const PREFIX = "ProtoRoute3D_";

if (!existsSync(sourceDir)) {
  console.error(`[package] 找不到 ${sourceDir}，先跑 npm run dist:win`);
  process.exit(1);
}

mkdirSync(targetDir, { recursive: true });

const now = new Date();
const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
const zipName = `${PREFIX}${stamp}.zip`;
const zipPath = join(targetDir, zipName);

// 清掉上一次由本脚本生成的包，只保留最新一个
for (const file of readdirSync(targetDir)) {
  if (file.startsWith(PREFIX) && file.endsWith(".zip") && file !== zipName) {
    rmSync(join(targetDir, file), { force: true });
    console.log(`[package] 删除旧包 ${file}`);
  }
}

console.log(`[package] 打包 ${sourceDir} → ${zipPath}`);
// Windows 自带 bsdtar，-a 会按扩展名生成 zip
const result = spawnSync("tar", ["-a", "-c", "-f", zipPath, "-C", sourceDir, "."], {
  stdio: "inherit",
  shell: false
});

if (result.status !== 0 || !existsSync(zipPath)) {
  console.error("[package] 打包失败");
  process.exit(result.status ?? 1);
}

const sizeMb = Math.round(statSync(zipPath).size / 1024 / 1024);
console.log(`[package] 完成：${zipName}（${sizeMb} MB）`);
console.log("[package] 下一步：npm --prefix ../site run build，然后部署");
