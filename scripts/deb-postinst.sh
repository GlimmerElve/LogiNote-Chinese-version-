#!/bin/bash
set -eu

[ "${1:-configure}" = configure ] || exit 0

app_dir='/opt/${sanitizedProductName}'
sandbox="$app_dir/chrome-sandbox"
launcher='/usr/bin/${executable}'
alternative='/etc/alternatives/${executable}'

if [ -L "$app_dir" ] || [ -L "$sandbox" ] || [ ! -f "$sandbox" ] ||
    [ "$(stat -c '%u:%g' "$app_dir")" != '0:0' ] || [ "$(stat -c '%u:%g' "$sandbox")" != '0:0' ]; then
    echo "LogiNote: expected a root-owned packaged sandbox at $sandbox" >&2
    exit 1
fi

mode=4755
# A root namespace probe can succeed while AppArmor blocks the desktop user.
restriction=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
if { [ ! -e "$restriction" ] || [ "$(< "$restriction")" = 0 ]; } &&
    runuser -u nobody -- unshare --user --map-root-user true >/dev/null 2>&1; then
    mode=0755
fi
chmod "$mode" "$sandbox"

profile=/etc/apparmor.d/loginote
if [ -d /sys/kernel/security/apparmor ] && command -v apparmor_parser >/dev/null &&
    [ -f "$profile" ] && [ ! -L "$profile" ] && [ "$(stat -c '%u:%g' "$profile")" = '0:0' ]; then
    apparmor_parser -r -K "$profile" || true
fi

if command -v update-alternatives >/dev/null; then
    if [ -L "$launcher" ] && [ -e "$launcher" ] && [ "$(readlink "$launcher")" != "$alternative" ]; then
        rm -f "$launcher"
    fi
    update-alternatives --install "$launcher" '${executable}' "$app_dir/${executable}" 100 ||
        ln -sf "$app_dir/${executable}" "$launcher"
else
    ln -sf "$app_dir/${executable}" "$launcher"
fi

if command -v update-mime-database >/dev/null; then
    update-mime-database /usr/share/mime || true
fi
if command -v update-desktop-database >/dev/null; then
    update-desktop-database /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null; then
    gtk-update-icon-cache -q -t /usr/share/icons/hicolor || true
fi
