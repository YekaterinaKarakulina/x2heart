#!/usr/bin/env bash
# Check and build the x2heart PWA, the gym simulator and the strap emulator, then put them on the
# demo server, next to x2-tix: the page in /srv/x2heart, which Caddy serves at
# https://heart.2-29-187-39.sslip.io (deploy/heart.Caddyfile), with the emulator package at
# /emu/x2heart-emu.tgz, which a Mac runs by npx; and the gym in /opt/x2heart, which the unit
# x2heart-gym runs (deploy/x2heart-gym.service).  A second run with nothing changed reloads and restarts nothing.
#
# The scripts/setup.sh of x2-tix rewrites /etc/caddy/Caddyfile whole and drops the heart block,
# so run this script again after it.
#
# X2HOST names the server (root@2.29.187.39).

set -euo pipefail
host="${X2HOST:-root@2.29.187.39}"
cd "$(dirname "$0")/.."

# Copy to the server as root:root with modes 644 and 755.  --checksum leaves a file of unchanged
# content untouched, and the copy keeps no time, so systemd sees no newer unit file; a file whose
# content changed gets the server's time.  rsync -i itemizes a file whose content it sent as <f,
# and one whose owner, group or mode alone changed as .f.
put() {
    rsync -rlpog --checksum --chown=root:root --chmod=D755,F644 "$@"
}
(cd pwa && pnpm install --frozen-lockfile && pnpm typecheck && pnpm build && pnpm build:gym && pnpm build:emu)
# the emulator's tarball holds no time, so an unchanged one sends nothing
install -d pwa/dist/emu && cp pwa/dist-emu/x2heart-emu.tgz pwa/dist/emu/

ssh "$host" 'install -d -m 755 /srv/x2heart /opt/x2heart && install -d -m 700 /etc/x2heart'
put --delete pwa/dist/ "$host:/srv/x2heart/"
echo "deploy: the page is live on $host:/srv/x2heart"
echo "deploy: the Mac runs the strap emulator by npx -y --package=https://heart.2-29-187-39.sslip.io/emu/x2heart-emu.tgz x2heart-emu"

# The gym creates /home/<member> and /club/sim, so it logs in as root; copy root's token out of
# the X2 container once, never printing it
ssh "$host" 'bash -s' <<'EOF'
set -euo pipefail
f=/etc/x2heart/token
if [ ! -s "$f" ]; then
    (umask 077; podman exec x2 cat /x2sdk/temp/x2sup-0/data/atfdb/token.ssim \
        | awk '$1 == "x2db.token" && / user:root / { for (i = 2; i <= NF; i++) if ($i ~ /^token:/) print substr($i, 7) }' > "$f")
    if ! [ -s "$f" ]; then
        rm -f "$f"
        echo "deploy: the X2 container holds no token of root" >&2
        exit 1
    fi
    echo "deploy: copied root's token to $f"
fi
EOF

# Keep the heart block between its markers at the end of the Caddyfile; reload Caddy, never
# restart it, since x2-tix serves through it
put deploy/heart.Caddyfile "$host:/opt/x2heart/heart.Caddyfile"
ssh "$host" 'bash -s' <<'EOF'
set -euo pipefail
f=/etc/caddy/Caddyfile
block=/opt/x2heart/heart.Caddyfile
if [ "$(sed -n '/^# x2heart begin$/,/^# x2heart end$/p' "$f")" = "$(cat "$block")" ]; then
    echo "deploy: the Caddy block is unchanged"
    exit 0
fi
cp "$f" "$f.x2heart-bak"
sed -i '/^# x2heart begin$/,/^# x2heart end$/d' "$f"
{ echo; cat "$block"; } >> "$f"
if ! out=$(caddy validate --config "$f" --adapter caddyfile 2>&1); then
    cp "$f.x2heart-bak" "$f"
    echo "$out" | tail -5 >&2
    echo "deploy: caddy validate refused the Caddyfile; restored it" >&2
    exit 1
fi
systemctl reload caddy
echo "deploy: added the Caddy block and reloaded Caddy"
EOF

# Reload systemd when the unit's content changed, or when systemd holds an older unit file
# than the disk for another reason; restart the gym only when its unit or bundle changed
unit=$(put -i deploy/x2heart-gym.service "$host:/etc/systemd/system/x2heart-gym.service")
gym=$(put -i pwa/dist-gym/gym.mjs "$host:/opt/x2heart/gym.mjs")
if grep -q "^<f" <<<"$unit" || [ "$(ssh "$host" systemctl show -p NeedDaemonReload --value x2heart-gym)" = yes ]; then
    ssh "$host" systemctl daemon-reload
    echo "deploy: reloaded systemd"
fi
ssh "$host" 'systemctl is-enabled -q x2heart-gym || systemctl enable -q x2heart-gym'
if grep -q "^<f" <<<"$unit"$'\n'"$gym"; then
    since=$(ssh "$host" date +%s)
    ssh "$host" systemctl restart x2heart-gym
    echo "deploy: the gym changed and restarted"
    # the club creates every member's streams before its first visit; the userprocs below list
    # the members, so wait for them
    if grep -q -- "--hours" deploy/x2heart-gym.service; then
        ssh "$host" bash -s -- "$since" <<'EOF2'
