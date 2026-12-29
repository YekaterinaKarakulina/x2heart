#!/bin/bash
# Build the userproc proc/<name>/ in the x2sdk image that pwa/X2SDK_VERSION pins, on the demo
# server, so the binary runs in the container x2 that serves the demo X2:
#   scripts/build-proc.sh <name>
# proc/<name>/ holds <name>.ssim, the acr rows of the target; <name>.h, its header; the
# sources, which go to cpp/<name>/ with the shared sources of proc/lib/; and <name>-run, a
# start script, when there is one, which goes out with proc/lib/shard.sh.  A throwaway
# container (podman run --rm) of the image merges the rows into the image's tree, runs amc
# and abt -target:<name>, and leaves the binary, the start script and shard.sh in
# /var/lib/x2heart/proc/<name>/ on the server, which the deploy copies from.  It never
# touches the container x2 or its volume x2temp.  X2HOST names the server.
set -euo pipefail
name="${1:?usage: scripts/build-proc.sh <name>}"
host="${X2HOST:-root@2.29.187.39}"
top="$(cd "$(dirname "$0")/.." && pwd)"
src="$top/proc/$name"
[ -f "$src/$name.ssim" ] || { echo "build-proc: no $src/$name.ssim" >&2; exit 1; }
image=$(awk '$1 == "pinned" {print $2}' "$top/pwa/X2SDK_VERSION")
stage="/var/lib/x2heart/src/$name"
out="/var/lib/x2heart/proc/$name"
tar -C "$top/proc" -cf - "$name" lib | ssh "$host" "rm -rf $stage && mkdir -p $stage $out && tar -C $stage -xf -"
ssh "$host" bash -s -- "$name" "$image" "$stage" "$out" <<'REMOTE'
set -euo pipefail
name="$1" image="$2" stage="$3" out="$4"
podman run --rm --memory=2g -v "$stage:/stage:ro" -v "$out:/out" "$image" bash -c '
set -euo pipefail
name="$1"
cd /x2sdk
export PATH=/x2sdk/bin:$PATH
mkdir -p "cpp/$name"
cp /stage/lib/*.cpp /stage/lib/*.h "cpp/$name/"
src="/stage/$name"
for f in "$src"/*.cpp "$src"/*.h; do
    case "$(basename "$f")" in
        "$name.h") cp "$f" "include/$name.h" ;;
        *) cp "$f" "cpp/$name/" ;;
    esac
done
acr -merge -write < "$src/$name.ssim" >/tmp/acr.log || { cat /tmp/acr.log; exit 1; }
amc >/tmp/amc.log || { tail -20 /tmp/amc.log; exit 1; }
abt -target:"$name" -maxjobs:2 2>&1 | tail -15
test -x "build/release/$name"
install -m 755 "build/release/$name" "/out/$name"
if [ -f "$src/$name-run" ]; then
    install -m 755 "$src/$name-run" "/out/$name-run"
    # the run scripts take the shard of each member from shard.sh, beside them
    install -m 644 /stage/lib/shard.sh /out/shard.sh
fi
' build-proc "$name"
ls -l "$out"
REMOTE
