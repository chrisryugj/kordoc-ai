; KorDoc AI NSIS installer hooks (tauri.conf.json > bundle.windows.nsis.installerHooks).
; Keep this file ASCII only: NSIS reads an !include file without a BOM in the build machine's ANSI code page.
;
; The app adds its Explorer right-click menu itself (Settings, or "kordoc-ai.exe --shell-menu install"):
; one key per extension, HKCU\Software\Classes\SystemFileAssociations\<ext>\shell\KorDoc, plus the folder menu
; HKCU\Software\Classes\Directory\shell\KorDoc and Directory\Background\shell\KorDoc (src-tauri/src/shell.rs,
; a unit test there checks this list against EXTS and FOLDER_KEYS). A real uninstall removes exactly those keys so no dead menu
; stays behind. They are kept when the uninstaller only clears the way for a newer version into the same folder:
;   $UpdateMode = 1     run with /UPDATE (updater)
;   $EXEDIR = $INSTDIR  run in place with _?= by a newer installer ("uninstall before installing", the default
;                       choice for a manual upgrade); a normal uninstall first copies itself to %TEMP%.

; Another AI app (Claude Desktop, Cursor, Codex ...) that the user connected over MCP keeps running the bundled
; node.exe from this folder ("<INSTDIR>\node\node.exe ... --mcp"). Tauri only checks kordoc-ai.exe, so an upgrade
; or uninstall met a locked node.exe ("Error opening file for writing", or old and new files mixed).
; Stop only node.exe processes whose path is exactly this install's bundled engine, $INSTDIR\node\node.exe (other Node
; programs are left alone: matching every node.exe under $INSTDIR also stopped other programs' node.exe when the install folder
; was a shared one such as C:\Program Files itself or the desktop). The folder goes to
; PowerShell through an environment variable, not inside the command, so any folder name is safe. The engines are found with
; Get-Process, not WMI (a broken WMI service, not rare on managed PCs, hung Get-CimInstance and the whole installer with it),
; and nsExec gives up after 15 seconds. Same script as the MSI fragment. Script (UTF-16LE, base64):
;   $d=$env:KD_DIR;if(!$d){exit};$d=$d.TrimEnd('\')+'\node\node.exe';Get-Process node -EA 0|?{$_.Path -eq $d}|Stop-Process -Force -EA 0
; The installer is 32-bit: without turning off file system redirection $SYSDIR\WindowsPowerShell starts the 32-bit PowerShell
; (SysWOW64), which cannot read the Path of the 64-bit node.exe, so no engine was ever stopped.
!macro KORDOC_STOP_ENGINES
  Push $0 ; keep the installer's $0 (nsExec leaves its exit code on the stack)
  System::Call 'Kernel32::SetEnvironmentVariable(t "KD_DIR", t "$INSTDIR")i'
  ${If} ${RunningX64}
    ${DisableX64FSRedirection}
  ${EndIf}
  nsExec::Exec /TIMEOUT=15000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -EncodedCommand JABkAD0AJABlAG4AdgA6AEsARABfAEQASQBSADsAaQBmACgAIQAkAGQAKQB7AGUAeABpAHQAfQA7ACQAZAA9ACQAZAAuAFQAcgBpAG0ARQBuAGQAKAAnAFwAJwApACsAJwBcAG4AbwBkAGUAXABuAG8AZABlAC4AZQB4AGUAJwA7AEcAZQB0AC0AUAByAG8AYwBlAHMAcwAgAG4AbwBkAGUAIAAtAEUAQQAgADAAfAA/AHsAJABfAC4AUABhAHQAaAAgAC0AZQBxACAAJABkAH0AfABTAHQAbwBwAC0AUAByAG8AYwBlAHMAcwAgAC0ARgBvAHIAYwBlACAALQBFAEEAIAAwAA=='
  ${If} ${RunningX64}
    ${EnableX64FSRedirection}
  ${EndIf}
  Pop $0
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro KORDOC_STOP_ENGINES
!macroend

; Other AI apps (Claude Desktop, Cursor, Codex ...) connected over MCP point at this folder's node.exe. After the files were gone
; each of them showed an MCP server error on every start. A real uninstall runs the bundled engine once with --mcp-remove: it removes
; only the kordoc-ai entries that point at this install (node-sidecar/src/core/mcp-setup removeMcpConfig), keeping a backup of each file.
; The template asks to close a running app only after this hook. Ask first here too (the template's macro, allowed in hooks
; since Tauri CLI 2.6): cancelling there used to leave the app installed but its MCP entries already removed.
!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  !insertmacro KORDOC_STOP_ENGINES
  ${If} $UpdateMode <> 1
  ${AndIf} $EXEDIR != $INSTDIR
    Push $0
    nsExec::Exec /TIMEOUT=20000 '"$INSTDIR\node\node.exe" "$INSTDIR\node-sidecar\dist\bundle.mjs" --mcp-remove'
    Pop $0
    Pop $0
  ${EndIf}
!macroend

; The menu keys go only after the uninstall really went through: the template asks to close a running app after PREUNINSTALL,
; and cancelling there kept the app but its right-click menu was already gone.
; A key goes only when this install wrote it or it carries no mark (written by an old version): the app writes KorDocExe, the hex of
; its own kordoc-ai.exe path in lower case as UTF-8 bytes (shell.rs exe_mark). A per-machine MSI install that the same user ran
; later and that put its own menu there keeps it (the MSI fragment follows the same rule). This install's mark ($2) comes from
; PowerShell, the folder again through KD_DIR. nsExec takes stdout and stderr together, so the script prints nothing else: no
; progress records, no cmdlet that loads a module (a first start of PowerShell can report "Preparing modules"). Script (UTF-16LE, base64):
;   $ProgressPreference='SilentlyContinue';$d=$env:KD_DIR;if(!$d){exit};$d=$d.TrimEnd('\')+'\';[Console]::Out.Write(-join([Text.Encoding]::UTF8.GetBytes(($d+'kordoc-ai.exe').ToLowerInvariant())|%{$_.ToString('x2')}))
; If PowerShell fails or times out, $2 is not a mark and only keys without a mark go.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIf} $EXEDIR != $INSTDIR
    Push $1
    Push $2
    System::Call 'Kernel32::SetEnvironmentVariable(t "KD_DIR", t "$INSTDIR")i'
    nsExec::ExecToStack /TIMEOUT=15000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -EncodedCommand JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsAJABkAD0AJABlAG4AdgA6AEsARABfAEQASQBSADsAaQBmACgAIQAkAGQAKQB7AGUAeABpAHQAfQA7ACQAZAA9ACQAZAAuAFQAcgBpAG0ARQBuAGQAKAAnAFwAJwApACsAJwBcACcAOwBbAEMAbwBuAHMAbwBsAGUAXQA6ADoATwB1AHQALgBXAHIAaQB0AGUAKAAtAGoAbwBpAG4AKABbAFQAZQB4AHQALgBFAG4AYwBvAGQAaQBuAGcAXQA6ADoAVQBUAEYAOAAuAEcAZQB0AEIAeQB0AGUAcwAoACgAJABkACsAJwBrAG8AcgBkAG8AYwAtAGEAaQAuAGUAeABlACcAKQAuAFQAbwBMAG8AdwBlAHIASQBuAHYAYQByAGkAYQBuAHQAKAApACkAfAAlAHsAJABfAC4AVABvAFMAdAByAGkAbgBnACgAJwB4ADIAJwApAH0AKQApAA=='
    Pop $2 ; exit code
    Pop $2 ; printed text: the mark
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.hwp\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.hwp\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.hwpx\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.hwpx\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.hml\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.hml\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.hwpml\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.hwpml\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.pdf\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.pdf\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.docx\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.docx\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.xls\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.xls\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.xlsx\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.xlsx\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.pptx\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.pptx\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.png\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.png\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.jpg\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.jpg\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.jpeg\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.jpeg\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\SystemFileAssociations\.webp\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.webp\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\Directory\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\Directory\shell\KorDoc"
    ${EndIf}
    ReadRegStr $1 HKCU "Software\Classes\Directory\Background\shell\KorDoc" "KorDocExe"
    ${If} $1 == ""
    ${OrIf} $1 == $2
      DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\KorDoc"
    ${EndIf}
    Pop $2
    Pop $1
  ${EndIf}
!macroend
