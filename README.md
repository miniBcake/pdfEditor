# PDF 편집기

사내용 윈도우 PDF 편집기. 파일을 여러 개 열면 탭으로 나뉘고, 파일은 모두 이 PC 안에서만 처리합니다.

| 하는 일 | 내용 |
| --- | --- |
| 페이지 | 보기 · 합치기 · 나누기 · 삭제 · 순서 바꾸기 · 회전 · 추출 · 찾기 · 인쇄 |
| 편집 도구 (Ctrl+D) | 형광펜 · 메모 · 글상자(색은 자유롭게) · 그림 서명 · 양식 만들기 · 내용 고치기(글자는 한 줄씩 글 · 글꼴 · 색, 그림은 옮기기 · 크기 · 바꾸기 · 삭제) |
| 양식 | 글자 · 여러 줄 · 체크 · 라디오 · 목록 칸을 화면에서 바로 채우기 |
| 링크 | 문서 안 이동, 웹 · 메일 주소는 주소를 보여 주고 확인한 뒤 열기 |
| 저장 | 압축(원본 그대로 · 보통 · 작게), 암호 걸기 · 풀기. 추출 · 분할할 때도 압축을 고름 |
| 내보내기 | 이미지(PNG · JPG, 해상도 선택), Word |
| 가져오기 | 이미지(한 장씩 A4 페이지로), Word · Excel · PowerPoint |

- Word · Excel · PowerPoint 변환은 이 PC 에 깔린 Microsoft Office 에 맡깁니다. Office 가 없으면 그 메뉴는 꺼집니다.
- 글상자와 내용 고치기의 글꼴은 이 PC 에 깔린 글꼴에서 고릅니다. 문서에 넣는 것을 막아 둔 글꼴은 목록에 나오지 않고, 고른 글꼴에 없는 글자는 맑은 고딕으로 들어갑니다.
- 글자는 끌어서 선택하고 Ctrl+C 로 복사합니다 (스캔한 PDF 는 글자가 없어 안 됨).
- 안 되는 것: PDF → Excel, 고친 글에 맞춘 문단 자동 줄바꿈, 글상자 · 메모 글 찾기. 그림 서명은 모양만 넣는 것이라 전자서명(인증) 효력이 없습니다.

왼쪽 옆줄의 **목차** 탭에서 PDF 목차(책갈피)를 보고 고칩니다. + 로 지금 보는 쪽 추가, 더블클릭 · F2 로 이름 바꾸기, 오른쪽 클릭으로 하위 항목 · 들여쓰기 · 대상 바꾸기, 끌어서 순서 바꾸기. 저장하면 남은 쪽에 맞춰 목차도 함께 들어갑니다 (지운 쪽을 가리키던 항목은 빠짐).
PDF 기본 앱이 아니면 켤 때 설정할지 묻습니다 (설정하기 · 나중에 · 다시 묻지 않기). ☰ 메뉴 → **PDF 기본 앱으로 설정** 에서 언제든 바꿀 수 있습니다. 윈도우가 프로그램이 직접 바꾸는 것을 막으므로, 열리는 설정 화면에서 `.pdf` 를 누르고 PDF 편집기를 고릅니다.
왼쪽 위 ☰ 메뉴 → **프로그램 정보** 에서 버전 · 만든 이 · 오픈 소스 라이선스를 봅니다.

## 만든 이 · 기술

- 만든 이: kive
- 언어 · 프레임워크: Rust · Tauri 2 (앱 · PDF 엔진), TypeScript · React 19 (화면), Vite (빌드), vitest · cargo test (테스트)
- PDF 처리: PDFium (pdfium-render 로 사용), lopdf (저장 · 주석 · 양식 · 목차 · 암호), subsetter (쓴 글자만 글꼴 넣기)
- AI: Anthropic Claude (Claude Code) 로 설계 · 코드 작성 · 테스트를 함께 했습니다

## 배포

설치 파일 하나만 나눠 주면 됩니다. 버전마다 GitHub Releases 에 `pdf-editor_<버전>_x64-setup.exe` 로 올려 둡니다.
`npm run release` 가 빌드하고 `src-tauri/target/release/bundle/nsis/` 에 이 이름으로 만들어 줍니다.
순서: `scripts/licenses.mjs` (라이선스 고지 모으기) → `scripts/build-release.mjs` (exe 에 로컬 경로 · 사용자 이름이 남지 않게 경로를 바꿔 빌드) → `scripts/rename-installer.mjs`.

