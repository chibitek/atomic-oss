; Atomic's additions to electron-builder's assisted NSIS installer
; (electron-builder.yml nsis.include). One rule: a computer has ONE Atomic.
;
; electron-builder registers a per-user install (HKCU, %LOCALAPPDATA%\Programs\
; Atomic) and a per-machine install (HKLM, Program Files\Atomic) separately,
; under the same app GUID, and its "Anyone who uses this computer / Only for
; me" page lets a person pick the other scope from the one already installed.
; That is how a PC ends up with two copies of Atomic side by side (0.1.125 on
; Erick's Zenbook): the older one keeps its shortcuts and keeps starting.
;
;   customInstallMode  an existing install decides the scope, so the page is
;                      skipped and an install or update always replaces it;
;   customInstall      after installing, any OTHER copy of Atomic (the other
;                      scope, or a 32-bit registry view an older build wrote)
;                      is uninstalled silently. Its uninstaller keeps the
;                      user's data (deleteAppDataOnUninstall: false): the
;                      workspace in ~/.atomic-app and AppData stay.
;
; Single instance across copies is the app's (electron/single-instance.mjs):
; every copy uses the same userData folder, so the same lock.

!macro customInstallMode
!ifndef BUILD_UNINSTALLER
  ReadRegStr $R8 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $R9 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${if} $R8 != ""
    ; Atomic is installed for everyone: update that copy (asks for admin).
    StrCpy $isForceMachineInstall "1"
  ${elseif} $R9 != ""
    StrCpy $isForceCurrentInstall "1"
  ${endif}
!endif
!macroend

; Uninstall the copy in folder $0 (scope flag in $1) silently, in place, then
; remove what is left of the folder. Never this install's own folder.
!macro atomicRemoveCopy
  ${if} $0 != ""
  ${andif} $0 != $INSTDIR
    DetailPrint "Removing the other copy of ${PRODUCT_NAME} in $0"
    ${if} ${FileExists} "$0\${UNINSTALL_FILENAME}"
      ; _?= runs the uninstaller in place and waits for it.
      ExecWait '"$0\${UNINSTALL_FILENAME}" /S $1 _?=$0' $2
      Delete "$0\${UNINSTALL_FILENAME}"
    ${endif}
    RMDir /r "$0"
  ${endif}
!macroend

!macro customInstall
  ; The other scope's copy of this same app.
  ${if} $installMode == "all"
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    StrCpy $1 "/currentuser"
    !insertmacro atomicRemoveCopy
    ${if} $0 != ""
    ${andif} $0 != $INSTDIR
      DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"
      DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
    ${endif}
  ${elseif} ${UAC_IsAdmin}
    ; A per-user install run with admin rights (an explicit /currentuser):
    ; a per-machine copy can be removed too.
    ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    StrCpy $1 "/allusers"
    !insertmacro atomicRemoveCopy
    ${if} $0 != ""
    ${andif} $0 != $INSTDIR
      DeleteRegKey HKLM "${INSTALL_REGISTRY_KEY}"
      DeleteRegKey HKLM "${UNINSTALL_REGISTRY_KEY}"
    ${endif}
  ${endif}

  ; A per-machine copy recorded in the 32-bit registry view (Program Files
  ; (x86)), which the 64-bit installer does not see otherwise.
  ${if} ${UAC_IsAdmin}
  ${andif} ${RunningX64}
    SetRegView 32
    ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $0 != ""
    ${andif} $0 != $INSTDIR
      StrCpy $1 "/allusers"
      !insertmacro atomicRemoveCopy
      DeleteRegKey HKLM "${INSTALL_REGISTRY_KEY}"
      DeleteRegKey HKLM "${UNINSTALL_REGISTRY_KEY}"
    ${endif}
    SetRegView 64
  ${endif}

  ; A leftover Program Files (x86)\Atomic with no registry record at all.
  ${if} ${UAC_IsAdmin}
  ${andif} ${FileExists} "$PROGRAMFILES32\${APP_FILENAME}\${APP_EXECUTABLE_FILENAME}"
    StrCpy $0 "$PROGRAMFILES32\${APP_FILENAME}"
    StrCpy $1 "/allusers"
    !insertmacro atomicRemoveCopy
  ${endif}
!macroend
