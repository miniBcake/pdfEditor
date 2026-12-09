; 설치 · 제거 때 Tauri 기본 동작에 더하는 일.
;  - PDF 오른쪽 클릭 → 연결 프로그램에 추가 (기본 앱은 바꾸지 않는다)
;  - 서명 인증서(publisher.cer)를 이 PC 에서 신뢰하도록 등록, 제거할 때 함께 지움
!define PROGID "${MANUFACTURER}.${MAINBINARYNAME}.pdf"

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\.pdf\OpenWithProgids" "${PROGID}" ""
  WriteRegStr SHCTX "Software\Classes\${PROGID}" "" "PDF"
  WriteRegStr SHCTX "Software\Classes\${PROGID}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\${PROGID}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  ${If} ${FileExists} "$INSTDIR\publisher.cer"
    nsExec::Exec '"$SYSDIR\certutil.exe" -addstore -f Root "$INSTDIR\publisher.cer"'
    nsExec::Exec '"$SYSDIR\certutil.exe" -addstore -f TrustedPublisher "$INSTDIR\publisher.cer"'
  ${EndIf}
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} ${FileExists} "$INSTDIR\publisher.cer"
    ; NSIS 문자열 안에서는 따옴표를 겹쳐 쓸 수 없다. 바깥을 ` 로 감싸야 안에 ' 와 " 를 함께 쓸 수 있다.
    nsExec::Exec `powershell -NoProfile -NonInteractive -Command "$$t = (New-Object Security.Cryptography.X509Certificates.X509Certificate2 '$INSTDIR\publisher.cer').Thumbprint; Remove-Item Cert:\LocalMachine\Root\$$t, Cert:\LocalMachine\TrustedPublisher\$$t -ErrorAction SilentlyContinue"`
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "${PROGID}"
  DeleteRegKey SHCTX "Software\Classes\${PROGID}"
  ; Program Files\kive 가 비었으면 지운다 (/r 없는 RMDir 은 빈 폴더만 지운다: 다른 kive 프로그램은 그대로)
  RMDir "$INSTDIR\.."
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
