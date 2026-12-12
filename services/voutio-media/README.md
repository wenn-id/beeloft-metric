# Media service rollout

Install server.mjs and start-media.sh together under /opt/voutio-media. The
systemd unit requires unified cgroup v2 with memory delegation. Install the
updated unit, run systemctl daemon-reload and restart voutio-media. Verify
the health endpoint and upload a short test video. The codec subgroup has a
1 GiB memory cap within the 1536 MiB service budget. A direct node launch
does not set up this subgroup.

Video processing accepts MP4, MOV and WebM, up to 32 streams, 8192 pixels
per side, 8192 x 4320 total pixels and six hours of reported duration.
Three interrupted attempts stop automatic recovery. Inspect the source and
upload a replacement if the job reaches this limit.
