; Extra install step: fetch speech-follow dependencies (whisper.cpp and the "small" model).
!macro customInstall
  DetailPrint "Setting up speech follow (downloads about 475 MB; skipped if already present)..."
  SetDetailsPrint listonly
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\setup-deps.ps1"'
  Pop $0
  SetDetailsPrint both
  ${If} $0 != "0"
    DetailPrint "Speech follow setup did not finish (exit code $0). Captions still work."
  ${EndIf}
!macroend
