// The rules of the zones userproc (rule.h).
#include "rule.h"

#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace zones_rule {

const char *const SRC = "zones-v1";

// The default lower bounds of zones 1-5, in percent of the max heart rate,
// and the default battery threshold, as on the trainer screen.
static const double kZonePct[5] = {50, 60, 70, 80, 90};
static const double kBatteryLow = 15;

// ---------------------------------------------------------------- JSON

namespace {
struct Parser {
    const std::string &s;
    size_t i = 0;
    explicit Parser(const std::string &text) : s(text) {}
    void Ws() {
        while (i < s.size() && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) {
            i++;
        }
    }
    bool Lit(const char *lit) {
        size_t n = std::strlen(lit);
        if (s.compare(i, n, lit) == 0) {
            i += n;
            return true;
        }
        return false;
    }
    bool String(std::string &out) {
        if (i >= s.size() || s[i] != '"') {
            return false;
        }
        i++;
        out.clear();
        while (i < s.size() && s[i] != '"') {
            char c = s[i++];
            if (c == '\\' && i < s.size()) {
                char e = s[i++];
                switch (e) {
                case 'n': out += '\n'; break;
                case 't': out += '\t'; break;
                case 'r': out += '\r'; break;
                case 'b': out += '\b'; break;
                case 'f': out += '\f'; break;
                case 'u': {
                    // keep the code point as UTF-8; a surrogate pair stays two code points
                    unsigned cp = 0;
                    for (int k = 0; k < 4 && i < s.size(); k++, i++) {
                        char h = s[i];
                        cp = cp * 16 + (h >= '0' && h <= '9' ? h - '0' : h >= 'a' && h <= 'f' ? h - 'a' + 10 : h >= 'A' && h <= 'F' ? h - 'A' + 10 : 0);
                    }
                    if (cp < 0x80) {
                        out += char(cp);
                    } else if (cp < 0x800) {
                        out += char(0xc0 | (cp >> 6));
                        out += char(0x80 | (cp & 0x3f));
                    } else {
                        out += char(0xe0 | (cp >> 12));
                        out += char(0x80 | ((cp >> 6) & 0x3f));
                        out += char(0x80 | (cp & 0x3f));
                    }
                    break;
                }
                default: out += e; break;
                }
            } else {
                out += c;
            }
        }
        if (i >= s.size()) {
            return false;
        }
        i++;
        return true;
    }
    bool Number(double &out) {
        size_t beg = i;
        while (i < s.size() && (std::isdigit((unsigned char)s[i]) || s[i] == '-' || s[i] == '+' || s[i] == '.' || s[i] == 'e' || s[i] == 'E')) {
            i++;
        }
        if (i == beg) {
            return false;
        }
        std::string num = s.substr(beg, i - beg);
        char *end = nullptr;
        out = std::strtod(num.c_str(), &end);
        return end && *end == 0 && std::isfinite(out);
    }
    // Read one value into V; a nested object, or an array element that is no
    // number, makes it Other.  False on a syntax error.
    bool Value(Val &v, int depth) {
        Ws();
        if (i >= s.size() || depth > 32) {
            return false;
        }
        char c = s[i];
        if (c == '"') {
            v.type = Val::Str;
            return String(v.str);
        } else if (c == '{') {
            i++;
            Ws();
            v.type = Val::Other;
            if (i < s.size() && s[i] == '}') {
                i++;
                return true;
            }
            for (;;) {
                Ws();
                std::string key;
                Val sub;
                if (!String(key)) {
                    return false;
                }
                Ws();
                if (i >= s.size() || s[i] != ':') {
                    return false;
                }
                i++;
                if (!Value(sub, depth + 1)) {
                    return false;
                }
                Ws();
                if (i < s.size() && s[i] == ',') {
                    i++;
                } else if (i < s.size() && s[i] == '}') {
                    i++;
                    return true;
                } else {
                    return false;
                }
            }
        } else if (c == '[') {
            i++;
            v.type = Val::Arr;
            Ws();
            if (i < s.size() && s[i] == ']') {
                i++;
                return true;
            }
            for (;;) {
                Val sub;
                if (!Value(sub, depth + 1)) {
                    return false;
                }
                if (sub.type == Val::Num) {
                    v.arr.push_back(sub.num);
                } else {
                    v.type = Val::Other;
                }
                Ws();
                if (i < s.size() && s[i] == ',') {
                    i++;
                } else if (i < s.size() && s[i] == ']') {
                    i++;
                    return true;
                } else {
                    return false;
                }
            }
        } else if (Lit("true")) {
            v.type = Val::Bool;
            v.b = true;
            return true;
        } else if (Lit("false")) {
            v.type = Val::Bool;
            v.b = false;
            return true;
        } else if (Lit("null")) {
            v.type = Val::Null;
            return true;
        }
        v.type = Val::Num;
        return Number(v.num);
    }
};
} // namespace

