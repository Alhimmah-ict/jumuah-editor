#!/bin/sh
# Ubuntu 24.04 restricts unprivileged user namespaces; Chromium's sandbox needs them.
# Install a minimal AppArmor profile that allows userns for this app only.
set -e
PROFILE_SRC=""
for d in /opt/Jumuah*/resources; do
  [ -f "$d/jumuah-editor.apparmor" ] && PROFILE_SRC="$d/jumuah-editor.apparmor" && break
done
if [ -n "$PROFILE_SRC" ] && [ -d /etc/apparmor.d ]; then
  cp "$PROFILE_SRC" /etc/apparmor.d/jumuah-editor
  command -v apparmor_parser >/dev/null && apparmor_parser -r /etc/apparmor.d/jumuah-editor || true
fi
exit 0
