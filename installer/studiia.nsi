; Студія: інсталятор для поточного користувача (без прав адміністратора).
; makensis /INPUTCHARSET UTF8 /DVERSION=2.2.1 /DPAYLOAD=<папка програми> /DOUT=<файл> studiia.nsi
; Ключі й проєкти лежать у Документах, інсталятор їх не чіпає.
Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma
!include MUI2.nsh
!include FileFunc.nsh
; Список файлів програми з build.ps1. Папку вибирає людина, у ній можуть бути її файли:
; видаляється тільки те, що поставив інсталятор.
!include "${LIST}"

!define OPENED "Студія зараз відкрита. Закрийте її, а також Claude і ChatGPT, якщо вони підключені до Студії. Потім натисніть «Повторити»."
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Studiia"
Name "Студія ${VERSION}"
Caption "Студія ${VERSION}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Студія"
InstallDirRegKey HKCU "${KEY}" InstallLocation ; оновлення йде туди, де програма вже стоїть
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
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckFolder
!define MUI_DIRECTORYPAGE_TEXT_TOP "Виберіть папку для Студії або залиште стандартну. Ключі й проєкти лежатимуть у Документах, готові роботи — на робочому столі."
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipQuestion
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Ukrainian"

Var Waited
Var Before ; де програма стояла до цього
Var Now ; "1" = видалення з налаштувань Студії: там уже про все запитали
Var Moved ; "1" = попередня версія лежить у $INSTDIR.old

!macro PutBack
  ${If} $Moved == "1"
    SetOutPath "$TEMP"
    RMDir /r "$INSTDIR"
    Rename "$INSTDIR.old" "$INSTDIR"
    StrCpy $Moved ""
  ${EndIf}
!macroend

; Прибирає програму з папки. Чужі файли й саму папку, якщо вона не порожня, лишає.
!macro CleanFolder DIR
  !insertmacro RemoveProgramFiles "${DIR}"
  Delete "${DIR}\uninstall.exe"
  Delete "${DIR}\Studio.removing"
  RMDir "${DIR}"
!macroend

; Після оновлення: стара програма видаляється, а чужі файли зі старої папки повертаються на місце.
!macro FinishOld
  !insertmacro CleanFolder "$INSTDIR.old"
  ${If} ${FileExists} "$INSTDIR.old\*.*"
    FindFirst $R0 $R1 "$INSTDIR.old\*"
    ${DoWhile} $R1 != ""
      ${If} $R1 != "."
      ${AndIf} $R1 != ".."
        Rename "$INSTDIR.old\$R1" "$INSTDIR\$R1"
      ${EndIf}
      FindNext $R0 $R1
    ${Loop}
    FindClose $R0
    RMDir "$INSTDIR.old"
  ${EndIf}
!macroend

; Чи можна ставити в $INSTDIR. У папку з чужими файлами програма не розсипається, а створює свою всередині.
Function FixFolder
  ${If} $INSTDIR == "$DOCUMENTS\Студія"
  ${OrIf} $INSTDIR == "$DESKTOP\Студія"
    StrCpy $INSTDIR "$INSTDIR\Програма" ; там лежать проєкти й готові роботи
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\*.*"
  ${AndIfNot} ${FileExists} "$INSTDIR\Studio.exe"
  ${AndIfNot} ${FileExists} "$INSTDIR.old\Studio.exe"
    StrCpy $0 ""
    FindFirst $R0 $R1 "$INSTDIR\*"
    ${DoWhile} $R1 != ""
      ${If} $R1 != "."
      ${AndIf} $R1 != ".."
        StrCpy $0 "1"
      ${EndIf}
      FindNext $R0 $R1
    ${Loop}
    FindClose $R0
    ${If} $0 == "1"
      StrCpy $INSTDIR "$INSTDIR\Студія"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function CheckFolder
  Call FixFolder
  ; Пробний файл: у «Program Files» без прав адміністратора писати не можна.
  StrCpy $1 "0"
  ${IfNot} ${FileExists} "$INSTDIR\*.*"
    StrCpy $1 "1"
  ${EndIf}
  ClearErrors
  CreateDirectory "$INSTDIR"
  FileOpen $0 "$INSTDIR\studiia-test.tmp" w
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONEXCLAMATION "У цю папку Windows не дає записувати:$\n$INSTDIR$\n$\nВиберіть іншу." /SD IDOK
    Abort
  ${EndIf}
  FileClose $0
  Delete "$INSTDIR\studiia-test.tmp"
  ${If} $1 == "1"
    RMDir "$INSTDIR"
  ${EndIf}
