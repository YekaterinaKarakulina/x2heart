// The JSON of the x2heart userprocs other than zones: a reader of the top level of a flat
// record and the formatting of numbers and strings.  build-proc.sh copies proc/lib/ next
// to each userproc's sources.  zones holds the same code in its rule.cpp.
#pragma once

#include <map>
#include <string>
#include <vector>

namespace hjson {

// One JSON value of a flat record: the top level of an object, whose arrays
// hold numbers.  A nested object or a non-number in an array reads as Other.
struct Val {
    enum Type { Null, Bool, Num, Str, Arr, Other } type = Null;
    bool b = false;
    double num = 0;
    std::string str;
    std::vector<double> arr;
};

typedef std::map<std::string, Val> Obj;

// The top-level fields of the JSON object TEXT; false when TEXT is no object.
bool ParseObject(const std::string &text, Obj &out);

// TEXT as a JSON string literal.
std::string Quote(const std::string &text);

// X as a JSON number: an integer when it is one.
std::string Fmt(double x);

// X rounded to one decimal, as a JSON number.
std::string Fmt1(double x);

// X with every digit a double holds, so a snapshot restores it exactly.
std::string FmtExact(double x);

// The number field KEY of REC, or -1 when it holds no number.
double NumOf(const Obj &rec, const char *key);

// The bool field KEY of REC as 1 or 0, or -1 when it holds no bool.
int BoolOf(const Obj &rec, const char *key);

// The string field KEY of REC, or empty.
std::string StrOf(const Obj &rec, const char *key);

// The number array KEY of REC, or empty.
std::vector<double> ArrOf(const Obj &rec, const char *key);

} // namespace hjson
