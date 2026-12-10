# PDF 편집기

사내용 윈도우 PDF 편집기. 보기 · 합치기 · 나누기 · 삭제 · 순서 바꾸기 · 회전 · 추출 · 찾기 · 인쇄 · PNG 내보내기 · 암호 걸어 저장.
이미지(JPG, PNG 등)는 한 장씩 A4 페이지로 들어옵니다. 페이지의 글자는 끌어서 선택하고 Ctrl+C 로 복사합니다 (스캔한 PDF 는 글자가 없어 안 됨).
왼쪽 옆줄의 **목차** 탭에서 PDF 목차(책갈피)를 보고 고칩니다. + 로 지금 보는 쪽 추가, 더블클릭 · F2 로 이름 바꾸기, 오른쪽 클릭으로 하위 항목 · 들여쓰기 · 대상 바꾸기, 끌어서 순서 바꾸기. 저장하면 남은 쪽에 맞춰 목차도 함께 들어갑니다 (지운 쪽을 가리키던 항목은 빠짐).
왼쪽 위 ☰ 메뉴 → **프로그램 정보** 에서 버전 · 만든 이 · 오픈 소스 라이선스를 봅니다.

## 만든 이 · 기술

- 만든 이: kive
- 언어 · 프레임워크: Rust · Tauri 2 (앱 · PDF 엔진), TypeScript · React 19 (화면), Vite (빌드), vitest · cargo test (테스트)
- PDF 처리: PDFium (pdfium-render 로 사용), lopdf (목차 · 암호)
- AI: Anthropic Claude (Claude Code) 로 설계 · 코드 작성 · 테스트를 함께 했습니다

## 배포

설치 파일 하나만 나눠 주면 됩니다. 버전마다 GitHub Releases 에 `pdf-editor_<버전>_x64-setup.exe` 로 올려 둡니다.
`npm run release` 가 빌드하고 `src-tauri/target/release/bundle/nsis/` 에 이 이름으로 만들어 줍니다.
순서: `scripts/licenses.mjs` (라이선스 고지 모으기) → `scripts/build-release.mjs` (exe 에 로컬 경로 · 사용자 이름이 남지 않게 경로를 바꿔 빌드) → `scripts/rename-installer.mjs`.

- 설치 위치: `%ProgramFiles%\kive\pdf-editor`, 시작 메뉴 등록, 설정 → 앱에서 제거
- 설치할 때 kive 공개 인증서를 신뢰 목록에 넣고, 제거할 때 뺍니다 (`src-tauri/nsis/hooks.nsh`)
- PDF 의 '연결 프로그램' 목록에 추가합니다 (기본 프로그램을 빼앗지는 않음)

## 구조

| 위치 | 내용 |
| --- | --- |
| `src-tauri/src/engine.rs` | PDF 엔진 (pdfium 전용 스레드). 열기 · 그리기 · 찾기 · 글자 · 목차 · 저장 · 암호 · PNG |
| `src-tauri/src/lib.rs` | 화면에서 부르는 명령, 페이지 그림 주소 `http://page.localhost/{src}/{쪽}/{회전}/{배율}` |
| `src/state/history.ts` · `src/state/outline.ts` | 편집 = 페이지 목록 · 목차 바꾸기, 되돌리기 |
| `src/components/` | 화면 부품 |
| `src/styles/tokens.css` | 색 · 글꼴 · 간격 (다크 모드 포함) |
| `src/i18n/ko.ts` · `src/config.ts` · `src/shortcuts.ts` | 문구 · 수치 · 단축키 |
| `src/dev/mock.ts` | 브라우저에서 화면만 볼 때 쓰는 가짜 엔진 (개발 때만) |

## 개발

```
npm install
npm test                 # 화면 쪽 로직
cd src-tauri && cargo test   # 엔진
npx tauri dev            # 실제 창
npx vite                 # 브라우저에서 화면만 (http://localhost:1420/?doc)
npm run release          # 서명된 설치 파일 (pdf-editor_<버전>_x64-setup.exe)
```

필요한 것: Node, Rust(stable-msvc), VS Build Tools(C++).

### 코드 서명

처음 한 번 `scripts\make-cert.ps1 -Publisher kive` 로 인증서를 만듭니다 (현재 사용자 인증서 저장소, 개인 키 내보내기 불가).
빌드 때 `scripts\sign.ps1` 이 앱과 설치 파일에 서명합니다. 인증서가 없으면 서명 없이 빌드됩니다.

## 라이선스

- PDFium (BSD-3, 안에 든 FreeType · libjpeg-turbo 등은 `licenses/pdfium/`), Pretendard (OFL 1.1)
- Rust · npm 라이브러리 (MIT · Apache-2.0 · BSD · ISC · Zlib · MPL-2.0 등) 고지는 `licenses/THIRD-PARTY.txt`. 의존성을 바꾸면 `npm run release` 가 다시 만듭니다.
- 모두 설치 폴더의 `licenses/` 에 들어갑니다.
