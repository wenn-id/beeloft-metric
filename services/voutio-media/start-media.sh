#!/bin/sh
set -eu
group="/sys/fs/cgroup$(sed -n 's/^0:://p' /proc/self/cgroup)"
test "$group" != /sys/fs/cgroup
test "$group" != /sys/fs/cgroup/
export MEDIA_CODEC_CGROUP="$group/codecs"
mkdir -p "$group/daemon" "$MEDIA_CODEC_CGROUP"
echo $$ > "$group/daemon/cgroup.procs"
echo +memory > "$group/cgroup.subtree_control"
echo 1073741824 > "$MEDIA_CODEC_CGROUP/memory.max"
exec /usr/bin/node /opt/voutio-media/server.mjs
