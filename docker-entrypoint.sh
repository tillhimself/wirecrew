#!/bin/sh
# Make sure the data folder (often a host-mounted volume owned by root) is writable,
# then run the app as the unprivileged "node" user.
set -e
mkdir -p "${DATA_DIR:-/data}"
if [ "$(id -u)" = "0" ] && command -v setpriv >/dev/null 2>&1; then
  chown -R node:node "${DATA_DIR:-/data}"
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