bool ParseObject(const std::string &text, std::map<std::string, Val> &out) {
    out.clear();
    Parser p(text);
    p.Ws();
    if (p.i >= text.size() || text[p.i] != '{') {
        return false;
    }
    p.i++;
    p.Ws();
    if (p.i < text.size() && text[p.i] == '}') {
        return true;
    }
    for (;;) {
        p.Ws();
        std::string key;
        Val v;
        if (!p.String(key)) {
            return false;
        }
        p.Ws();
        if (p.i >= text.size() || text[p.i] != ':') {
            return false;
        }
        p.i++;
        if (!p.Value(v, 1)) {
            return false;
        }
        out[key] = v;
        p.Ws();
        if (p.i < text.size() && text[p.i] == ',') {
            p.i++;
        } else if (p.i < text.size() && text[p.i] == '}') {
            return true;
        } else {
            return false;
        }
    }
}

std::string Quote(const std::string &text) {
    std::string ret = "\"";
    for (unsigned char c : text) {
        if (c == '"' || c == '\\') {
            ret += '\\';
            ret += char(c);
        } else if (c < 0x20) {
            char buf[8];
            std::snprintf(buf, sizeof buf, "\\u%04x", c);
            ret += buf;
        } else {
            ret += char(c);
        }
    }
    return ret + "\"";
}

// ---------------------------------------------------------------- formatting

// X as a JSON number: an integer when it is one.
static std::string Fmt(double x) {
    char buf[40];
    if (x == std::floor(x) && std::fabs(x) < 1e15) {
        std::snprintf(buf, sizeof buf, "%lld", (long long)x);
    } else {
        std::snprintf(buf, sizeof buf, "%.10g", x);
    }
    return buf;
}

// X, or null for -1.
static std::string FmtOpt(double x) {
    return x < 0 ? "null" : Fmt(x);
}

// The number field KEY of REC, or -1 when it holds no number.
static double NumOf(const std::map<std::string, Val> &rec, const char *key) {
    auto it = rec.find(key);
    return it != rec.end() && it->second.type == Val::Num ? it->second.num : -1;
}

// The bool field KEY of REC as 1 or 0, or -1 when it holds no bool.
static int BoolOf(const std::map<std::string, Val> &rec, const char *key) {
    auto it = rec.find(key);
    return it != rec.end() && it->second.type == Val::Bool ? (it->second.b ? 1 : 0) : -1;
}

static std::string StrOf(const std::map<std::string, Val> &rec, const char *key) {
    auto it = rec.find(key);
    return it != rec.end() && it->second.type == Val::Str ? it->second.str : std::string();
}

// ---------------------------------------------------------------- rules

// Start the session SESS: the state of the last session goes, and its alerts
// may start again.
static void NewSess(Member &m, const std::string &sess) {
    m.sess = sess;
    m.sec = -1;
    m.link = -1;
    m.contact = -1;
    m.contact_t = -1;
    m.battery = -1;
    m.bpm = -1;
    m.hr_alert.clear();
    m.no_contact = false;
    m.link_lost = false;
    m.bat_low = false;
}

// The max heart rate: the one limits set, else the estimate 220 - age.
static double HrMax(const Member &m, const char **src) {
    if (m.hr_max > 0) {
        *src = "limits";
        return m.hr_max;
    }
    if (m.age > 0) {
        *src = "estimate";
        return 220 - m.age;
    }
    *src = nullptr;
    return -1;
}

// Take the skin contact CONTACT (-1: none) of a record of time T.  hr and sensor
// are two streams, and the partition may hold a sensor record before an hr
// record of an earlier time, so a contact older than the one held is passed
// over: an older "contact":true would end no_contact and start it again.
static void TakeContact(Member &m, int contact, double t) {
    if (contact >= 0 && (t < 0 || t >= m.contact_t)) {
        m.contact = contact;
        m.contact_t = t < 0 ? m.contact_t : t;
    }
}

