// The member shards of the x2heart userprocs: a userproc runs as n processes, and the
// process -shard:i/n reads the members whose user name hashes to i mod n.  The hash is
// FNV-1a of 32 bits over the name's bytes; proc/lib/shard.sh computes the same in bash
// for the <name>-run scripts, and test/zones/check.sh checks that the two agree.
// build-proc.sh copies proc/lib/ next to each userproc's sources.
#pragma once

#include <cstdint>
#include <string>

namespace hshard {

inline uint32_t Fnv1a(const std::string &s) {
    uint32_t h = 2166136261u;
    for (unsigned char c : s) {
        h = (h ^ c) * 16777619u;
    }
    return h;
}

// The shard of USER among N.
inline uint32_t ShardOf(const std::string &user, uint32_t n) {
    return n == 0 ? 0 : Fnv1a(user) % n;
}

// Parse SPEC, "i/n" with i < n, into I and N.
inline bool Parse(const std::string &spec, uint32_t &i, uint32_t &n) {
    size_t slash = spec.find('/');
    if (slash == std::string::npos || slash == 0 || slash + 1 >= spec.size()) {
        return false;
    }
    try {
        size_t a = 0, b = 0;
        unsigned long vi = std::stoul(spec.substr(0, slash), &a);
        unsigned long vn = std::stoul(spec.substr(slash + 1), &b);
        if (a != slash || b != spec.size() - slash - 1 || vn == 0 || vn > 1000 || vi >= vn) {
            return false;
        }
        i = uint32_t(vi);
        n = uint32_t(vn);
    } catch (...) {
        return false;
    }
    return true;
}

} // namespace hshard
