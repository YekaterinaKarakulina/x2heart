# The member shards of the x2heart userprocs, for the <name>-run scripts, which source this
# file: proc/lib/shard.h holds the same hash in C++.
# shard_of <user> <n>: the shard, 0 to n-1, of the member <user>: FNV-1a of 32 bits over the
# name's bytes, mod n.
shard_of() {
    local LC_ALL=C s="$1" n="$2" h=2166136261 i c
    for ((i = 0; i < ${#s}; i++)); do
        printf -v c '%d' "'${s:i:1}"
        h=$(( ((h ^ c) * 16777619) & 0xffffffff ))
    done
    echo $(( h % n ))
}
# shard_parse <i/n>: print "i n", or fail when the spec is no shard of n.
shard_parse() {
    local i="${1%%/*}" n="${1#*/}"
    [[ "$1" == */* && "$i" =~ ^[0-9]+$ && "$n" =~ ^[0-9]+$ ]] && [ "$n" -ge 1 ] && [ "$n" -le 1000 ] && [ "$i" -lt "$n" ] ||
        { echo "shard: -shard takes i/n with i < n, not '$1'" >&2; return 1; }
    echo "$i $n"
}
