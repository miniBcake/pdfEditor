// npm run release 에서 tauri build 다음에 돈다.
// Tauri 는 설치 파일 이름을 productName(한글)으로 짓는다: 'PDF 편집기_1.0.0_x64-setup.exe'.
// 앞부분만 mainBinaryName 으로 바꾼다: 'pdf-editor_1.0.0_x64-setup.exe'. 서명은 이름과 무관해 그대로 유효하다.
import { readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const conf = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
const dir = join(root, "src-tauri", "target", "release", "bundle", "nsis");
const from = `${conf.productName}_${conf.version}_`;

const found = readdirSync(dir).filter((f) => f.startsWith(from) && f.endsWith("-setup.exe"));
if (!found.length) throw new Error(`${dir} 에 ${from}*-setup.exe 가 없습니다. tauri build 가 끝났는지 확인하세요.`);
for (const f of found) {
  const to = `${conf.mainBinaryName}_${f.slice(conf.productName.length + 1)}`;
  rmSync(join(dir, to), { force: true });
  renameSync(join(dir, f), join(dir, to));
  console.log(`설치 파일: ${join(dir, to)}`);
}
