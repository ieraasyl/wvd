#!/usr/bin/env bash
# Capture the homepage demo frames from a real wvd.
#
# Builds the sample library from library.txt, seeds watch history by driving wvd in tmux with
# a real headless mpv as its player, then relaunches wvd and captures each screen listed in
# frames.json with its colors. A frame is written only if it shows every required string.
#
# Environment:
#   WVD        wvd binary to run (default: wvd on PATH)
#   DEMO_HOME  home directory for the demo (default: /home/demo). It is wiped and rebuilt,
#              so it must be missing, empty, or a home this script made before.
#   OUT        directory for the captured .ans frames (default: frames/ next to this script)
#
# Needs tmux, mpv, ffmpeg and node.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd -P)
wvd=${WVD:-wvd}
demo_home=${DEMO_HOME:-/home/demo}
out=${OUT:-$here/frames}
marker=.wvd-demo

die() {
    printf 'capture: %s\n' "$*" >&2
    exit 1
}

for tool in tmux mpv ffmpeg node; do
    command -v "$tool" >/dev/null || die "$tool is required"
done
wvd=$(command -v "$wvd") || die "wvd not found; set WVD to the binary"

read -r columns rows < <(node -e '
    const f = require(process.argv[1]);
    console.log(f.columns, f.rows);
' "$here/frames.json")

# A fresh home, so no earlier history or config leaks into the frames. Only the contents are
# removed, so the home may be a directory CI created in a root-owned parent such as /home.
if [[ -e $demo_home ]]; then
    if [[ -n $(ls -A "$demo_home") && ! -e $demo_home/$marker ]]; then
        die "$demo_home is not empty and was not made by this script; refusing to wipe it"
    fi
    find "$demo_home" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
fi
mkdir -p "$demo_home"
touch "$demo_home/$marker"
demo_home=$(cd "$demo_home" && pwd -P)
movies=$demo_home/Movies

# The File pane shows the selected video's full path and cuts off what doesn't fit inside its
# borders, which could hide a required string.
longest=$(awk '{ if (length($0) > n) n = length($0) } END { print n }' "$here/library.txt")
if ((${#movies} + 1 + longest > columns - 2)); then
    die "paths under $movies are up to $((${#movies} + 1 + longest)) characters, but the" \
        "File pane fits $((columns - 2)); use a shorter DEMO_HOME"
fi

while IFS= read -r path; do
    [[ -n $path ]] || continue
    mkdir -p "$movies/$(dirname "$path")"
    : >"$movies/$path"
done <"$here/library.txt"

# Tiny silent 1 fps videos for the two files that are stopped part way.
video() {
    ffmpeg -loglevel error -y -f lavfi -i "color=c=black:s=16x16:r=1:d=$2" \
        -c:v libx264 -g 1 -pix_fmt yuv420p "$movies/$1"
}
video "Lantern Harbor/Season 1/Lantern.Harbor.S01E04.1080p.WEB-DL.mkv" 1420
video "Films/The Quiet Orbit (2019).mkv" 6420

config=$demo_home/.config/wvd/config.toml
data=$demo_home/.local/share/wvd
mode_file=$demo_home/.cache/wvd-demo-mode
mkdir -p "$(dirname "$config")" "$data" "$(dirname "$mode_file")"
for value in "$movies" "$here/player.sh"; do
    [[ $value != *[\"\\]* ]] || die "unsupported character in $value"
done
cat >"$config" <<EOF
media_dirs = ["$movies"]
player = "$here/player.sh"
EOF
: >"$mode_file"

wvd_args=(--config "$config" --data-dir "$data")
socket=wvd-demo-$$
tmux_conf=$demo_home/.cache/tmux.conf
cat >"$tmux_conf" <<'EOF'
set -g status off
set -g default-terminal xterm-256color
EOF

t() {
    tmux -u -L "$socket" "$@"
}

cleanup() {
    t kill-server 2>/dev/null || true
}
trap cleanup EXIT

screen() {
    t capture-pane -p -t demo
}

# Fail with the current screen if it doesn't show every given string within the timeout.
wait_for() {
    local timeout=$1 deadline missing
    shift
    deadline=$((SECONDS + timeout))
    while :; do
        missing=
        local current
        current=$(screen 2>/dev/null) || current=
        for s in "$@"; do
            if [[ $current != *"$s"* ]]; then
                missing=$s
                break
            fi
        done
        [[ -z $missing ]] && return 0
        if ((SECONDS >= deadline)); then
            printf '%s\n' "$current" >&2
            die "screen never showed: $missing"
        fi
        sleep 0.1
    done
}

# Send keys. <Name> is a tmux key name such as <Enter>; anything else is typed literally.
keys() {
    for k in "$@"; do
        if [[ $k == \<*\> ]]; then
            k=${k#<}
            t send-keys -t demo "${k%>}"
        else
            t send-keys -t demo -l "$k"
        fi
        sleep 0.1
    done
}

player_running() {
    pgrep -f -- "--script=$here/demo.lua" >/dev/null
}

# Wait for the player wvd just started to run and exit.
wait_for_playback() {
    local deadline=$((SECONDS + 10))
    until player_running; do
        ((SECONDS < deadline)) || die "the player never started"
        sleep 0.05
    done
    deadline=$((SECONDS + 30))
    while player_running; do
        ((SECONDS < deadline)) || die "the player never exited"
        sleep 0.1
    done
}

start_wvd() {
    t -f "$tmux_conf" new-session -d -s demo -x "$columns" -y "$rows" \
        "$(printf '%q ' "$wvd" "${wvd_args[@]}")"
    local size
    size=$(t display-message -p -t demo '#{pane_width}x#{pane_height}')
    [[ $size == "${columns}x$rows" ]] || die "tmux pane is $size, expected ${columns}x$rows"
    wait_for 10 "Your library"
}

quit_wvd() {
    keys q
    local deadline=$((SECONDS + 10))
    while t has-session -t demo 2>/dev/null; do
        ((SECONDS < deadline)) || die "wvd did not quit"
        sleep 0.1
    done
}

list() {
    "$wvd" "${wvd_args[@]}" list
}

# The status `wvd list` shows for one video, by its group and label.
status_of() {
    list | awk -v group="$1" -v label="$2" '
        $0 !~ /^ / { in_group = ($0 == group) }
        in_group && index($0, "  " label "  [") == 1 {
            sub(/^.*\[/, ""); sub(/\]$/, ""); print
        }'
}

# Play the selected video with the player stopping at a given second, and check the saved
# resume status. wvd must receive the final position over IPC before mpv quits, which is a
# race, so a wrong status is retried up to three tries in all.
play_and_stop() {
    local seconds=$1 group=$2 label=$3 expected=$4 try status
    echo "stop $seconds" >"$mode_file"
    for try in 1 2 3; do
        keys "<Enter>"
        wait_for_playback
        status=$(status_of "$group" "$label")
        [[ $status == "$expected" ]] && return 0
        printf 'capture: try %d saved "%s", expected "%s"\n' "$try" "$status" "$expected" >&2
        sleep 1
    done
    die "could not save \"$expected\" for $group / $label"
}

# Run every tmux command with a clean environment, so nothing from the caller's shell (such
# as NO_COLOR or XDG directories) changes what wvd shows.
export -n $(compgen -e | grep -vxE 'PATH|TMPDIR') 2>/dev/null || true
export HOME=$demo_home TERM=xterm-256color WVD_DEMO_MODE=$mode_file

echo "capture: seeding history in $demo_home"
start_wvd

# 1. The Quiet Orbit, stopped at 1:02:10.
keys / "quiet orbit" "<Enter>" l
wait_for 5 "Search: quiet orbit" "Films/The Quiet Orbit (2019).mkv"
play_and_stop 3730 "The Quiet Orbit (2019)" "The Quiet Orbit (2019)" "Resume 1:02:10 of 1:47:00"
wait_for 5 "Resume 1:02:10 of 1:47:00"
sleep 1

# 2. Hoshizora Relay, watched through episode 05.
keys c / hosh "<Enter>" l g j j j j
wait_for 5 "Search: hosh" "Hoshizora Relay - 05 [1080p].mkv"
keys W
wait_for 5 "5/14 watched"
sleep 1

# 3. Lantern Harbor season 1, watched through episode 03.
keys c / lantern "<Enter>" l g j j
wait_for 5 "Search: lantern" "Lantern.Harbor.S01E03.1080p.WEB-DL.mkv"
keys W
wait_for 5 "Season 1 · 3/6 watched"
sleep 1

# 4. Lantern Harbor S01E04, stopped at 12:04.
keys j
wait_for 5 "Lantern.Harbor.S01E04.1080p.WEB-DL.mkv"
play_and_stop 724 "Lantern Harbor · Season 1" "Episode 04" "Resume 12:04 of 23:40"
quit_wvd

expected="Hoshizora Relay
  Episode 01  [Watched]
  Episode 02  [Watched]
  Episode 03  [Watched]
  Episode 04  [Watched]
  Episode 05  [Watched]
Lantern Harbor · Season 1
  Episode 01  [Watched]
  Episode 02  [Watched]
  Episode 03  [Watched]
  Episode 04  [Resume 12:04 of 23:40]
Lantern Harbor · Season 2
Paper Moonlight (2021)
The Quiet Orbit (2019)
  The Quiet Orbit (2019)  [Resume 1:02:10 of 1:47:00]
25 media files"
seeded=$(list | grep -vF '[Unwatched]')
if [[ $seeded != "$expected" ]]; then
    printf '%s\n' "$seeded" >&2
    die "wvd list does not show the seeded history"
fi
echo "capture: wvd list shows the seeded history"

echo "capture: capturing frames"
mkdir -p "$out"
start_wvd
# One line per frame: name, mode, keys and required strings, separated by \x1e, with the
# lists joined by \x1f. Neither is whitespace, so empty fields stay in place.
while IFS=$'\x1e' read -r name mode keys_line require_line <&3; do
    frame_keys=() required=()
    [[ -z $keys_line ]] || IFS=$'\x1f' read -ra frame_keys <<<"$keys_line"
    IFS=$'\x1f' read -ra required <<<"$require_line"
    if [[ -n $mode ]]; then
        echo "$mode" >"$mode_file"
    fi
    if ((${#frame_keys[@]})); then
        keys "${frame_keys[@]}"
    fi
    if [[ -n $mode ]]; then
        wait_for_playback
    fi
    wait_for 10 "${required[@]}"
    # Let the screen settle, then check the capture itself, so the file on disk is what
    # was verified.
    sleep 0.5
    t capture-pane -p -e -t demo >"$out/$name.ans"
    plain=$(sed $'s/\x1b\\[[0-9;:]*m//g' "$out/$name.ans")
    for s in "${required[@]}"; do
        [[ $plain == *"$s"* ]] || die "$name.ans is missing: $s"
    done
    echo "capture: $name"
done 3< <(node -e '
    const f = require(process.argv[1]);
    for (const fr of f.frames)
        console.log([fr.name, fr.mode || "", fr.keys.join("\x1f"), fr.require.join("\x1f")].join("\x1e"));
' "$here/frames.json")
echo "capture: wrote $(ls "$out"/*.ans | wc -l | tr -d ' ') frames to $out"
