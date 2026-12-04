Unicode true
RequestExecutionLevel user
Name "${PRODUCT_NAME}"
OutFile "${OUTPUT}"
; 第一遍交出完整卸载程序，第二遍把经审核返回的同一份原件交给 WriteUninstaller。
!ifdef EXPORT_UNINSTALLER
  !uninstfinalize `node -e "require('node:fs').copyFileSync(process.argv[1], process.env.INKLAMP_UNINSTALLER)" "%1"` = 0
!else ifdef EMBED_UNINSTALLER
  !uninstfinalize `node -e "require('node:fs').copyFileSync(process.env.INKLAMP_UNINSTALLER, process.argv[1])" "%1"` = 0
!endif
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT_NAME}"
VIProductVersion "${PACKAGE_VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "${PRODUCT_NAME}"
VIAddVersionKey /LANG=2052 "FileDescription" "${PRODUCT_NAME} 安装程序"
VIAddVersionKey /LANG=2052 "FileVersion" "${PACKAGE_VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductVersion" "${PACKAGE_VERSION}.0"
VIAddVersionKey /LANG=2052 "LegalCopyright" "${PRODUCT_NAME}"

!include "MUI2.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
Var hasStudyData
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${DESKTOP_ID}"
!define WEB_ASSETS "$INSTDIR\resources\app\web\dist\assets"
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${PRODUCT_NAME}.exe"
!define MUI_FINISHPAGE_RUN_TEXT "打开 ${PRODUCT_NAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "请在 64 位 Windows 上安装 ${PRODUCT_NAME}。"
    Abort
  ${EndIf}
  SetShellVarContext current
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${PRODUCT_NAME}"
FunctionEnd

!macro CheckClosed
  IfFileExists "$INSTDIR\${PRODUCT_NAME}.exe" 0 closed
  ; 打开的程序可能已关闭窗口，仍在保存资料。检查程序文件能否写入。
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\${PRODUCT_NAME}.exe", i 0x40000000, i 7, p 0, i 3, i 0x80, p 0) p.r0'
  IntCmp $0 -1 blocked
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto closed
  blocked:
    MessageBox MB_OK|MB_ICONEXCLAMATION "请关闭 ${PRODUCT_NAME}，等几秒再试。" /SD IDOK
    Abort
  closed:
!macroend

Section
  !insertmacro CheckClosed
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  SetCompress off
  !ifndef EXPORT_UNINSTALLER
    File /oname=inklamp.zip "${PAYLOAD}"
  !endif
  SetCompress auto
  DetailPrint "正在安装 ${PRODUCT_NAME}…"
  ; 解压会保留旧文件。后端按文件名查找手机练习工具，旧版的带哈希文件名也会匹配。
  IfFileExists "${WEB_ASSETS}\inklamp-reader-*.js" 0 unpack
  CreateDirectory "$PLUGINSDIR\readers"
  ClearErrors
  CopyFiles /SILENT "${WEB_ASSETS}\inklamp-reader-*.js" "$PLUGINSDIR\readers"
  IfErrors install_failed
  Delete "${WEB_ASSETS}\inklamp-reader-*.js"
  IfErrors restore_readers
  unpack:
  nsisunz::Unzip "$PLUGINSDIR\inklamp.zip" "$LOCALAPPDATA\Programs"
  Pop $0
  StrCmp $0 "success" installed
  restore_readers:
  IfFileExists "$PLUGINSDIR\readers\*.js" 0 install_failed
  Delete "${WEB_ASSETS}\inklamp-reader-*.js"
  CopyFiles /SILENT "$PLUGINSDIR\readers\*.js" "${WEB_ASSETS}"
  install_failed:
  MessageBox MB_OK|MB_ICONEXCLAMATION "安装没有完成。请检查电脑空间，再重新打开安装程序。" /SD IDOK
  SetErrorLevel 2
  Quit
  installed:
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\卸载.exe"
  CreateShortcut "$DESKTOP\${PRODUCT_NAME}.lnk" "$INSTDIR\${PRODUCT_NAME}.exe"
  CreateShortcut "$SMPROGRAMS\${PRODUCT_NAME}.lnk" "$INSTDIR\${PRODUCT_NAME}.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${PACKAGE_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\${PRODUCT_NAME}.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\卸载.exe"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Function un.onInit
  SetShellVarContext current
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\${PRODUCT_NAME}" valid
  MessageBox MB_OK|MB_ICONSTOP "请从 Windows 设置里的「已安装的应用」卸载 ${PRODUCT_NAME}。" /SD IDOK
  Abort
  valid:
FunctionEnd

Function un.FoundStudyData
  StrCpy $hasStudyData 1
  Push "StopLocate"
FunctionEnd

Section "Uninstall"
  !insertmacro CheckClosed
  SetOutPath "$LOCALAPPDATA"
  Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
  Delete "$SMPROGRAMS\${PRODUCT_NAME}.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  MessageBox MB_YESNO|MB_DEFBUTTON2|MB_ICONQUESTION "要一起删除复习资料、学习进度和本机设置吗？便携版也使用这些资料。旧版「复习台」留下的资料也会删除。" /SD IDNO IDNO keep
  RMDir /r "$LOCALAPPDATA\${PRODUCT_NAME}"
  IfFileExists "$LOCALAPPDATA\复习台\app.db" 0 +2
  RMDir /r "$LOCALAPPDATA\复习台"
  RMDir /r "$APPDATA\${DESKTOP_PROFILE}"
  Goto remove_program
  keep:
  ; 有人会把资料目录设在程序里面。即使后来移除了环境变量，也要保留那份资料及其附件。
  StrCpy $hasStudyData 0
  ClearErrors
  ${un.Locate} "$INSTDIR" "/L=F /M=app.db" "un.FoundStudyData"
  IfErrors preserve_tree
  StrCmp $hasStudyData 1 preserve_tree
  remove_program:
  RMDir /r "$INSTDIR"
  Goto done
  preserve_tree:
  Delete "$INSTDIR\${PRODUCT_NAME}.exe"
  Delete "$INSTDIR\卸载.exe"
  DetailPrint "已保留程序文件夹中的复习资料。"
  done:
SectionEnd
