Unicode true
RequestExecutionLevel user
SetCompressor lzma
CRCCheck force
AutoCloseWindow true
ShowInstDetails show
Name "${PRODUCT} ${VERSION}"
OutFile "${OUTPUT}"
InstallDir "{registered-installation}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "${PRODUCT} 联网更新"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "infinitecanvas"
VIAddVersionKey "LegalCopyright" "infinitecanvas"

!include FileFunc.nsh
!include LogicLib.nsh
!define BINARY "infinite-canvas.exe"
!define INSTALL_KEY "Software\infinitecanvas\${PRODUCT}"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT}"
Page instfiles
Var UpgradeMutex

Function .onInit
  SetRegView 64
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\InfiniteCanvas.WindowsOnlineUpgrade") p.r1 ?e'
  Pop $0
  StrCpy $UpgradeMutex $1
  ${If} $UpgradeMutex == 0
  ${OrIf} $0 == 183
    MessageBox MB_OK|MB_ICONSTOP "另一个无限画布更新正在运行。" /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}

  ${If} $INSTDIR == "{registered-installation}"
    ReadRegStr $INSTDIR HKCU "${INSTALL_KEY}" ""
    ${IfNot} ${FileExists} "$INSTDIR\${BINARY}"
      ReadRegStr $0 HKCU "${UNINSTALL_KEY}" "InstallLocation"
      StrCpy $1 $0 1
      ${If} $1 == '$\"'
        StrCpy $0 $0 -1 1
      ${EndIf}
      ${If} ${FileExists} "$0\${BINARY}"
        StrCpy $INSTDIR $0
      ${EndIf}
    ${EndIf}
    ${If} $INSTDIR == ""
      StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCT}"
    ${EndIf}
  ${EndIf}
  GetFullPathName $INSTDIR "$INSTDIR"
FunctionEnd

!macro RunUpgradeHelper action
  System::Call 'kernel32::SetEnvironmentVariableW(w "IC_WINDOWS_UPGRADE_ACTION", w "${action}") i.r0'
  ${If} $0 == 1
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -EncodedCommand ${RUN_HELPER}'
    Pop $0
  ${Else}
    StrCpy $0 "error"
  ${EndIf}
!macroend

Section
  SetOutPath "$PLUGINSDIR"
  ClearErrors
  File "/oname=upgrade.ps1" "${HELPER}"
  File "/oname=upgrade.json" "${INVENTORY}"
  IfErrors failed
  System::Call 'kernel32::SetEnvironmentVariableW(w "IC_WINDOWS_UPGRADE_WORK", w "$PLUGINSDIR") i.r0'
  StrCmp $0 1 0 failed
  System::Call 'kernel32::SetEnvironmentVariableW(w "IC_WINDOWS_UPGRADE_INSTALL", w "$INSTDIR") i.r0'
  StrCmp $0 1 0 failed

  ClearErrors
  GetDLLVersion "$INSTDIR\${BINARY}" $0 $1
  IfErrors check_baseline
  IntCmpU $0 ${VERSION_HIGH} same_major_minor check_baseline installed
same_major_minor:
  IntCmpU $1 ${VERSION_LOW} check_target check_baseline installed

check_baseline:
  DetailPrint "正在校验本地更新基线…"
  !insertmacro RunUpgradeHelper baseline
  StrCmp $0 0 stage_delta full
stage_delta:
  ClearErrors
  File "/oname=delta.exe" "${DELTA}"
  IfErrors full
  ClearErrors
  ; The wrapper owns relaunch. Wait for the delta to exit before repairing its files.
  ExecWait '"$PLUGINSDIR\delta.exe" /S /UPDATE /D=$INSTDIR' $0
  IfErrors failed
  StrCmp $0 0 check_target
  StrCmp $0 2 full
  StrCmp $0 4 full
  StrCmp $0 5 full
  StrCmp $0 6 full
  Goto failed

check_target:
  !insertmacro RunUpgradeHelper target
  StrCmp $0 0 installed full

full:
  DetailPrint "正在下载并验证完整更新包…"
  !insertmacro RunUpgradeHelper download
  StrCmp $0 0 install_full
  MessageBox MB_OK|MB_ICONSTOP "完整更新包下载或校验失败。请检查网络后重新打开无限画布重试。" /SD IDOK
  SetErrorLevel 10
  Abort
install_full:
  StrCpy $1 "/P"
  IfSilent 0 +2
    StrCpy $1 "/S"
  ClearErrors
  ExecWait '"$PLUGINSDIR\full.exe" $1 /UPDATE /D=$INSTDIR' $0
  IfErrors failed
  StrCmp $0 0 0 failed
  !insertmacro RunUpgradeHelper target
  StrCmp $0 0 installed failed

failed:
  MessageBox MB_OK|MB_ICONSTOP "无法完成无限画布更新。请重新打开应用重试，或使用完整安装包修复。" /SD IDOK
  SetErrorLevel 11
  Abort
installed:
SectionEnd

Function .onInstSuccess
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/R" $R1
  IfErrors done
  ClearErrors
  ${GetOptions} $R0 "/ARGS" $R1
  IfErrors 0 +2
    StrCpy $R1 ""
  SetOutPath "$INSTDIR"
  Exec '"$INSTDIR\${BINARY}" $R1'
done:
FunctionEnd
