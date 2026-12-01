#!/bin/sh
# wvd's player during the demo: a headless mpv that demo.lua stops or finishes on cue.
exec mpv --no-config --vo=null --ao=null --script="${0%/*}/demo.lua" "$@"
