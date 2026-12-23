#!/usr/bin/env bash
# Give each native popup test a real X11 window manager and a disposable display.
set -euo pipefail

if (( $# < 2 )); then
  printf 'Usage: %s PACKAGE OUTPUT --edition {release|esr} [--attempt NUMBER]\n' "$0" >&2
  exit 2
fi

if [[ ${WG_NATIVE_X11_CHILD:-} != 1 ]]; then
  mkdir -p -- "$2"
  export MOZ_ENABLE_WAYLAND=0 WG_NATIVE_X11_CHILD=1
  exec xvfb-run -a -s '-screen 0 1440x1000x24' dbus-run-session -- bash "$0" "$@"
fi

kwin_x11 --replace > "$2/window-manager.log" 2>&1 &
manager=$!
trap 'kill "$manager" 2>/dev/null || true' EXIT
for (( attempt=0; attempt<40; attempt++ )); do
  state=$(xprop -root _NET_SUPPORTING_WM_CHECK)
  if [[ $state == *'window id'* ]]; then
    printf '%s\n' "$state"
    python3 -Bu "$(dirname -- "$0")/compact-popup-firefox.py" "$@"
    exit
  fi
  kill -0 "$manager"
  sleep .1
done
printf 'KWin did not acquire the isolated X11 display.\n' >&2
exit 1
