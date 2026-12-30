Unicode true
RequestExecutionLevel user
; 非固实 LZMA：脚本与 hpatchz.exe 走 LZMA 压缩，已用 Zstd-21 压缩的二进制补丁用 SetCompress off 避免二次压缩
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
VIAddVersionKey "FileDescription" "${PRODUCT} 差分更新"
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
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\InfiniteCanvas.WindowsDeltaUpgrade") p.r1 ?e'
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
  SetCompress auto
  File "/oname=upgrade.ps1" "${HELPER}"
  File "/oname=upgrade.json" "${INVENTORY}"
  IfErrors failed
  System::Call 'kernel32::SetEnvironmentVariableW(w "IC_WINDOWS_UPGRADE_WORK", w "$PLUGINSDIR") i.r0'
  StrCmp $0 1 0 failed
  System::Call 'kernel32::SetEnvironmentVariableW(w "IC_WINDOWS_UPGRADE_INSTALL", w "$INSTDIR") i.r0'
  StrCmp $0 1 0 failed
  System::Call 'kernel32::SetEnvironmentVariableW(w "IC_WINDOWS_UPGRADE_VERSION", w "${VERSION}") i.r0'
  StrCmp $0 1 0 failed
  System::Call 'kernel32::SetEnvironmentVariableW(w "IC_WINDOWS_UPGRADE_PRODUCT", w "${PRODUCT}") i.r0'
  StrCmp $0 1 0 failed
  System::Call 'kernel32::SetEnvironmentVariableW(w "IC_WINDOWS_UPGRADE_ESTIMATED_KB", w "${ESTIMATED_KB}") i.r0'
  StrCmp $0 1 0 failed

  ; 已安装更高版本时保留高版本；同版本时校验目标文件表
  ClearErrors
  GetDLLVersion "$INSTDIR\${BINARY}" $0 $1
  IfErrors check_baseline
  IntCmpU $0 ${VERSION_HIGH} same_major_minor check_baseline installed
same_major_minor:
  IntCmpU $1 ${VERSION_LOW} check_target check_baseline installed

check_baseline:
  DetailPrint "正在校验本地 ${BASELINE_VERSION} 更新基线…"
  !insertmacro RunUpgradeHelper baseline
  StrCmp $0 0 stage_patch full

stage_patch:
  DetailPrint "基线匹配，正在解压差分补丁与引擎…"
  ClearErrors
  SetCompress auto
  File "/oname=hpatchz.exe" "${HPATCHZ}"
  !ifdef PAYLOAD_DIR
    SetOutPath "$PLUGINSDIR\payload"
    File /r "${PAYLOAD_DIR}\*.*"
    SetOutPath "$PLUGINSDIR"
  !endif
  ; patch.hdiff 已由 hdiffz + Zstd-21 极限压缩，关闭二次压缩避免浪费时间与内存
  SetCompress off
  File "/oname=patch.hdiff" "${PATCH}"
  SetCompress auto
  IfErrors full

  DetailPrint "正在应用 HDiffPatch 差分更新…"
  !insertmacro RunUpgradeHelper apply
  StrCmp $0 0 check_target full

check_target:
  DetailPrint "正在校验目标版本完整性…"
  !insertmacro RunUpgradeHelper target
  StrCmp $0 0 installed full

full:
  DetailPrint "基线不匹配或差分回退，正在下载完整安装包…"
  !insertmacro RunUpgradeHelper download
  StrCmp $0 0 install_full
  MessageBox MB_OK|MB_ICONSTOP "完整更新包下载或校验失败。请检查网络后重新打开无限画布重试。" /SD IDOK
  SetErrorLevel 10
  Abort

install_full:
  DetailPrint "正在安装完整更新包…"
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
  DetailPrint "无限画布 ${VERSION} 更新完成。"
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
