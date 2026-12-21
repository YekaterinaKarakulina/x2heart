#!/usr/bin/env bash
# Make a member user of the demo X2 for a phone that runs #/sensor, and keep its token here:
#   scripts/demo-member.sh [<user> [<token file>]]
# With no user it makes iphone01 with its token in /tmp/x2heart-iphone.token; a named user's token
# goes to /tmp/x2heart-<user>.token.
# On the demo server's X2 (the container x2, where x2cli -r logs in with root's stored token, so
# no root token passes through a command line), it makes:
# - the role club-<c>-member, with w on /club/<c>/floor, and the user in it (docs/design.md,
#   sections 8 and 9);
# - the user, whose home /home/<user> X2 makes with rwc for the user alone;
# - /home/<user>/heart with the streams hr, sensor, session, limits and profile, and r for all on
#   it, since the demo's trainer screen logs in with no token.
# The token goes into <token file>, mode 600, and never to the terminal.  With the user already
# there and no token file, the script mints a new token.  A second run changes nothing.
#
# X2HOST names the server (root@2.29.187.39); CLUB the club (sim).

set -euo pipefail
host="${X2HOST:-root@2.29.187.39}"
club="${CLUB:-sim}"
user="${1:-iphone01}"
file="${2:-/tmp/x2heart-${1:-iphone}.token}"
role="club-$club-member"
home="/home/$user/heart"
[[ "$user" =~ ^[a-z][a-z0-9]*$ ]] || { echo "demo-member: bad user name: $user" >&2; exit 1; }

# Run the x2cli commands of stdin as root in the demo X2
x2() {
    ssh "$host" 'podman exec -i x2 bash -c "cd /x2sdk && x2cli -r"'
}

have_role=$(echo role | x2 | awk -v r="$role" '$2 == r' | wc -l)
have_user=$(echo "user -ssim" | x2 | grep -c -E "^x2rest\.User .*principal:$user( |$)" || true)
if [ "$have_role" = 0 ]; then
    echo "role $role -create" | x2 >/dev/null
    echo "demo-member: created the role $role"
fi

# The first token prints once, when X2 mints it: keep it in the file, never on the terminal
token=""
if [ "$have_user" = 0 ]; then
    token=$(echo "user $user -create -enable:Y" | x2 | grep -o -E '(^|[[:space:]])x2-[^.[:space:]]+\.[^[:space:]]+' | tr -d '[:space:]' | head -1)
    what="created the user $user"
elif ! [ -s "$file" ]; then
    token=$(echo "token -create -user:$user" | x2 | grep -o -E '(^|[[:space:]])x2-[^.[:space:]]+\.[^[:space:]]+' | tr -d '[:space:]' | head -1)
    what="minted a new token of $user"
else
    echo "demo-member: the user $user has its token in $file"
fi
if [ -n "${what:-}" ]; then
    if [ -z "$token" ]; then
        echo "demo-member: X2 printed no token: $what failed" >&2
        exit 1
    fi
    (umask 077; printf '%s\n' "$token" > "$file")
    chmod 600 "$file"
    echo "demo-member: $what; its token is in $file"
fi

printf '%s\n' \
    "path $home -create -t:dir -p" \
    "path $home/hr $home/sensor $home/session $home/limits $home/profile -create -p" \
    "acl $home -addperm:all:+r" \
    "path /club/$club/floor -create -p" \
    "acl /club/$club/floor -addperm:$role:+w" \
    "user $user -addrole:$role" | x2 >/dev/null
echo "demo-member: $user writes $home and /club/$club/floor; anyone reads $home"