static std::string AlertHead(const Member &m, double t, const char *kind) {
    return "{\"sess\":" + (m.sess.empty() ? std::string("null") : Quote(m.sess)) + ",\"t\":" + Fmt(t) +
           ",\"kind\":\"" + kind + "\"";
}

// Emit each sensor alert that starts at T: no skin contact, the link lost, a
// low battery.
static void CheckSensor(Member &m, double t, bool emit, std::vector<Emit> &out) {
    bool nc = m.contact == 0 || m.bpm == 0;
    if (nc && !m.no_contact && emit) {
        out.push_back({Emit::Alerts, AlertHead(m, t, "no_contact") + ",\"src\":\"" + SRC + "\"}"});
    }
    m.no_contact = nc;
    bool ll = m.link == 0;
    if (ll && !m.link_lost && emit) {
        out.push_back({Emit::Alerts, AlertHead(m, t, "link_lost") + ",\"src\":\"" + SRC + "\"}"});
    }
    m.link_lost = ll;
    double thr = m.battery_low >= 0 ? m.battery_low : kBatteryLow;
    bool bl = m.battery >= 0 && m.battery <= thr;
    if (bl && !m.bat_low && emit) {
        out.push_back({Emit::Alerts, AlertHead(m, t, "battery_low") + ",\"battery\":" + Fmt(m.battery) + ",\"src\":\"" + SRC + "\"}"});
    }
    m.bat_low = bl;
}

void OnHr(Member &m, const std::string &text, double since, std::vector<Emit> &out) {
    std::map<std::string, Val> rec;
    if (!ParseObject(text, rec)) {
        return;
    }
    double bpm = NumOf(rec, "bpm");
    double t = NumOf(rec, "t");
    if (bpm < 0) {
        return;
    }
    std::string sess = StrOf(rec, "sess");
    if (sess != m.sess) {
        NewSess(m, sess);
    }
    m.bpm = bpm;
    TakeContact(m, BoolOf(rec, "contact"), t);
    bool emit = t >= 0 && t >= since;
    const char *src = nullptr;
    double hr_max = HrMax(m, &src);
    bool live = bpm > 0;
    double pct = live && hr_max > 0 ? std::floor(bpm / hr_max * 100 + 0.5) : -1;
    double sec = t >= 0 ? std::floor(t / 1000) : -1;
    if (emit && sec != m.sec) {
        int zone = -1;
        if (pct >= 0) {
            zone = 0;
            for (int k = 0; k < 5; k++) {
                double b = m.zone_pct.size() == 5 ? m.zone_pct[k] : kZonePct[k];
                zone += pct >= b ? 1 : 0;
            }
        }
        out.push_back({Emit::Zones, "{\"sess\":" + (m.sess.empty() ? std::string("null") : Quote(m.sess)) +
                                        ",\"t\":" + Fmt(t) + ",\"bpm\":" + Fmt(bpm) + ",\"pct\":" + FmtOpt(pct) +
                                        ",\"zone\":" + (zone < 0 ? std::string("null") : Fmt(zone)) +
                                        ",\"hr_max\":" + FmtOpt(hr_max) +
                                        ",\"hr_max_src\":" + (src ? Quote(src) : std::string("null")) +
                                        ",\"src\":\"" + SRC + "\"}"});
    }
    if (sec >= 0) {
        m.sec = sec;
    }
    std::string kind;
    if (live && m.cap > 0 && bpm > m.cap) {
        kind = "over_cap";
    } else if (live && hr_max > 0 && bpm > hr_max) {
        kind = "over_max";
    }
    if (!kind.empty() && kind != m.hr_alert && emit) {
        std::string rec_text = AlertHead(m, t, kind.c_str()) + ",\"bpm\":" + Fmt(bpm);
        rec_text += kind == "over_cap" ? ",\"cap\":" + Fmt(m.cap) : ",\"hr_max\":" + Fmt(hr_max);
        out.push_back({Emit::Alerts, rec_text + ",\"src\":\"" + SRC + "\"}"});
    }
    m.hr_alert = kind;
    CheckSensor(m, t, emit, out);
}

