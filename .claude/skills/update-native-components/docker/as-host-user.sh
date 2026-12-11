#!/bin/sh
# Entrypoint: runs the command as HOST_UID:HOST_GID when they are set, after
# giving that uid a passwd entry. Some upstream tests call os.userInfo(),
# which fails for a uid the container doesn't know (macOS's 501, say), and
# running as the host user keeps the files the tests write in the bind-mounted
# clone owned by that user. Without HOST_UID (or with 0) it runs as root.
set -e
if [ -n "${HOST_UID:-}" ] && [ "$HOST_UID" != 0 ]; then
  gid=${HOST_GID:-$HOST_UID}
  getent group "$gid" >/dev/null || groupadd -g "$gid" hostgroup
  getent passwd "$HOST_UID" >/dev/null || useradd -N -u "$HOST_UID" -g "$gid" -M -d /tmp -s /bin/sh hostuser
  exec setpriv --reuid="$HOST_UID" --regid="$gid" --init-groups "$@"
fi
exec "$@"
