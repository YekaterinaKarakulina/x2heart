// The rules of the calories userproc, apart from X2: what one member's hr and profile
// records make of the member's state, and which calories records they emit
// (docs/design.md, sections 5 and 7).  calories.cpp feeds them the records lib_x2cli
// reads; test/calories/rule_test.cpp feeds them by hand.
#pragma once

#include <string>
#include <vector>

namespace calories_rule {

// The algorithm version every record carries.
extern const char *const SRC;

// What calories knows of one member.  A number field that holds -1 holds nothing.
struct Member {
    // from profile
    double kg = -1;
    double age = -1;
    std::string sex; // "m", "f", or empty: unknown
    // within the session sess
    std::string sess;
    double beg = -1;    // the t of the session's first hr record
    double last_t = -1; // the t of the last hr record with a heart rate, -1 after a gap
    double kcal = 0;    // the kcal since beg
    double mark = 0;    // the minutes since beg the last minute mark closed
    double kcal_mark = 0; // kcal at that mark
};

// The energy rate in kcal per minute at heart rate BPM, by Keytel et al. (2005), or -1
// when the profile lacks the weight or the age.
double KcalMin(const Member &m, double bpm);

// Fold an hr record; at each minute mark since the session's first record emit a
// calories record into OUT.  Records with t below SINCE change the state and emit nothing.
void OnHr(Member &m, const std::string &text, double since, std::vector<std::string> &out);
void OnProfile(Member &m, const std::string &text);

// The member as one JSON record of a snapshot, under the key DIR, and back.
std::string SnapOf(const std::string &dir, const Member &m);
bool FromSnap(const std::string &text, std::string &dir, Member &m);

} // namespace calories_rule
