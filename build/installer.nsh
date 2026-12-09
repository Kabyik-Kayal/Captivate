; Optional downloads, chosen on their own installer page (both on by default; /S installs both).
!include nsDialogs.nsh
!include LogicLib.nsh

!ifndef BUILD_UNINSTALLER
Var DepWhisper
Var DepFfmpeg
Var DepWhisperBox
Var DepFfmpegBox

!macro customInit
  StrCpy $DepWhisper ${BST_CHECKED}
  StrCpy $DepFfmpeg ${BST_CHECKED}
!macroend

; Defined inside the macro so MUI2 is already loaded when it is expanded.
!macro customPageAfterChangeDir
  Page custom DepsPageCreate DepsPageLeave

  Function DepsPageCreate
    !insertmacro MUI_HEADER_TEXT "Optional components" "Downloaded now from the internet. Captioning works without them."
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateCheckbox} 0 0 100% 12u "Speech following: whisper.cpp + Whisper small model (~475 MB)"
    Pop $DepWhisperBox
    ${NSD_SetState} $DepWhisperBox $DepWhisper
    ${NSD_CreateLabel} 12u 14u 95% 24u "Lets Captivate listen to the stage and advance cues automatically. Runs locally; no audio leaves the computer. Saved in %LOCALAPPDATA%\Captivate\whisper."
    Pop $0
    ${NSD_CreateCheckbox} 0 46u 100% 12u "ffmpeg (~37 MB)"
    Pop $DepFfmpegBox
    ${NSD_SetState} $DepFfmpegBox $DepFfmpeg
    ${NSD_CreateLabel} 12u 60u 95% 24u "Converts rehearsal recordings (audio or video) so the transcribe command can test speech following. Not needed to run a show. Saved in %LOCALAPPDATA%\Captivate\ffmpeg."
    Pop $0
    ${NSD_CreateLabel} 0 92u 100% 24u "Skipped items can be added later by running this installer again."
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function DepsPageLeave
    ${NSD_GetState} $DepWhisperBox $DepWhisper
    ${NSD_GetState} $DepFfmpegBox $DepFfmpeg
  FunctionEnd
!macroend

!macro customInstall
  StrCpy $1 ""
  ${If} $DepWhisper == ${BST_CHECKED}
    StrCpy $1 "$1 -Whisper"
  ${EndIf}
  ${If} $DepFfmpeg == ${BST_CHECKED}
    StrCpy $1 "$1 -Ffmpeg"
  ${EndIf}
  ${If} $1 != ""
    DetailPrint "Downloading optional components (skipped if already present)..."
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\setup-deps.ps1"$1'
    Pop $0
    ${If} $0 != "0"
      DetailPrint "Optional download did not finish (exit code $0). Captions still work."
    ${EndIf}
  ${EndIf}
!macroend
!endif
