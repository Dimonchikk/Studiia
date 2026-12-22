; Студія: інсталятор для поточного користувача (без прав адміністратора).
; makensis /INPUTCHARSET UTF8 /DVERSION=2.2.1 /DPAYLOAD=<папка програми> /DOUT=<файл> studiia.nsi
; Ключі й проєкти лежать у Документах, інсталятор їх не чіпає.
Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma
!include MUI2.nsh
!include FileFunc.nsh

!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Studiia"
Name "Студія ${VERSION}"
Caption "Студія ${VERSION}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Студія"
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "Студія"
VIAddVersionKey FileDescription "Студія: встановлення"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey LegalCopyright "Студія"

!define MUI_ICON "..\app\studio.ico"
!define MUI_UNICON "..\app\studio.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\Studio.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Відкрити Студію"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Ukrainian"

Var Waited
Var Moved ; "1" = попередня версія лежить у $INSTDIR.old

!macro PutBack
  ${If} $Moved == "1"
    SetOutPath "$TEMP"
    RMDir /r "$INSTDIR"
    Rename "$INSTDIR.old" "$INSTDIR"
    StrCpy $Moved ""
  ${EndIf}
!macroend

Function .onInstFailed
  !insertmacro PutBack
FunctionEnd

Section
  StrCpy $Waited 0
  SetOutPath "$TEMP"
  ; Минулого разу встановлення обірвалося: попередня версія повертається на місце.
  ${If} ${FileExists} "$INSTDIR.old\Studio.exe"
  ${AndIfNot} ${FileExists} "$INSTDIR\uninstall.exe"
    RMDir /r "$INSTDIR"
    Rename "$INSTDIR.old" "$INSTDIR"
  ${EndIf}
  RMDir /r "$INSTDIR.old"

  ; Папку відкритої програми Windows перейменувати не дає: так видно, що Студія працює.
  ${If} ${FileExists} "$INSTDIR\*.*"
    again:
    ClearErrors
    Rename "$INSTDIR" "$INSTDIR.old"
    ${If} ${Errors}
      ; Після кнопки «Оновлення» Студія ще кілька секунд закривається.
      ${If} $Waited < 20
        IntOp $Waited $Waited + 1
        Sleep 500
        Goto again
      ${EndIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Студія зараз відкрита. Закрийте її і натисніть «Повторити»." /SD IDCANCEL IDRETRY again
      SetErrorLevel 2
      Abort "Нічого не змінено: Студія була відкрита."
    ${EndIf}
    StrCpy $Moved "1"
  ${EndIf}

  ClearErrors
  SetOutPath "$INSTDIR"
  File /r "${PAYLOAD}\*.*"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  ${If} ${Errors}
    SetErrorLevel 3
    Abort "Не вдалося скопіювати файли. Перевірте, чи є 2 ГБ вільного місця."
  ${EndIf}

  CreateShortcut "$DESKTOP\Студія.lnk" "$INSTDIR\Studio.exe"
  CreateShortcut "$SMPROGRAMS\Студія.lnk" "$INSTDIR\Studio.exe"
  WriteRegStr HKCU "${KEY}" DisplayName "Студія"
  WriteRegStr HKCU "${KEY}" DisplayVersion "${VERSION}"
  WriteRegStr HKCU "${KEY}" DisplayIcon "$INSTDIR\Studio.exe"
  WriteRegStr HKCU "${KEY}" InstallLocation "$INSTDIR"
  WriteRegStr HKCU "${KEY}" UninstallString '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${KEY}" QuietUninstallString '"$INSTDIR\uninstall.exe" /S'
  WriteRegStr HKCU "${KEY}" URLInfoAbout "https://github.com/Dimonchikk/Studiia"
  WriteRegDWORD HKCU "${KEY}" NoModify 1
  WriteRegDWORD HKCU "${KEY}" NoRepair 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${KEY}" EstimatedSize "$0"

  ; Щоб Windows одразу показала нову іконку, а не стару з кешу.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'

  StrCpy $Moved ""
  RMDir /r "$INSTDIR.old"
SectionEnd

Section Uninstall
  ${IfNot} ${FileExists} "$INSTDIR\Studio.exe"
    SetErrorLevel 3
    Abort "Тут немає Студії."
  ${EndIf}
  SetOutPath "$TEMP"
  again:
  ClearErrors
  Rename "$INSTDIR\Studio.exe" "$INSTDIR\Studio.removing"
  Delete "$INSTDIR\Studio.removing"
  ${If} ${FileExists} "$INSTDIR\Studio.removing"
    Rename "$INSTDIR\Studio.removing" "$INSTDIR\Studio.exe"
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Студія зараз відкрита. Закрийте її і натисніть «Повторити»." /SD IDCANCEL IDRETRY again
    SetErrorLevel 2
    Abort "Студія відкрита, нічого не видалено."
  ${EndIf}
  RMDir /r "$INSTDIR"
  Delete "$DESKTOP\Студія.lnk"
  Delete "$SMPROGRAMS\Студія.lnk"
  DeleteRegKey HKCU "${KEY}"
  DetailPrint "Ключі і проєкти залишились у Документах, у папці «Студія»."
SectionEnd
