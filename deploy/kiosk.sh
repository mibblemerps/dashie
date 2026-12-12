#!/bin/sh
# Launches the Dashie dashboard full-screen.
#
# Usage: kiosk.sh URL   e.g. kiosk.sh http://homeserver.local:3000/

if [ -z "$1" ]; then
  echo "Usage: $0 URL   e.g. $0 http://homeserver.local:3000/" >&2
  exit 1
fi
URL="$1"

# Wait for the server before opening the browser, so Chromium doesn't start on an error page.
# Once the page has loaded it reconnects by itself, so this only matters at boot.
i=0
until curl -fsS -o /dev/null --max-time 3 "${URL%/}/api/auth"; do
  i=$((i + 1))
  [ "$i" -ge 120 ] && break   # give up waiting after ~6 minutes and open it anyway
  sleep 3
done

# Raspberry Pi OS has no colour emoji font, which module icons need. Install it once.
# -n so it fails rather than waits for a password if this user can't sudo without one.
if ! fc-list | grep -qi 'Noto Color Emoji'; then
  sudo -n apt-get install -y fonts-noto-color-emoji ||
    echo "Couldn't install the emoji font; run: sudo apt install fonts-noto-color-emoji" >&2
fi

if command -v chromium-browser >/dev/null 2>&1; then
  BROWSER=chromium-browser
else
  BROWSER=chromium
fi

exec "$BROWSER" \
  --kiosk \
  --noerrdialogs \
  --disable-infobars \
  --disable-session-crashed-bubble \
  --incognito \
  --password-store=basic \
  --check-for-update-interval=31536000 \
  "$URL"
