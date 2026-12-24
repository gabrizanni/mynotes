; Tauri installs in %LOCALAPPDATA%\<product name>, and %LOCALAPPDATA%\MyNotes is where MyNotes keeps
; the student's settings, recordings and lessons (src/mynotes/workspace.py): the app goes beside it.
Function KeepAppOutOfTheWork
  ${If} $INSTDIR == "$LOCALAPPDATA\MyNotes"
    StrCpy $INSTDIR "$LOCALAPPDATA\MyNotes Desktop"
  ${EndIf}
FunctionEnd

; Before the page that shows the folder; a silent installation has no pages.
!define MUI_CUSTOMFUNCTION_GUIINIT KeepAppOutOfTheWork

!macro NSIS_HOOK_PREINSTALL
  Call KeepAppOutOfTheWork
  SetOutPath $INSTDIR
!macroend