set -euo pipefail
for i in $(seq 60); do
    if journalctl -u x2heart-gym --since "@$1" -o cat | grep -q "sim\.club  ready"; then
        journalctl -u x2heart-gym --since "@$1" -o cat | grep "sim\.club  ready"
        exit 0
    fi
    sleep 5
done
echo "deploy: the gym did not get its members ready within 5 minutes" >&2
exit 1
EOF2
    fi
else
    ssh "$host" systemctl start x2heart-gym
    echo "deploy: the gym is unchanged"
fi
ssh "$host" 'sleep 5; systemctl is-active x2heart-gym; journalctl -u x2heart-gym -o cat -n 50 | grep -E "sim\.(setup|status|error)" | tail -1'

# The userprocs zones, calories, recovery, summary and trimp (docs/design.md, section 7).  Build each
# only when its sources or the pinned image changed, since a build gives new bytes each time; copy the
# binary and <name>-run into the volume x2temp, which the container x2 mounts at /x2sdk/temp;
# create the userproc once, with -since at that moment, so it folds the members' history into
# its state and writes nothing for it; restart it only when a file or the command changed, or when
# /home holds members it did not list at its last start, since each such member costs a restart of
# its budget at the member's first floor mark (the gym's club creates its whole pool at once).
# The hash reads the modes as 644 and 755, so the umask of a checkout leaves it alone.
tarc() { tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=a=rX,u+w -cf - "$@"; }
for name in zones calories recovery summary trimp; do
    # a userproc that lists proc/lib/json.cpp hashes proc/lib too
    if grep -q json.cpp "proc/$name/$name.ssim"; then
        src_sha=$( (tarc -C proc "$name" lib; cat pwa/X2SDK_VERSION) | sha256sum | cut -c1-16)
    else
        src_sha=$( (tarc -C "proc/$name" .; cat pwa/X2SDK_VERSION) | sha256sum | cut -c1-16)
    fi
    if [ "$(ssh "$host" cat "/var/lib/x2heart/proc/$name/src.sha" 2>/dev/null || true)" != "$src_sha" ]; then
        X2HOST="$host" scripts/build-proc.sh "$name"
        ssh "$host" "echo $src_sha > /var/lib/x2heart/proc/$name/src.sha"
        echo "deploy: built $name"
    fi
    ssh "$host" bash -s -- "$name" <<'EOF2'
set -euo pipefail
name="$1"
src="/var/lib/x2heart/proc/$name"
vol=$(podman volume inspect x2temp --format '{{.Mountpoint}}')
dst="$vol/x2heart/$name"
dir="/x2sdk/temp/x2heart/$name" # $dst inside the container x2
maxrestart=1000
x2() { podman exec -i x2 bash -c 'cd /x2sdk && x2cli -r'; }
# the members under /home, as the userprocs' runs list them
members=$(echo "stream /home/%/heart/% -limit:0" | x2 | awk '{print $NF}' | grep -cE '^/home/[^/]+/heart/(hr|session)$' || true)
install -d -m 755 "$vol/x2heart" "$dst"
changed=0
for f in "$name" "$name-run"; do
    if ! cmp -s "$src/$f" "$dst/$f"; then
        # a rename leaves a running process its old file
        install -m 755 "$src/$f" "$dst/.$f.new" && mv -f "$dst/.$f.new" "$dst/$f"
        changed=1
    fi
done
row=$(echo "userproc $name" | x2 | awk -v n="$name" '$2 == n')
if [ -z "$row" ]; then
    date +%s%3N > "$src/since"
    cmd="$dir/$name-run -floor:/club/sim/floor -since:$(cat "$src/since")"
    echo "$cmd" > "$src/cmd"
    echo "userproc $name -create -t:native-api -maxrestart:$maxrestart -cmd:'$cmd'" | x2 >/dev/null
    echo "$members" > "$src/members"
    echo "deploy: created the userproc $name"
    exit 0
fi
cmd="$dir/$name-run -floor:/club/sim/floor -since:$(cat "$src/since")"
if [ "$cmd" != "$(cat "$src/cmd" 2>/dev/null)" ]; then
    echo "userproc $name -update -cmd:'$cmd'" | x2 >/dev/null
    echo "$cmd" > "$src/cmd"
    echo "deploy: $name runs a new command"
elif [ "$changed" = 1 ] || [ "$members" -gt "$(cat "$src/members" 2>/dev/null || echo 0)" ]; then
    echo "userproc $name -stop" | x2 >/dev/null
    echo "userproc $name -start" | x2 >/dev/null
    echo "deploy: $name changed or /home holds new members ($members stream rows), and it restarted"
elif ! podman exec x2 pgrep -x "$name" >/dev/null; then
    # a spent restart budget leaves it down; -start restores the budget
    echo "userproc $name -start" | x2 >/dev/null
    echo "deploy: $name was down and started"
else
    echo "deploy: $name is unchanged"
fi
echo "$members" > "$src/members"
EOF2
done
