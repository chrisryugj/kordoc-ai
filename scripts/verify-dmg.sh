#!/bin/bash
# HFS+ stores Hangul paths in decomposed form. Seal ad-hoc builds on the
# destination filesystem. Never replace a distribution certificate.
set -euo pipefail
image=$1
temp=$(mktemp -d "${TMPDIR:-/tmp}/kordoc-dmg.XXXXXXXX")
mount="$temp/volume"
mkdir "$mount"
attached=false
detach() {
  if $attached; then
    hdiutil detach "$mount"
    attached=false
  fi
}
trap 'detach && rm -rf "$temp"' EXIT
attach() {
  hdiutil attach "$1" "$2" -nobrowse -noautoopen -mountpoint "$mount"
  attached=true
  apps=("$mount"/*.app)
  [[ ${#apps[@]} == 1 && -d "${apps[0]}" && ! -L "${apps[0]}" ]]
  app=${apps[0]}
}
attach "$image" -readonly
signature=$(codesign -dv "$app" 2>&1)
if grep -qx 'Signature=adhoc' <<< "$signature"; then
  detach
  hdiutil convert "$image" -format UDRW -o "$temp/stage.dmg"
  attach "$temp/stage.dmg" -readwrite
  codesign --force --sign - --options runtime --preserve-metadata=entitlements "$app"
  detach
  hdiutil convert "$temp/stage.dmg" -format UDZO -o "$temp/final.dmg"
  attach "$temp/final.dmg" -readonly
fi
codesign --verify --deep --strict --verbose=1 "$app"
detach
if [[ -f "$temp/final.dmg" ]]; then
  mv "$temp/final.dmg" "$image"
fi
