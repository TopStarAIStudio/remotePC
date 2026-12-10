; Velora Remote - custom NSIS steps
; Allow the app through Windows Firewall so LAN devices can reach the embedded
; rendezvous server (TCP 21118), LAN discovery (UDP 21119) and peer-to-peer WebRTC.

!macro customInstall
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Velora Remote"'
  nsExec::Exec 'netsh advfirewall firewall add rule name="Velora Remote" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" enable=yes profile=private,domain'
!macroend

!macro customUnInstall
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Velora Remote"'
!macroend
