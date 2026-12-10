// npm run release 의 첫 단계: tauri build 를 돌리되, 라이브러리 오류 문구에 박히는 로컬 경로
// (사용자 폴더의 .cargo, 이 저장소 폴더)를 /cargo · /src 로 바꿔 exe 에 사용자 이름이 남지 않게 한다.
// ponytail: 정식 기능 profile.trim-paths 가 stable 이 되면 Cargo.toml 의 trim-paths = "all" 로 바꾸고 이 파일은 지운다.
import { execSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\/]$/, "");
const cargo = process.env.CARGO_HOME || join(homedir(), ".cargo");
// 경로에 띄어쓰기가 있어도 되도록 RUSTFLAGS 대신 \x1f 로 나누는 CARGO_ENCODED_RUSTFLAGS 를 쓴다
const flags = [`--remap-path-prefix=${cargo}=/cargo`, `--remap-path-prefix=${root}=/src`];
execSync("npx tauri build", { stdio: "inherit", env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") } });
