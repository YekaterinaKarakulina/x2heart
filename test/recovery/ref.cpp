// The output of a recovery run that never stopped: read "<path> <record>" lines, the
// inputs in the order the partition holds them, fold them by the rules of
// proc/recovery/rule.cpp, and print "<dir>/recovery <record>" lines.
// test/recovery/check.sh compares them with what the userproc wrote.
#include "../../proc/recovery/rule.h"

#include <iostream>
#include <map>
#include <string>

int main() {
    std::map<std::string, recovery_rule::Member> members;
    std::string line;
    while (std::getline(std::cin, line)) {
        size_t sp = line.find(' ');
        std::string path = line.substr(0, sp);
        std::string rec = sp == std::string::npos ? std::string() : line.substr(sp + 1);
        size_t slash = path.rfind('/');
        std::string dir = path.substr(0, slash);
        std::string kind = path.substr(slash + 1);
        if (path.compare(0, 6, "/club/") == 0) {
            continue;
        }
        recovery_rule::Member &m = members[dir];
        std::vector<std::string> out;
        if (kind == "hr") {
            recovery_rule::OnHr(m, rec, 0, out);
        } else if (kind == "limits") {
            recovery_rule::OnLimits(m, rec);
        } else if (kind == "profile") {
            recovery_rule::OnProfile(m, rec);
        }
        for (const std::string &e : out) {
            std::cout << dir << "/recovery " << e << "\n";
        }
    }
    return 0;
}
