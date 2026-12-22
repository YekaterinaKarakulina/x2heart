// The JSON of the x2heart userprocs (json.h).
#include "json.h"

#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace hjson {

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

bool ParseObject(const std::string &text, Obj &out) {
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

std::string Fmt(double x) {
    char buf[40];
    if (x == std::floor(x) && std::fabs(x) < 1e15) {
        std::snprintf(buf, sizeof buf, "%lld", (long long)x);
    } else {
        std::snprintf(buf, sizeof buf, "%.10g", x);
    }
    return buf;
}

std::string Fmt1(double x) {
    return Fmt(std::floor(x * 10 + 0.5) / 10);
}

std::string FmtExact(double x) {
    char buf[40];
    std::snprintf(buf, sizeof buf, "%.17g", x);
    return buf;
}

double NumOf(const Obj &rec, const char *key) {
    auto it = rec.find(key);
    return it != rec.end() && it->second.type == Val::Num ? it->second.num : -1;
}

int BoolOf(const Obj &rec, const char *key) {
    auto it = rec.find(key);
    return it != rec.end() && it->second.type == Val::Bool ? (it->second.b ? 1 : 0) : -1;
}

std::string StrOf(const Obj &rec, const char *key) {
    auto it = rec.find(key);
    return it != rec.end() && it->second.type == Val::Str ? it->second.str : std::string();
}

std::vector<double> ArrOf(const Obj &rec, const char *key) {
    auto it = rec.find(key);
    return it != rec.end() && it->second.type == Val::Arr ? it->second.arr : std::vector<double>();
}

} // namespace hjson
