// The rules of the recovery userproc, apart from X2: what one member's hr, limits and
// profile records make of the member's state, and which recovery records they emit
// (docs/design.md, sections 5 and 7).  recovery.cpp feeds them the records lib_x2cli
// reads; test/recovery/rule_test.cpp feeds them by hand.
#pragma once

#include <string>
#include <vector>

namespace recovery_rule {

// The algorithm version every record carries.
extern const char *const SRC;

// What recovery knows of one member.  A number field that holds -1 holds nothing.
struct Member {
    // from limits and profile: the max heart rate, the age and the zone bounds
    double hr_max = -1;
    double age = -1;
    std::vector<double> zone_pct; // empty: the default bounds
    // within the session sess: the stretch of heart rate in zone 4 or 5
    std::string sess;
    bool load = false;   // a stretch began and waits for its recovery record
    bool above = false;  // the last live hr record was in zone 4 or 5
    double beg = -1;     // the t of the stretch's first record
    double end = -1;     // the t of the stretch's last record: the load end
    double peak = -1;    // the stretch's highest heart rate
};

// The zone (0-5) of heart rate BPM, as zones computes it, or -1 with no max heart rate.
int Zone(const Member &m, double bpm);

// Fold an hr record; 60 s after a stretch in zone 4 or 5 ends emit a recovery record
// into OUT.  Records with t below SINCE change the state and emit nothing.
void OnHr(Member &m, const std::string &text, double since, std::vector<std::string> &out);
void OnLimits(Member &m, const std::string &text);
void OnProfile(Member &m, const std::string &text);

// The member as one JSON record of a snapshot, under the key DIR, and back.
std::string SnapOf(const std::string &dir, const Member &m);
bool FromSnap(const std::string &text, std::string &dir, Member &m);

} // namespace recovery_rule
