// The rules of the zones userproc, apart from X2: what one member's records
// make of the member's state, and which zones and alerts records they emit.
// zones.cpp feeds them the records lib_x2cli reads; test/zones/rule_test.cpp
// feeds them by hand.  The rules are those of the trainer screen
// (pwa/src/trainer/tile.ts) and docs/design.md, sections 5 and 7.
#pragma once

#include <map>
#include <string>
#include <vector>

namespace zones_rule {

// The algorithm version every record carries.
extern const char *const SRC;

// One JSON value of a flat record: the top level of an object, whose arrays
// hold numbers.  A nested object or a non-number in an array reads as Other.
struct Val {
    enum Type { Null, Bool, Num, Str, Arr, Other } type = Null;
    bool b = false;
    double num = 0;
    std::string str;
    std::vector<double> arr;
};

// The top-level fields of the JSON object TEXT; false when TEXT is no object.
bool ParseObject(const std::string &text, std::map<std::string, Val> &out);

// TEXT as a JSON string literal.
std::string Quote(const std::string &text);

// A record a rule emits: the JSON text and the output it goes to.
struct Emit {
    enum Out { Zones, Alerts } out;
    std::string json;
};

// What zones knows of one member.  A field that holds -1 holds nothing.
struct Member {
    // from limits: the max heart rate a doctor or a test set, and the cap
    double hr_max = -1;
    double cap = -1;
    // from profile: the age, the member's zone bounds and battery threshold
    double age = -1;
    std::vector<double> zone_pct; // empty: the default bounds
    double battery_low = -1;      // -1: the default, 15 %
    // from hr and sensor, within the session sess
    std::string sess;
    double sec = -1; // the second of the last zones record
    int link = -1;   // 1 up, 0 down
    int contact = -1;
    double contact_t = -1; // the t of the record contact came from
    double battery = -1;
    double bpm = -1;
    // the alerts in force: a new one is emitted when it starts
    std::string hr_alert; // over_cap, over_max or empty
    bool no_contact = false;
    bool link_lost = false;
    bool bat_low = false;
};

// Records with t below SINCE change the state and emit nothing.
void OnHr(Member &m, const std::string &text, double since, std::vector<Emit> &out);
void OnSensor(Member &m, const std::string &text, double since, std::vector<Emit> &out);
void OnLimits(Member &m, const std::string &text);
void OnProfile(Member &m, const std::string &text);

// The member as one JSON record of a snapshot, under the key DIR, and back.
std::string SnapOf(const std::string &dir, const Member &m);
bool FromSnap(const std::string &text, std::string &dir, Member &m);

} // namespace zones_rule
