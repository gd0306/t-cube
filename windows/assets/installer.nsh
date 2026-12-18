!macro customInit
  SetRegView 64
  ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" "CurrentBuildNumber"
  ${If} $R0 < 19045
    MessageBox MB_ICONSTOP "T-Cube requires Windows 10 22H2 (19045) or Windows 11."
    Abort
  ${EndIf}
!macroend

!macro customFinishPage
  Var TCubeLoginError
  Var TCubeBlocked
  Var TCubeLoginState
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_TEXT "Start T-Cube when I sign in"
  !define MUI_FINISHPAGE_RUN_FUNCTION TCubeLoginHandled
  !define MUI_FINISHPAGE_SHOWREADME
  !define MUI_FINISHPAGE_SHOWREADME_TEXT "Launch T-Cube now"
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION TCubeLaunchNow
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW TCubeInitOptions
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE TCubeSaveOptions
  !insertmacro MUI_PAGE_FINISH

  ; The fixed name matches the app's Electron login item. Never wait on
  ; T-Cube.exe from a finish-page callback, even on a cold first launch.
  !define TCUBE_RUN "Software\Microsoft\Windows\CurrentVersion\Run"
  !define TCUBE_APPROVED "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
  !define TCUBE_ITEM "electron.app.T-Cube"

  Function TCubeReadLogin
    ; Leave unrelated or system-disabled registrations untouched.
    StrCpy $TCubeLoginState "blocked"
    ReadRegStr $0 HKCU "${TCUBE_RUN}" "${TCUBE_ITEM}"
    ${If} $0 != ""
    ${AndIf} $0 != '"$appExe"'
    ${AndIf} $0 != "$appExe"
      Return
    ${EndIf}
    ; Read the 64-bit REG_BINARY approval flag, without writing Windows policy.
    System::Alloc 64
    Pop $1
    ${If} $1 == 0
      Return
    ${EndIf}
    System::Call 'advapi32::RegGetValueW(p 0x80000001, w "${TCUBE_APPROVED}", w "${TCUBE_ITEM}", i 0x10008, p 0, p r1, *i 64) i.r2'
    ${If} $2 == 0
      System::Call '*$1(&i1 .r3)'
    ${EndIf}
    System::Free $1
    ${If} $2 == 0
      ${If} $3 != 0
      ${AndIf} $3 != 2
        Return
      ${EndIf}
    ${ElseIf} $2 != 2
      ; ERROR_FILE_NOT_FOUND means Windows has no approval override.
      Return
    ${EndIf}
    ${If} $0 != ""
      StrCpy $TCubeLoginState "on"
    ${ElseIf} ${FileExists} "$APPDATA\T-Cube\login-startup.json"
      StrCpy $TCubeLoginState "off"
    ${Else}
      StrCpy $TCubeLoginState "new"
    ${EndIf}
  FunctionEnd

  Function TCubeInitOptions
    IfRebootFlag done 0
    StrCpy $TCubeLoginError "Could not configure startup. Check Startup apps in Windows Settings."
    StrCpy $TCubeBlocked "Startup managed by Windows"
    ${If} $LANGUAGE == 2052
      ${NSD_SetText} $mui.FinishPage.Run "开机自启 T-Cube"
      ${NSD_SetText} $mui.FinishPage.ShowReadme "立即启动 T-Cube"
      StrCpy $TCubeLoginError "无法设置开机自启，请在 Windows 设置的启动应用中检查。"
      StrCpy $TCubeBlocked "开机自启由 Windows 管理"
    ${EndIf}
    Call TCubeReadLogin
    ${If} $TCubeLoginState == "on"
    ${OrIf} $TCubeLoginState == "new"
      ${NSD_Check} $mui.FinishPage.Run
    ${Else}
      ${NSD_Uncheck} $mui.FinishPage.Run
      ${If} $TCubeLoginState == "blocked"
        EnableWindow $mui.FinishPage.Run 0
        ${NSD_SetText} $mui.FinishPage.Run "$TCubeBlocked"
      ${EndIf}
    ${EndIf}
    done:
  FunctionEnd

  Function TCubeSaveOptions
    IfRebootFlag done 0
    StrCmp $TCubeLoginState "blocked" done
    Call TCubeReadLogin
    StrCmp $TCubeLoginState "blocked" done
    ${NSD_GetState} $mui.FinishPage.Run $4
    ClearErrors
    ${If} $4 == ${BST_CHECKED}
      StrCpy $5 "true"
      ${If} $TCubeLoginState != "on"
        WriteRegStr HKCU "${TCUBE_RUN}" "${TCUBE_ITEM}" '"$appExe"'
      ${EndIf}
    ${Else}
      StrCpy $5 "false"
      ${If} $TCubeLoginState == "on"
        DeleteRegValue HKCU "${TCUBE_RUN}" "${TCUBE_ITEM}"
      ${EndIf}
    ${EndIf}
    IfErrors failed
    ; First launch uses file presence to distinguish an explicit opt-out
    ; from a fresh setup. Never replace an existing user preference file.
    IfFileExists "$APPDATA\T-Cube\login-startup.json" done
    CreateDirectory "$APPDATA\T-Cube"
    IfErrors failed
    GetTempFileName $6 "$APPDATA\T-Cube"
    IfErrors failed
    FileOpen $7 "$6" w
    IfErrors cleanup
    FileWrite $7 '{"version":1,"enabled":$5}'
    FileClose $7
    IfErrors cleanup
    Rename "$6" "$APPDATA\T-Cube\login-startup.json"
    IfErrors cleanup done
    cleanup:
      Delete "$6"
    failed:
      MessageBox MB_ICONEXCLAMATION "$TCubeLoginError"
    done:
  FunctionEnd

  Function TCubeLoginHandled
    ; The leave callback handles both checked and unchecked states.
  FunctionEnd

  Function TCubeLaunchNow
    StrCpy $1 ""
    ${If} ${isUpdated}
      StrCpy $1 "--updated"
    ${EndIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd
!macroend
