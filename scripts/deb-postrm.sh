#!/bin/bash

case "${1:-}" in
    remove|purge|disappear) ;;
    *) exit 0 ;;
esac

app='/opt/${sanitizedProductName}/${executable}'
launcher='/usr/bin/${executable}'
if command -v update-alternatives >/dev/null; then
    update-alternatives --remove '${executable}' "$app"
elif [ -L "$launcher" ] && [ "$(readlink "$launcher")" = "$app" ]; then
    rm -f "$launcher"
fi

if [ ! -e "$app" ] && [ -d /sys/kernel/security/apparmor ] && command -v apparmor_parser >/dev/null; then
    printf '%s\n' 'profile loginote /opt/LogiNote/loginote {}' | apparmor_parser -R -K || true
fi
