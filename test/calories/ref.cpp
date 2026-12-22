// The output of a calories run that never stopped: read "<path> <record>" lines, the
// inputs in the order the partition holds them, fold them by the rules of
// proc/calories/rule.cpp, and print "<dir>/calories <record>" lines.
// test/calories/check.sh compares them with what the userproc wrote.
#include "../../proc/calories/rule.h"

#include <iostream>
#include <map>
#include <string>

int main() {
    std::map<std::string, calories_rule::Member> members;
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
        calories_rule::Member &m = members[dir];
        std::vector<std::string> out;
        if (kind == "hr") {
            calories_rule::OnHr(m, rec, 0, out);
        } else if (kind == "profile") {
            calories_rule::OnProfile(m, rec);
        }
        for (const std::string &e : out) {
            std::cout << dir << "/calories " << e << "\n";
        }
    }
    return 0;
}
