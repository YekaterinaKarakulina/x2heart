// The output of a summary run that never stopped: read "<path> <record>" lines, the
// inputs in the order the partition holds them, fold them by the rules of
// proc/summary/rule.cpp, and print "<dir>/summary <record>" lines.
// test/summary/check.sh compares them with what the userproc wrote.
#include "../../proc/summary/rule.h"

#include <iostream>
#include <string>

int main() {
    summary_rule::State st;
    std::string line;
    while (std::getline(std::cin, line)) {
        size_t sp = line.find(' ');
        std::string path = line.substr(0, sp);
        std::string rec = sp == std::string::npos ? std::string() : line.substr(sp + 1);
        size_t slash = path.rfind('/');
        bool floor = path.compare(0, 6, "/club/") == 0;
        std::string dir = floor ? std::string() : path.substr(0, slash);
        std::string kind = floor ? std::string("floor") : path.substr(slash + 1);
        summary_rule::Out out;
        summary_rule::OnInput(st, dir, kind, rec, 0, true, out);
        for (const auto &e : out) {
            std::cout << e.first << "/summary " << e.second << "\n";
        }
    }
    return 0;
}
