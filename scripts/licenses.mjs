// npm run release 의 첫 단계: 앱에 들어가는 Rust · npm 라이브러리의 라이선스 고지를
// src-tauri/resources/licenses/THIRD-PARTY.txt 로 모은다 (설치 폴더 licenses/ 로 들어간다).
// 같은 글은 한 번만 쓰고, MIT 를 고를 수 있는 라이브러리는 MIT 고지만 넣는다.
import { execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const NOTICE = /^(licen[cs]e|copying|notice|copyright)/i;
const groups = new Map(); // 고지 글 → 라이브러리 이름들

function add(name, license, dir, url) {
  let files = existsSync(dir) ? readdirSync(dir).filter((f) => NOTICE.test(f)) : [];
  if (/\bMIT\b/.test(license) && files.some((f) => /mit/i.test(f))) files = files.filter((f) => /mit|notice/i.test(f));
  const text = files.map((f) => readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n").trim()).join("\n\n");
  const key = text || `라이선스 파일이 패키지에 없음. ${license} 원문과 저작권자: ${url ?? "(주소 없음)"}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(`${name} (${license})`);
}

// Rust: Windows 에서 실제로 묶이는 의존성만 (빌드 · 테스트용 제외)
const meta = JSON.parse(
  execSync("cargo metadata --format-version 1 --filter-platform x86_64-pc-windows-msvc", {
    cwd: join(root, "src-tauri"),
    maxBuffer: 1 << 28,
  }),
);
const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
const pkgs = new Map(meta.packages.map((p) => [p.id, p]));
const seen = new Set();
(function walk(id) {
  if (seen.has(id)) return;
  seen.add(id);
  for (const d of nodes.get(id).deps) if (d.dep_kinds.some((k) => k.kind === null)) walk(d.pkg);
})(meta.resolve.root);
seen.delete(meta.resolve.root);
for (const id of seen) {
  const p = pkgs.get(id);
  add(`${p.name} ${p.version}`, p.license ?? "?", dirname(p.manifest_path), p.repository);
}

// npm: 화면에 묶이는 dependencies 만
const pkgJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const found = new Set();
(function walk(names, from) {
  for (const name of names) {
    let dir = from;
    while (!existsSync(join(dir, "node_modules", name)) && dirname(dir) !== dir) dir = dirname(dir);
    const at = join(dir, "node_modules", name);
    if (!existsSync(at) || found.has(at)) continue;
    found.add(at);
    const p = JSON.parse(readFileSync(join(at, "package.json"), "utf8"));
    add(`${p.name} ${p.version}`, typeof p.license === "string" ? p.license : "?", at, p.homepage);
    walk(Object.keys(p.dependencies ?? {}), at);
  }
})(Object.keys(pkgJson.dependencies), root);

const body = [...groups]
  .sort((a, b) => a[1][0].localeCompare(b[1][0]))
  .map(([text, names]) => `${"=".repeat(72)}\n${names.sort().join("\n")}\n${"-".repeat(72)}\n${text}\n`)
  .join("\n");
const out = join(root, "src-tauri", "resources", "licenses", "THIRD-PARTY.txt");
writeFileSync(out, `PDF 편집기에 들어간 오픈 소스 라이브러리와 라이선스 고지 (scripts/licenses.mjs 가 만듦)\n\n${body}`);
console.log(`라이선스 고지: Rust ${seen.size}개 · npm ${found.size}개 → ${out}`);
