Unicode true
RequestExecutionLevel user
ManifestDPIAware true
!include "LogicLib.nsh"
!include "x64.nsh"
!include ".stage\size.nsh"
!define VER "0.1.0"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\D4t4gent"
!define WV "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
Name "D4t4gent"
Icon "..\web\brand\favicon.ico"
UninstallIcon "..\web\brand\favicon.ico"
OutFile "release\D4t4gent-${VER}-windows-x64-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\D4t4gent"
SetCompressor /SOLID lzma
SetCompressorDictSize 16
SilentUnInstall silent
VIProductVersion "0.1.0.0"
VIAddVersionKey "ProductName" "D4t4gent"
VIAddVersionKey "FileDescription" "D4t4gent Desktop"
VIAddVersionKey "FileVersion" "${VER}"
VIAddVersionKey "LegalCopyright" "D4t4gent contributors"
Var interactive
Var tries
Function .onInit
  StrCpy $interactive 0
  IfSilent +2
  StrCpy $interactive 1
  SetSilent silent
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\D4t4gent"
  ${IfNot} ${RunningX64}
    SetErrorLevel 1633
    Abort
  ${EndIf}
  System::Call 'kernel32::CreateMutexW(p0,i0,w "Local\D4t4gent.UserSetup") p.r1 ?e'
  Pop $0
  ${If} $0 = 183
    SetErrorLevel 1618
    Abort
  ${EndIf}
FunctionEnd


Section
  SetShellVarContext current
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  ReadRegStr $0 HKLM "${WV}" "pv"
  ReadRegStr $1 HKCU "${WV}" "pv"
  ${If} $0 == ""
  ${AndIf} $1 == ""
    File ".stage\tools\WebView2Setup.exe"
    ExecWait '"$PLUGINSDIR\WebView2Setup.exe" /silent /install' $2
    ${If} $2 != 0
      SetErrorLevel 1603
      Quit
    ${EndIf}
  ${EndIf}
  ${If} $interactive = 1
    File /oname=DesktopSetup.exe ".stage\app\D4t4gent.exe"
    File ".stage\app\WebView2Loader.dll"
    ClearErrors
    Exec '"$PLUGINSDIR\DesktopSetup.exe" --installer'
    IfErrors failed
    StrCpy $tries 0
    waitaccept:
      IfFileExists "$PLUGINSDIR\cancel.flag" cancelled
      IfFileExists "$PLUGINSDIR\accept.flag" accepted
      Sleep 120
      IntOp $tries $tries + 1
      IntCmp $tries 5000 cancelled waitaccept cancelled
    accepted:
  ${EndIf}
  SetOutPath "$INSTDIR"
  IfFileExists "$INSTDIR\app\D4t4gent.exe" 0 fresh
    ClearErrors
    FileOpen $0 "$INSTDIR\app\D4t4gent.exe" a
    IfErrors failed
    FileClose $0
  fresh:
  IfFileExists "$INSTDIR\pending\*.*" failed
  SetOutPath "$INSTDIR\pending"
  ClearErrors
  File /r ".stage\app\*.*"
  IfErrors rollback
  SetOutPath "$INSTDIR"
  IfFileExists "$INSTDIR\app\D4t4gent.exe" 0 switch
    ClearErrors
    Rename "$INSTDIR\app" "$INSTDIR\previous"
    IfErrors rollback
  switch:
    ClearErrors
    Rename "$INSTDIR\pending" "$INSTDIR\app"
    IfErrors recover
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    SetOutPath "$INSTDIR\app"
    CreateShortcut "$SMPROGRAMS\D4t4gent.lnk" "$INSTDIR\app\D4t4gent.exe"
    CreateShortcut "$DESKTOP\D4t4gent.lnk" "$INSTDIR\app\D4t4gent.exe"
    WriteRegStr HKCU "${KEY}" "DisplayName" "D4t4gent"
    WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VER}"
    WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\app\D4t4gent.exe"
    WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegDWORD HKCU "${KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
    WriteRegDWORD HKCU "${KEY}" "EstimatedSize" ${APPKB}
    IfFileExists "$INSTDIR\previous\D4t4gent.exe" 0 +2
      RMDir /r "$INSTDIR\previous"
    ${If} $interactive = 1
      FileOpen $0 "$PLUGINSDIR\done.flag" w
      FileClose $0
      Sleep 600
      Exec '"$INSTDIR\app\D4t4gent.exe"'
    ${EndIf}
    SetErrorLevel 0
    Goto end
  recover:
    Rename "$INSTDIR\previous" "$INSTDIR\app"
  rollback:
    SetOutPath "$INSTDIR"
    RMDir /r "$INSTDIR\pending"
  failed:
    ${If} $interactive = 1
      FileOpen $0 "$PLUGINSDIR\error.flag" w
      FileClose $0
      StrCpy $tries 0
      waiterror:
        IfFileExists "$PLUGINSDIR\cancel.flag" +4
        Sleep 200
        IntOp $tries $tries + 1
        IntCmp $tries 450 +1 waiterror +1
    ${EndIf}
    SetErrorLevel 1603
    Goto end
  cancelled:
    SetErrorLevel 1602
  end:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\D4t4gent" 0 blocked
  IfFileExists "$INSTDIR\app\D4t4gent.exe" 0 blocked
  ClearErrors
  FileOpen $0 "$INSTDIR\app\D4t4gent.exe" a
  IfErrors blocked
  FileClose $0
  Delete "$SMPROGRAMS\D4t4gent.lnk"
  Delete "$DESKTOP\D4t4gent.lnk"
  DeleteRegKey HKCU "${KEY}"
  RMDir /r "$INSTDIR\app"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Goto done
  blocked:
    SetErrorLevel 1603
  done:
SectionEnd
