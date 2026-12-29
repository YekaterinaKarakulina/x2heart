// Print "<user> <shard>" for each user name on stdin, the shard among argv[1] by
// proc/lib/shard.h; test/zones/check.sh compares the lines with proc/lib/shard.sh.
#include "../../proc/lib/shard.h"

#include <cstdlib>
#include <iostream>

int main(int argc, char **argv) {
    uint32_t n = argc > 1 ? uint32_t(std::atoi(argv[1])) : 1;
    std::string user;
    while (std::cin >> user) {
        std::cout << user << " " << hshard::ShardOf(user, n) << "\n";
    }
    return 0;
}
