; Central Station NSIS customisation.
;  - The installer always shows the directory page so you can choose where to install
;    (for example a folder on another drive). Updates reuse the folder you chose.
;  - A "Shortcuts" page offers a desktop shortcut (a Start menu shortcut is always created).
;    Updates keep whatever you had before.

!include nsDialogs.nsh
!include LogicLib.nsh

!ifndef BUILD_UNINSTALLER
  Var CsDesktopCheckbox
  Var CsDesktopShortcut

  Function CsShortcutsPage
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 14u "Choose where Central Station should appear."
    Pop $0
    ${NSD_CreateCheckbox} 0 20u 100% 12u "Create a &desktop shortcut"
    Pop $CsDesktopCheckbox
    ${If} $CsDesktopShortcut == "1"
      ${NSD_Check} $CsDesktopCheckbox
    ${EndIf}
    ${NSD_CreateLabel} 0 42u 100% 60u "A Start menu shortcut is always created.$\r$\n$\r$\nTo pin Central Station to the taskbar, start it, right-click its taskbar button and choose Pin to taskbar (Windows does not let installers do this).$\r$\n$\r$\nYou can add or remove shortcuts later in Central Station: Settings > Window && startup."
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function CsShortcutsLeave
    ${NSD_GetState} $CsDesktopCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $CsDesktopShortcut "1"
    ${Else}
      StrCpy $CsDesktopShortcut "0"
    ${EndIf}
  FunctionEnd
!endif

!macro preInit
  !ifndef BUILD_UNINSTALLER
    ; Fresh install: offer the desktop shortcut. Upgrade: keep the user's choice.
    StrCpy $CsDesktopShortcut "1"
    ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" CsInstalled
    ${If} $1 == "1"
      IfFileExists "$DESKTOP\${SHORTCUT_NAME}.lnk" +2 0
      StrCpy $CsDesktopShortcut "0"
    ${EndIf}
  !endif
!macroend

!macro customPageAfterChangeDir
  Page custom CsShortcutsPage CsShortcutsLeave
!macroend

!macro customInstall
  WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" CsInstalled "1"
  ${If} $CsDesktopShortcut == "1"
    CreateShortCut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
    WinShell::SetLnkAUMI "$DESKTOP\${SHORTCUT_NAME}.lnk" "${APP_ID}"
  ${Else}
    Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
    DeleteRegValue HKCU "${INSTALL_REGISTRY_KEY}" CsInstalled
  ${EndIf}
!macroend
