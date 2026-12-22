// The output of a trimp run that never stopped: read "<path> <record>" lines, the inputs in
// the order the partition holds them, fold the members' summary records by the rules of
// proc/trimp/rule.cpp, and print "<dir>/load <record>" lines.  test/trimp/check.sh compares
// them with what the userproc wrote.
#include "../../proc/trimp/rule.h"

#include <iostream>
#include <string>

int main() {
    trimp_rule::State st;
    std::string line;
    while (std::getline(std::cin, line)) {
        size_t sp = line.find(' ');
        std::string path = line.substr(0, sp);
        std::string rec = sp == std::string::npos ? std::string() : line.substr(sp + 1);
        size_t slash = path.rfind('/');
        if (path.compare(slash, std::string::npos, "/summary") != 0) {
            continue;
        }
        trimp_rule::Out out;
        trimp_rule::OnSummary(st, path.substr(0, slash), rec, 0, out);
        for (const auto &e : out) {
            std::cout << e.first << "/load " << e.second << "\n";
        }
    }
    return 0;
}
