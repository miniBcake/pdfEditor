; 설치 · 제거 때 Tauri 기본 동작에 더하는 일.
;  - PDF 오른쪽 클릭 → 연결 프로그램에 추가하고, 윈도우 설정의 기본 앱 목록에 올린다 (기본 앱은 바꾸지 않는다)
;  - 서명 인증서(publisher.cer)를 이 PC 에서 신뢰할지 묻고, 예라고 할 때만 등록한다. 제거할 때 함께 지움.
;    루트 인증서는 이 열쇠로 서명한 모든 것을 믿게 하므로 기본값은 '아니요' 이고, 조용한 설치에서는 등록하지 않는다.
!define PROGID "${MANUFACTURER}.${MAINBINARYNAME}.pdf"
; 윈도우 설정이 이 앱을 찾는 이름. PROGID 와 함께 src/defaults.rs 와 같아야 한다.
!define APPREG "${MANUFACTURER}.${MAINBINARYNAME}"

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\.pdf\OpenWithProgids" "${PROGID}" ""
  WriteRegStr SHCTX "Software\Classes\${PROGID}" "" "PDF"
  WriteRegStr SHCTX "Software\Classes\${PROGID}\DefaultIcon" "" "$\"$INSTDIR\pdf.ico$\""
  WriteRegStr SHCTX "Software\Classes\${PROGID}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  ; Classes 아래는 32비트 · 64비트가 같은 곳을 본다. 설치 프로그램은 32비트라 다른 곳에 쓰면 윈도우 설정이 찾지 못한다.
  WriteRegStr SHCTX "Software\Classes\${PROGID}\Capabilities" "ApplicationName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\${PROGID}\Capabilities" "ApplicationDescription" "PDF 보기와 편집"
  WriteRegStr SHCTX "Software\Classes\${PROGID}\Capabilities" "ApplicationIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\${PROGID}\Capabilities\FileAssociations" ".pdf" "${PROGID}"
  WriteRegStr SHCTX "Software\RegisteredApplications" "${APPREG}" "Software\Classes\${PROGID}\Capabilities"
  ${If} ${FileExists} "$INSTDIR\publisher.cer"
    ; 이미 믿는 PC 면 (끝난 값 1) 다시 묻지 않는다
    nsExec::Exec `powershell -NoProfile -NonInteractive -Command "$$t = (New-Object Security.Cryptography.X509Certificates.X509Certificate2 '$INSTDIR\publisher.cer').Thumbprint; exit [int](Test-Path Cert:\LocalMachine\Root\$$t)"`
    Pop $0
    ${If} $0 != 1
    ${AndIf} $PassiveMode != 1
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "kive 인증서를 이 PC 의 신뢰 목록에 등록할까요?$\r$\n$\r$\n등록하면 이 프로그램의 게시자가 '알 수 없음' 대신 kive 로 보입니다. 대신 이 PC 는 kive 가 서명한 모든 프로그램을 믿게 되므로, 회사에서 안내받은 PC 에서만 '예' 를 고르세요.$\r$\n$\r$\n'아니요' 를 골라도 프로그램은 똑같이 쓸 수 있습니다." /SD IDNO IDNO kive_no_cert
      nsExec::Exec '"$SYSDIR\certutil.exe" -addstore -f Root "$INSTDIR\publisher.cer"'
      Pop $0
      nsExec::Exec '"$SYSDIR\certutil.exe" -addstore -f TrustedPublisher "$INSTDIR\publisher.cer"'
      Pop $0
      kive_no_cert:
    ${EndIf}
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
  DeleteRegValue SHCTX "Software\RegisteredApplications" "${APPREG}"
  DeleteRegKey SHCTX "Software\Classes\${PROGID}"
  ; Program Files\kive 가 비었으면 지운다 (/r 없는 RMDir 은 빈 폴더만 지운다: 다른 kive 프로그램은 그대로)
  RMDir "$INSTDIR\.."
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