- 설치 위치: `%ProgramFiles%\kive\pdf-editor`, 시작 메뉴 등록, 설정 → 앱에서 제거
- 설치할 때 kive 공개 인증서를 신뢰 목록에 넣을지 묻습니다 (기본값 아니요, 조용한 설치에서는 안 넣음). 제거할 때 뺍니다 (`src-tauri/nsis/hooks.nsh`)
- PDF 의 '연결 프로그램' 과 윈도우 설정의 '기본 앱' 목록에 추가합니다. 기본 앱을 마음대로 바꾸지는 않고, 앱을 켰을 때 기본 앱으로 설정할지 묻습니다

## 구조

| 위치 | 내용 |
| --- | --- |
| `src-tauri/src/engine.rs` | PDF 엔진 (pdfium 전용 스레드). 열기 · 그리기 · 찾기 · 글자 · 목차 · 양식 · 링크 읽기 · 이미지 |
| `src-tauri/src/assemble.rs` · `marks.rs` · `font.rs` · `shrink.rs` | 저장: 쪽 모으기 · 암호, 주석과 양식, 글꼴 넣기, 압축 |
| `src-tauri/src/sysfont.rs` | 이 PC 에 깔린 글꼴 찾기 (DirectWrite) |
| `src-tauri/src/edit.rs` | 글자 · 그림 고치기 (고친 쪽을 새 원본으로 만듦) |
| `src-tauri/src/link.rs` · `office.rs` | 링크 검사 후 열기, Office 변환 |
| `src-tauri/src/defaults.rs` | PDF 기본 앱인지 보기, 윈도우 설정 열기 (등록은 `nsis/hooks.nsh`) |
| `app-icon.svg` · `src-tauri/icons/` | 앱 아이콘, PDF 파일 아이콘(`pdf.svg` · `pdf.ico`). ico 의 16 · 24px 은 단순한 그림(`small.svg`) |
| `src-tauri/src/lib.rs` | 화면에서 부르는 명령, 페이지 그림 주소 `http://page.localhost/{src}/{쪽}/{회전}/{배율}` |
| `src/state/` | 편집 = 페이지 목록 · 목차 · 주석 바꾸기, 되돌리기, 탭 |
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
npx vite                 # 브라우저에서 화면만 (http://localhost:1420/?doc, 탭 두 개는 ?doc=2)
npm run release          # 서명된 설치 파일 (pdf-editor_<버전>_x64-setup.exe)
```

필요한 것: Node, Rust(stable-msvc), VS Build Tools(C++).

### 코드 서명

처음 한 번 `scripts\make-cert.ps1 -Publisher kive` 로 인증서를 만듭니다 (현재 사용자 인증서 저장소, 개인 키 내보내기 불가).
빌드 때 `scripts\sign.ps1` 이 앱과 설치 파일에 서명합니다. 인증서가 없으면 서명 없이 빌드됩니다.

## 라이선스

이 프로그램은 [MIT 라이선스](LICENSE) 입니다 (© 2026 kive). 함께 들어가는 것들은 아래 라이선스를 따릅니다.

- PDFium (BSD-3, 안에 든 FreeType · libjpeg-turbo 등은 `licenses/pdfium/`), Pretendard (OFL 1.1)
- Rust · npm 라이브러리 (MIT · Apache-2.0 · BSD · ISC · Zlib · MPL-2.0 등) 고지는 `licenses/THIRD-PARTY.txt`. 의존성을 바꾸면 `npm run release` 가 다시 만듭니다 (패키지에 글이 없는 것은 `scripts/licenses/`).
- 새로 쓴 글자의 글꼴은 윈도우에 깔린 글꼴에서 쓴 글자만 문서에 넣습니다. 글꼴 파일은 배포하지 않습니다.
- 이름에 나오는 Microsoft Office · Word · Excel · PowerPoint 는 Microsoft 의 상표이고, 이 프로그램은 Microsoft 와 관계없습니다.
- 모두 설치 폴더의 `licenses/` 에 들어갑니다.
