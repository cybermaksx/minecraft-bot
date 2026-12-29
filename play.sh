#!/usr/bin/env bash
# Starts the bot and writes everything to bot.log.
# With VIAPROXY=1 in .env the bot connects through ViaProxy, which translates
# the protocol for servers newer than mineflayer supports.
cd "$(dirname "$0")" || exit 1
cfg() { sed -n "s/^$1=//p" .env | tail -1; }

if [ "$(cfg VIAPROXY)" = 1 ]; then
  VERSION_TAG=3.5.1
  SHA=d2e5a69bea90e3b5d9e1c8be182070f9af22b008d1ba2ddae998bd3961be660c
  mkdir -p viaproxy
  if [ ! -f viaproxy/ViaProxy.jar ]; then
    echo "downloading ViaProxy $VERSION_TAG"
    curl -fsSLo viaproxy/ViaProxy.tmp "https://github.com/ViaVersion/ViaProxy/releases/download/v$VERSION_TAG/ViaProxy-$VERSION_TAG.jar" &&
      echo "$SHA  viaproxy/ViaProxy.tmp" | sha256sum -c - &&
      mv viaproxy/ViaProxy.tmp viaproxy/ViaProxy.jar || exit 1
  fi
  BACKEND="$(cfg HOST):$(cfg PORT)"
  (cd viaproxy && exec java -Xmx512M -jar ViaProxy.jar cli --bind-address 127.0.0.1:25568 \
    --backend-address "$BACKEND" > proxy.log 2>&1) &
  PROXY=$!
  trap 'kill $PROXY 2>/dev/null' EXIT
  for _ in $(seq 40); do (exec 3<>/dev/tcp/127.0.0.1/25568) 2>/dev/null && break; sleep 1; done
  export HOST=127.0.0.1 PORT=25568
fi

trap : INT TERM
node --env-file=.env bot.js >> bot.log 2>&1
