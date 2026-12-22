// The output of a zones run that never stopped: read "<path> <record>" lines, the
// inputs in the order the partition holds them, fold them by the rules of
// proc/zones/rule.cpp, and print "<dir>/zones <record>" and "<dir>/alerts <record>"
// lines.  test/zones/check.sh compares them with what the userproc wrote.
#include "../../proc/zones/rule.h"

#include <iostream>
#include <map>
#include <string>

int main() {
    std::map<std::string, zones_rule::Member> members;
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
        zones_rule::Member &m = members[dir];
        std::vector<zones_rule::Emit> out;
        if (kind == "hr") {
            zones_rule::OnHr(m, rec, 0, out);
        } else if (kind == "sensor") {
            zones_rule::OnSensor(m, rec, 0, out);
        } else if (kind == "limits") {
            zones_rule::OnLimits(m, rec);
        } else if (kind == "profile") {
            zones_rule::OnProfile(m, rec);
        }
        for (const zones_rule::Emit &e : out) {
            std::cout << dir << (e.out == zones_rule::Emit::Zones ? "/zones " : "/alerts ") << e.json << "\n";
        }
    }
    return 0;
}