void OnSensor(Member &m, const std::string &text, double since, std::vector<Emit> &out) {
    std::map<std::string, Val> rec;
    if (!ParseObject(text, rec)) {
        return;
    }
    double t = NumOf(rec, "t");
    std::string sess = StrOf(rec, "sess");
    if (sess != m.sess) {
        NewSess(m, sess);
    }
    std::string link = StrOf(rec, "link");
    if (link == "up" || link == "down") {
        m.link = link == "up" ? 1 : 0;
    }
    TakeContact(m, BoolOf(rec, "contact"), t);
    double battery = NumOf(rec, "battery");
    if (battery >= 0) {
        m.battery = battery;
    }
    CheckSensor(m, t, t >= 0 && t >= since, out);
}

void OnLimits(Member &m, const std::string &text) {
    std::map<std::string, Val> rec;
    if (ParseObject(text, rec)) {
        m.hr_max = NumOf(rec, "hr_max");
        m.cap = NumOf(rec, "hr_cap");
    }
}

void OnProfile(Member &m, const std::string &text) {
    std::map<std::string, Val> rec;
    if (!ParseObject(text, rec)) {
        return;
    }
    m.age = NumOf(rec, "age");
    m.battery_low = NumOf(rec, "battery_low");
    m.zone_pct.clear();
    auto it = rec.find("zone_pct");
    if (it != rec.end() && it->second.type == Val::Arr && it->second.arr.size() == 5) {
        bool ok = true;
        for (int k = 1; k < 5; k++) {
            ok = ok && it->second.arr[k] > it->second.arr[k - 1];
        }
        if (ok) {
            m.zone_pct = it->second.arr;
        }
    }
}

// ---------------------------------------------------------------- snapshot

std::string SnapOf(const std::string &dir, const Member &m) {
    std::string zp = "[";
    for (size_t k = 0; k < m.zone_pct.size(); k++) {
        zp += (k ? "," : "") + Fmt(m.zone_pct[k]);
    }
    zp += "]";
    return "{\"dir\":" + Quote(dir) + ",\"hr_max\":" + Fmt(m.hr_max) + ",\"cap\":" + Fmt(m.cap) +
           ",\"age\":" + Fmt(m.age) + ",\"zone_pct\":" + zp + ",\"battery_low\":" + Fmt(m.battery_low) +
           ",\"sess\":" + Quote(m.sess) + ",\"sec\":" + Fmt(m.sec) + ",\"link\":" + Fmt(m.link) +
           ",\"contact\":" + Fmt(m.contact) + ",\"contact_t\":" + Fmt(m.contact_t) + ",\"battery\":" + Fmt(m.battery) + ",\"bpm\":" + Fmt(m.bpm) +
           ",\"hr_alert\":" + Quote(m.hr_alert) + ",\"no_contact\":" + (m.no_contact ? "true" : "false") +
           ",\"link_lost\":" + (m.link_lost ? "true" : "false") + ",\"bat_low\":" + (m.bat_low ? "true" : "false") + "}";
}

bool FromSnap(const std::string &text, std::string &dir, Member &m) {
    std::map<std::string, Val> rec;
    if (!ParseObject(text, rec) || StrOf(rec, "dir").empty()) {
        return false;
    }
    auto num = [&](const char *key) {
        auto it = rec.find(key);
        return it != rec.end() && it->second.type == Val::Num ? it->second.num : -1;
    };
    auto flag = [&](const char *key) { return BoolOf(rec, key) == 1; };
    dir = StrOf(rec, "dir");
    m = Member();
    m.hr_max = num("hr_max");
    m.cap = num("cap");
    m.age = num("age");
    auto it = rec.find("zone_pct");
    if (it != rec.end() && it->second.type == Val::Arr) {
        m.zone_pct = it->second.arr;
    }
    m.battery_low = num("battery_low");
    m.sess = StrOf(rec, "sess");
    m.sec = num("sec");
    m.link = int(num("link"));
    m.contact = int(num("contact"));
    m.contact_t = num("contact_t");
    m.battery = num("battery");
    m.bpm = num("bpm");
    m.hr_alert = StrOf(rec, "hr_alert");
    m.no_contact = flag("no_contact");
    m.link_lost = flag("link_lost");
    m.bat_low = flag("bat_low");
    return true;
}

} // namespace zones_rule
