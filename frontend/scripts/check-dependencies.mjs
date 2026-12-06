import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const packages = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
const missing = packages.filter((name) => !existsSync(join(root, "node_modules", name, "package.json")));

if (missing.length > 0) {
  console.error("本机缺少 Vue 前端依赖：" + missing.join("、"));
  console.error("请在 " + root + " 中运行一次 npm ci。");
  process.exitCode = 1;
}