FunctionEnd

Function .onInstFailed
  !insertmacro PutBack
FunctionEnd

Section
  StrCpy $Waited 0
  SetOutPath "$TEMP"
  Call FixFolder
  ReadRegStr $Before HKCU "${KEY}" InstallLocation
  ; Переїзд в іншу папку: стара програма має бути закрита, інакше її не прибрати.
  ${If} $Before != ""
  ${AndIf} $Before != $INSTDIR
  ${AndIf} ${FileExists} "$Before\Studio.exe"
    closed:
    ClearErrors
    FileOpen $0 "$Before\Studio.exe" a
    ${If} ${Errors}
      ${If} $Waited < 20
        IntOp $Waited $Waited + 1
        Sleep 500
        Goto closed
      ${EndIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${OPENED}" /SD IDCANCEL IDRETRY closed
      SetErrorLevel 2
      Abort "Нічого не змінено: Студія була відкрита."
    ${EndIf}
    FileClose $0
  ${Else}
    StrCpy $Before ""
  ${EndIf}
  ; Минулого разу встановлення обірвалося: попередня версія повертається на місце.
  ${If} ${FileExists} "$INSTDIR.old\Studio.exe"
  ${AndIfNot} ${FileExists} "$INSTDIR\uninstall.exe"
    RMDir /r "$INSTDIR"
    Rename "$INSTDIR.old" "$INSTDIR"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR.old\*.*"
    !insertmacro FinishOld
  ${EndIf}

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
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${OPENED}" /SD IDCANCEL IDRETRY again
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

  ${If} $Moved == "1"
    StrCpy $Moved ""
    !insertmacro FinishOld
  ${EndIf}
  ${If} $Before != ""
    !insertmacro CleanFolder "$Before"
  ${EndIf}
SectionEnd

Function un.onInit
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/NOW" $1
  ${IfNot} ${Errors}
    StrCpy $Now "1"
    SetAutoClose true
  ${EndIf}
FunctionEnd

Function un.SkipQuestion
  ${If} $Now == "1"
    Abort
  ${EndIf}
FunctionEnd

Section Uninstall
  ${IfNot} ${FileExists} "$INSTDIR\Studio.exe"
    SetErrorLevel 3
    Abort "Тут немає Студії."
  ${EndIf}
  StrCpy $Waited 0
  SetOutPath "$TEMP"
  again:
  ClearErrors
  Rename "$INSTDIR\Studio.exe" "$INSTDIR\Studio.removing"
  Delete "$INSTDIR\Studio.removing"
  ${If} ${FileExists} "$INSTDIR\Studio.removing"
    Rename "$INSTDIR\Studio.removing" "$INSTDIR\Studio.exe"
    ${If} $Waited < 20
      IntOp $Waited $Waited + 1
      Sleep 500
      Goto again
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${OPENED}" /SD IDCANCEL IDRETRY again
    SetErrorLevel 2
    Abort "Студія відкрита, нічого не видалено."
  ${EndIf}
  !insertmacro CleanFolder "$INSTDIR"
  RMDir /r "$TEMP\Studiia-update"
  Delete "$DESKTOP\Студія.lnk"
  Delete "$SMPROGRAMS\Студія.lnk"
  DeleteRegKey HKCU "${KEY}"
  ${If} $Now == "1"
    RMDir /r "$APPDATA\Студія" ; кеш вікна
    MessageBox MB_OK|MB_ICONINFORMATION "Студію видалено." /SD IDOK
  ${Else}
    DetailPrint "Ключі і проєкти залишились у Документах, у папці «Студія»."
  ${EndIf}
SectionEnd
