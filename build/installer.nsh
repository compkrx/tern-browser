; Registers Tern with Windows so it shows up under Settings > Apps > Default apps.
; Per-user (HKCU) because Tern installs per user.
!macro customInstall
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Tern" "" "Tern"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Tern\DefaultIcon" "" "$INSTDIR\Tern.exe,0"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Tern\shell\open\command" "" '"$INSTDIR\Tern.exe"'
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Tern\Capabilities" "ApplicationName" "Tern"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Tern\Capabilities" "ApplicationDescription" "A lean, private browser"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Tern\Capabilities" "ApplicationIcon" "$INSTDIR\Tern.exe,0"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Tern\Capabilities\URLAssociations" "http" "TernURL"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Tern\Capabilities\URLAssociations" "https" "TernURL"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Tern\Capabilities\FileAssociations" ".html" "TernURL"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Tern\Capabilities\FileAssociations" ".htm" "TernURL"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Tern\Capabilities\StartMenu" "StartMenuInternet" "Tern"
  WriteRegStr HKCU "Software\RegisteredApplications" "Tern" "Software\Clients\StartMenuInternet\Tern\Capabilities"
  WriteRegStr HKCU "Software\Classes\TernURL" "" "Tern Web Page"
  WriteRegStr HKCU "Software\Classes\TernURL" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\TernURL\DefaultIcon" "" "$INSTDIR\Tern.exe,0"
  WriteRegStr HKCU "Software\Classes\TernURL\shell\open\command" "" '"$INSTDIR\Tern.exe" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Clients\StartMenuInternet\Tern"
  DeleteRegValue HKCU "Software\RegisteredApplications" "Tern"
  DeleteRegKey HKCU "Software\Classes\TernURL"
!macroend
