// Regression checks for the deterministic levels. Run with: npm test
import assert from "node:assert/strict";
import { createRequire } from "module";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const { initParser, simplify, simplifyFile, collectContext, pseudoSymbols, enclosingDefinition, extractLines, toMarkdown } = require(join(dist, "engine.js"));
await initParser(dist);

const l1 = (src) => simplify(src, 1).text;
const l2 = (src) => simplify(src, 2).text.trim();
const body = (stmts) => l2(`void f() {\n${stmts}\n}`).split("\n").slice(1).map((l) => l.trim()).join("\n");
const plus = (src, opts) => simplify(src, 1.5, opts).text;
/** Level 1+ of statements inside a function, one trimmed line per array entry. */
const idiom = (stmts, pre = "") => plus(`${pre}void f() {\n${stmts}\n}`).split("\n").slice(pre.split("\n").length, -1).map((l) => l.trim());
/** A fake file system for #include "..." lookups. */
const files = (map) => ({ resolve: (inc) => (inc in map ? `/inc/${inc}` : undefined), read: (f) => map[f.slice(5)] });

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n     ${String(err.message).split("\n").join("\n     ")}`);
  }
}

// ---- level 1
check("L1 strips std:: and const reference", () =>
  assert.equal(l1("void f(const std::string& name);"), "void f(string name);"));
check("L1 handles every reference spacing", () => {
  assert.equal(l1("void f(const T &x);"), "void f(T x);");
  assert.equal(l1("void f(const T & x);"), "void f(T x);");
});
check("L1 keeps mutable references", () => assert.equal(l1("void f(std::vector<int>& out);"), "void f(vector<int>& out);"));
check("L1 drops trailing const/noexcept/override", () =>
  assert.equal(l1("struct A { int size() const noexcept override; };"), "struct A { int size(); };"));
check("L1 drops attributes", () => assert.equal(l1("[[nodiscard]] int f();"), "int f();"));
check("L1 unwraps std::move", () => assert.equal(l1("void f() { a = std::move(b); }"), "void f() { a = b; }"));
check("L1 leaves a user-defined move() alone", () => assert.equal(l1("void f() { a = move(b); }"), "void f() { a = move(b); }"));
check("L1 smart pointers become plain pointers", () => {
  assert.equal(l1("std::shared_ptr<Node> n;"), "Node* n;");
  assert.equal(l1("std::vector<std::unique_ptr<Node>> v;"), "vector<Node*> v;");
  assert.equal(l1("void f() { auto p = std::make_unique<Node>(1, 2); }"), "void f() { auto p = new Node(1, 2); }");
});
check("L1 drops non-numeric casts but keeps numeric ones", () => {
  assert.equal(l1("void f() { g(static_cast<Base*>(d)); }"), "void f() { g(d); }");
  assert.equal(l1("void f() { x = static_cast<int>(y); }"), "void f() { x = static_cast<int>(y); }");
});
check("L1 iterator types become auto", () =>
  assert.equal(l1("void f() { std::map<int, int>::const_iterator it = m.begin(); }"), "void f() { auto it = m.begin(); }"));
check("L1 strips this->", () => assert.equal(l1("void A::f() { this->x = 1; }"), "void A::f() { x = 1; }"));
check("L1 keeps line count", () => {
  const src = "namespace a {\nclass B {\n  [[nodiscard]]\n  const std::string&\n  name() const;\n};\n}\n";
  assert.equal(l1(src).split("\n").length, src.split("\n").length);
});

// ---- level 2
check("L2 counting loops", () => {
  assert.equal(body("for (int i = 0; i < n; ++i) g(i);"), "for i from 0 to n - 1:\ng(i)");
  assert.equal(body("for (int i = 0; i <= 10; i++) g(i);"), "for i from 0 to 10:\ng(i)");
  assert.equal(body("for (int i = n - 1; i >= 0; --i) g(i);"), "for i from n - 1 down to 0:\ng(i)");
  assert.equal(body("for (size_t i = 0; i < v.size(); i += 2) g(i);"), "for i from 0 to length(v) - 1 step 2:\ng(i)");
});
check("L2 iterator and range loops", () => {
  assert.equal(body("for (auto it = v.begin(); it != v.end(); ++it) g(*it);"), "for each it in v:\ng(it)");
  assert.equal(body("for (const auto& [k, v] : m) g(k);"), "for each (k, v) in m:\ng(k)");
});
check("L2 irregular for loop keeps all three parts", () =>
  assert.equal(body("for (Node* p = head; p != nullptr; p = p->next) g(p);"), "loop (start with p = head; while p is not null; then p = p.next):\ng(p)"));
check("L2 map membership", () => {
  assert.equal(body("if (m.find(k) != m.end()) g();"), "if k in m:\ng()");
  assert.equal(body("if (m.find(k) == m.end()) g();"), "if k not in m:\ng()");
});
check("L2 container idioms", () => {
  assert.equal(body("v.push_back(x);"), "v.append(x)");
  assert.equal(body("while (!q.empty()) q.pop();"), "while q is not empty:\nq.pop()");
  assert.equal(body("std::sort(v.begin(), v.end());"), "sort(v)");
  assert.equal(body("int n = v.size();"), "n = length(v)");
});
check("L2 declarations", () => {
  assert.equal(body("std::vector<int> v;"), "v = empty list of int");
  assert.equal(body("std::vector<int> v(n, 0);"), "v = list of int with n items, each 0");
  assert.equal(body("std::unordered_map<std::string, int> m;"), "m = empty map of string to int");
  assert.equal(body("int x;"), "declare x: int");
});
check("L2 boolean operators and null", () =>
  assert.equal(body("if (a && !b || p == nullptr) g();"), "if a and not b or p is null:\ng()"));
check("L2 else-if chains", () =>
  assert.equal(body("if (a) g(); else if (b) h(); else k();"), "if a:\ng()\nelse if b:\nh()\nelse:\nk()"));
check("L2 switch merges fall-through labels and drops break", () =>
  assert.equal(body("switch (x) { case 1: case 2: g(); break; default: h(); }"), "match x:\ncase 1, 2:\ng()\ncase anything else:\nh()"));
check("L2 printing", () => assert.equal(body('std::cout << "a" << x << std::endl;'), 'print "a", x'));
check("L2 numeric casts stay visible", () => assert.equal(body("int x = static_cast<int>(y) + (int)z;"), "x = int(y) + int(z)"));
check("L2 increments as statements", () => assert.equal(body("i++; --j;"), "i += 1\nj -= 1"));
check("L2 constructor initialiser list", () =>
  assert.equal(l2("A::A(int x) : x_(x), y_(0) {}"), "constructor A(x: int):\n    x_ = x\n    y_ = 0"));
check("L2 line map points at source lines", () => {
  const { text, lineMap } = simplify("#include <a>\n\nint f() {\n    int x = 1;\n\n    return x;\n}\n", 2);
  const lines = text.split("\n");
  assert.equal(lineMap[lines.indexOf("function f() -> int:")], 2);
  assert.equal(lineMap[lines.indexOf("    x = 1")], 3);
  assert.equal(lineMap[lines.indexOf("    return x")], 5);
});
check("L2 unknown syntax is passed through, not dropped", () =>
  assert.match(body("co_await something_odd(1);"), /something_odd\(1\)/));

// ---- rule switches
check("rules can be switched off one by one", () => {
  const src = "void f(const std::string& s) noexcept { this->x = std::move(s); }";
  assert.equal(simplify(src, 1, { rules: { dropConst: false } }).text, "void f(const string s) { x = s; }");
  assert.equal(simplify(src, 1, { rules: { stripNamespaces: false, dropMove: false } }).text, "void f(std::string s) { x = std::move(s); }");
  assert.equal(simplify(src, 1, { rules: { dropSpecifiers: false, dropThis: false, simplifyReferences: false, dropConst: false } }).text, "void f(const string& s) noexcept { this->x = s; }");
  assert.equal(simplify("std::shared_ptr<Node> n;", 1, { rules: { plainPointers: false } }).text, "shared_ptr<Node> n;");
  assert.equal(simplify("void f() { g(static_cast<Base*>(d)); }", 1, { rules: { dropCasts: false } }).text, "void f() { g(static_cast<Base*>(d)); }");
});
check("level 2 ignores the level 1 switches", () =>
  assert.equal(simplify("void f(const std::string& s);", 2, { rules: { dropConst: false, stripNamespaces: false } }).text.trim(), "function f(s: string)"));

// ---- macros
check("macros: function-like and empty macros are expanded in place", () => {
  assert.equal(l1("#define SQ(x) ((x) * (x))\nint y = SQ(a + 1);"), "#define SQ(x) ((x) * (x))\nint y = ((a + 1) * (a + 1));");
  assert.equal(l1("#define API\nclass API Foo {};"), "#define API\nclass Foo {};");
  assert.equal(l1("#define SELF (*this)\nvoid A::f() { g(SELF); }"), "#define SELF (*this)\nvoid A::f() { g((*this)); }");
});
check("macros: named constants keep their name", () => {
  assert.equal(l1("#define MAX 100\n#define AREA (MAX * 2)\nint a[MAX + AREA];"), "#define MAX 100\n#define AREA (MAX * 2)\nint a[MAX + AREA];");
  assert.equal(l2("#define MAX 100\n#define SQ(x) ((x) * (x))\n#define TWICE SQ(2)\nint y = TWICE + MAX;"), "constant MAX = 100\ny = (2 * 2) + MAX");
});
check("macros: do-while(0) wrapper is removed", () =>
  assert.equal(l1('#define LOG(m) do { std::cerr << m; } while (0)\nvoid f() { LOG("x"); }').split("\n")[1], 'void f() { cerr << "x"; }'));
check("macros: strings, comments and earlier lines are not touched", () =>
  assert.equal(l1('int a = N; // N\n#define N (g())\nconst char* s = "N"; int b = N;'), 'int a = N; // N\n#define N (g())\nchar* s = "N"; int b = (g());'));
check("macros: # and ##, redefinitions and multi-line uses are left and reported", () => {
  const r = simplify("#define STR(x) #x\n#define ADD(a, b) ((a) + (b))\nconst char* s = STR(abc);\nint y = ADD(1,\n  2);\nint z = ADD(1, 2);", 1);
  assert.equal(r.text.split("\n")[2], "char* s = STR(abc);");
  assert.equal(r.text.split("\n")[5], "int z = ((1) + (2));");
  assert.deepEqual(r.fallbackLines, [2, 3]);
  assert.equal(l1("#define N f()\n#undef N\nint a = N;").split("\n")[2], "int a = N;");
});
check("macros can be switched off", () =>
  assert.equal(simplify("#define SQ(x) ((x) * (x))\nint y = SQ(2);", 1, { rules: { expandMacros: false } }).text.split("\n")[1], "int y = SQ(2);"));

// ---- templates (level 2)
check("L2 template header in plain words", () => {
  assert.equal(l2("template <typename T, typename U = int, int N, typename... Rest>\nT f(T a);"), "for any type T, type U (default int), value N: int, types Rest...\nfunction f(a: T) -> T");
  assert.equal(l2("template <class T>\nstruct Box { T value; };"), "for any type T\nrecord Box:\n    field value: T");
  assert.equal(l2("template <>\nstruct Box<int> { int value; };"), "special case for these types\nrecord Box<int>:\n    field value: int");
});
check("L2 enable_if becomes a requires line", () => {
  assert.equal(l2("template <typename T, typename = std::enable_if_t<std::is_integral_v<T>>>\nvoid f(T x);"), "for any type T\nrequires T is integral\nfunction f(x: T)");
  assert.equal(l2("template <typename T, std::enable_if_t<std::is_floating_point<T>::value, int> = 0>\nvoid f(T x);"), "for any type T\nrequires T is floating point\nfunction f(x: T)");
  assert.equal(l2("template <typename T>\ntypename std::enable_if<std::is_base_of<Shape, T>::value, bool>::type f(T x);"), "for any type T\nrequires T derives from Shape\nfunction f(x: T) -> bool");
});
check("L2 concepts and requires clauses", () => {
  assert.equal(l2("template <std::integral T>\n  requires std::is_signed_v<T> && (!std::is_same_v<T, bool>)\nT f(T x);"), "for any type T\nrequires T is integral and T is signed and T is not bool\nfunction f(x: T) -> T");
  assert.equal(l2("template <typename T>\nconcept Small = sizeof(T) < 8;"), "for any type T\nconcept Small = sizeof(T) < 8");
  assert.equal(l2("template <typename T>\nvoid f(T x) requires std::copyable<T> { g(x); }"), "for any type T\nrequires T is copyable\nfunction f(x: T):\n    g(x)");
});

// ---- unsimplified lines
check("L2 reports the lines it shows as written", () => {
  const r = simplify("void f() {\n    g();\n    co_await something_odd(1);\n}\n", 2);
  const lines = r.text.split("\n");
  assert.deepEqual(r.fallbackLines.map((i) => lines[i].trim()), ["co_await something_odd(1)"]);
  assert.deepEqual(simplify("void f() { g(); }", 2).fallbackLines, []);
});
check("L1 reports constructs it could not rewrite on one line", () => {
  const r = simplify("std::shared_ptr<\n  Node> n;\nint x;", 1);
  assert.equal(r.text, "shared_ptr<\n  Node> n;\nint x;");
  assert.deepEqual(r.fallbackLines, [0, 1]);
});

// ---- level 1+ (idioms)
check("L1+ iterator loop becomes range-for", () => {
  assert.deepEqual(idiom("for (auto it = nodes.begin(); it != nodes.end(); ++it) { use(*it); it->go(); (*it).n = 1; }"), ["for (auto& node : nodes) { use(node); node.go(); node.n = 1; }"]);
  assert.deepEqual(idiom("for (auto it = m.cbegin(); it != m.cend(); it++) total += it->second;"), ["for (auto& entry : m) total += entry.second;"]);
});
check("L1+ keeps loops that need the iterator or the index", () => {
  const erase = "for (auto it = v.begin(); it != v.end(); ++it) { if (bad(*it)) v.erase(it); }";
  assert.deepEqual(idiom(erase), [erase]);
  const pairwise = "for (size_t i = 0; i < v.size(); ++i) { g(v[i], v[i + 1]); }";
  assert.deepEqual(idiom(pairwise), [pairwise]);
  const growing = "for (size_t i = 0; i < v.size(); ++i) { v.push_back(v[i]); }";
  assert.deepEqual(idiom(growing), [growing]);
  const counter = "for (int i = 0; i < v.size(); ++i) { tick(); }";
  assert.deepEqual(idiom(counter), [counter]);
});
check("L1+ index loop becomes range-for", () =>
  assert.deepEqual(idiom("for (size_t i = 0; i < items.size(); ++i) { sum += items[i].price; }"), ["for (auto& item : items) { sum += item.price; }"]));
check("L1+ any_of / all_of / none_of become loops", () => {
  assert.deepEqual(idiom("return std::any_of(v.begin(), v.end(), [](int x) { return x > 2; });"), ["for (int x : v) {", "if (x > 2) return true;", "}", "return false;"]);
  assert.deepEqual(idiom("bool ok = std::all_of(v.begin(), v.end(), [&](const Item& i) { return i.valid(); });"), ["bool ok = true;", "for (Item i : v) {", "if (!i.valid()) {", "ok = false;", "break;", "}", "}"]);
  assert.deepEqual(idiom("auto none = std::ranges::none_of(v, isBad);"), ["bool none = true;", "for (auto& item : v) {", "if (isBad(item)) {", "none = false;", "break;", "}", "}"]);
});
check("L1+ count_if, find_if, transform, for_each become loops", () => {
  assert.deepEqual(idiom("int n = std::count_if(v.begin(), v.end(), [](int x) { return x % 2 == 0; });"), ["int n = 0;", "for (int x : v) {", "if (x % 2 == 0) n++;", "}"]);
  assert.deepEqual(idiom("auto it = std::find_if(v.begin(), v.end(), [&](int x) { return x == k; });"), ["auto it = v.begin();", "for (; it != v.end(); ++it) {", "int x = *it;", "if (x == k) break;", "}"]);
  assert.deepEqual(idiom("std::transform(a.begin(), a.end(), std::back_inserter(b), [](int x) { return x * 2; });"), ["for (int x : a) {", "b.push_back(x * 2);", "}"]);
  assert.deepEqual(idiom("std::for_each(v.begin(), v.end(), [&](int& x) {\n  if (x < 0) return;\n  x *= 2;\n});"), ["for (int& x : v) {", "if (x < 0) continue;", "x *= 2;", "}"]);
});
check("L1+ leaves algorithm calls it cannot place in a block", () => {
  const nested = "if (std::any_of(v.begin(), v.end(), [](int x) { return x > 2; })) g();";
  assert.deepEqual(idiom(nested), ["if (any_of(v.begin(), v.end(), [](int x) { return x > 2; })) g();"]);
  const multi = "bool ok = std::any_of(v.begin(), v.end(), [](int x) { int y = x * 2; return y > 2; });";
  assert.deepEqual(idiom(multi), ["bool ok = any_of(v.begin(), v.end(), [](int x) { int y = x * 2; return y > 2; });"]);
});
check("L1+ structured bindings are spelled out only for known pairs and tuples", () => {
  assert.deepEqual(idiom("auto [a, b] = p;", "std::pair<int, int> p;\n"), ["auto a = p.first;", "auto b = p.second;"]);
  assert.deepEqual(idiom("auto [a, b, c] = t;", "std::tuple<int, int, int> t;\n"), ["auto a = get<0>(t);", "auto b = get<1>(t);", "auto c = get<2>(t);"]);
  assert.deepEqual(idiom("auto [it, ok] = seen.insert(x);", "std::set<int> seen;\n"), ["auto result = seen.insert(x);", "auto it = result.first;", "auto ok = result.second;"]);
  assert.deepEqual(idiom("for (auto& [k, v] : m) {\n  g(k, v);\n}", "std::map<int, int> m;\n"), ["for (auto& entry : m) {", "auto& k = entry.first;", "auto& v = entry.second;", "g(k, v);", "}"]);
  assert.deepEqual(idiom("auto [x, y] = point;", "Point point;\n"), ["auto [x, y] = point;"]);
  assert.deepEqual(idiom("auto [x, y] = compute();"), ["auto [x, y] = compute();"]);
});
check("L1+ rules can be switched off", () => {
  const src = "void f() {\n  for (auto it = v.begin(); it != v.end(); ++it) g(*it);\n  bool ok = std::any_of(v.begin(), v.end(), [](int x) { return x > 2; });\n}";
  const off = plus(src, { rules: { rangeFor: false, expandAlgorithms: false } });
  assert.equal(off, simplify(src, 1).text);
  assert.match(plus(src, { rules: { rangeFor: false } }), /for \(auto it = v\.begin\(\)/);
});
check("L1+ line map points every new line at the statement it came from", () => {
  const r = simplify("void f() {\n  int a = 1;\n  bool ok = std::any_of(v.begin(), v.end(), [](int x) { return x > 2; });\n  int b = 2;\n}\n", 1.5);
  const lines = r.text.split("\n");
  assert.equal(r.lineMap.length, lines.length);
  assert.equal(r.lineMap[lines.indexOf("  int a = 1;")], 1);
  assert.equal(r.lineMap[lines.indexOf("      ok = true;")], 2);
  assert.equal(r.lineMap[lines.indexOf("  int b = 2;")], 3);
  assert.equal(r.lineMap[lines.indexOf("}")], 4);
});
check("L2 shows algorithm calls as loops", () =>
  assert.equal(body("int n = std::count_if(v.begin(), v.end(), [](int x) { return x > 2; });"), "n = 0\nfor each x in v:\nif x > 2:\nn += 1"));

// ---- other files
check("headers: namespaces, aliases, enums, fields and macros of included files are known", () => {
  const host = files({
    "shop.h": '#include "base.h"\nnamespace shop { using Names = std::vector<std::string>; enum class Kind { A, B };\nstruct Cart { std::map<int, int> counts_; }; }',
    "base.h": "#define SHOP_API\n#define TWICE(x) ((x) + (x))\nnamespace base { struct Thing {}; }",
  });
  const src = '#include "shop.h"\n#include "missing.h"\nSHOP_API void f(shop::Names& names, base::Thing t) {\n  shop::Kind k;\n  auto [pos, added] = counts_.insert({1, TWICE(2)});\n}\n';
  const context = collectContext(src, "/src/main.cpp", host);
  assert.deepEqual(context.files, ["/inc/shop.h", "/inc/base.h"]);
  const one = simplifyFile(src, "/src/main.cpp", 1, host).text.split("\n");
  assert.equal(one[2], "void f(Names& names, Thing t) {");
  assert.equal(one[4], "  auto [pos, added] = counts_.insert({1, ((2) + (2))});");
  assert.deepEqual(simplifyFile(src, "/src/main.cpp", 1.5, host).text.split("\n").slice(4, 7), ["  auto result = counts_.insert({1, ((2) + (2))});", "  auto pos = result.first;", "  auto added = result.second;"]);
  const two = simplifyFile(src, "/src/main.cpp", 2, host).text;
  assert.match(two, /function f\(names: list of string, t: Thing\):/);
  assert.match(two, /declare k: Kind/);
  // Without the headers the same file is still simplified, just with less knowledge.
  assert.equal(simplify(src, 1).text.split("\n")[2], "SHOP_API void f(shop::Names& names, base::Thing t) {");
});
check("headers: include cycles end", () => {
  const host = files({ "a.h": '#include "b.h"\nnamespace a {}', "b.h": '#include "a.h"\nnamespace b {}' });
  assert.deepEqual(collectContext('#include "a.h"\n', "/src/x.cpp", host).namespaces, ["a", "b"]);
});
check("L2 follows aliases to containers but keeps other alias names", () =>
  assert.equal(l2("using Ids = std::vector<int>;\nusing Edge = std::pair<int, int>;\nvoid f() { Ids ids; std::vector<Edge> edges; }"), "type Ids = list of int\ntype Edge = (int, int)\n\nfunction f():\n    ids = empty list of int\n    edges = empty list of Edge"));

// ---- editor support
check("notes say which rules changed a line", () => {
  const one = simplify("#define SQ(x) ((x) * (x))\nint f(const std::string& s) noexcept { return SQ(2); }\nint g();", 1);
  assert.deepEqual(one.notes[1], ["expanded macro SQ", "removed const", "removed std::", "const T& shown as T", "removed noexcept"]);
  assert.equal(one.notes[2], undefined);
  const plusNotes = simplify("void f() {\n  for (auto it = v.begin(); it != v.end(); ++it) g(*it);\n}", 1.5).notes;
  assert.deepEqual(plusNotes[1], ["iterator loop shown as range-for"]);
  const two = simplify("void f() {\n  for (int i = 0; i < n; ++i) v.push_back(i);\n  if (m.find(k) != m.end()) std::cout << k;\n}", 2);
  const lines = two.text.split("\n");
  assert.deepEqual(two.notes[lines.indexOf("    for i from 0 to n - 1:")], ["counting loop shown as a range"]);
  assert.deepEqual(two.notes[lines.indexOf("        v.append(i)")], ["push_back() shown in plain words"]);
  assert.deepEqual(two.notes[lines.indexOf("    if k in m:")], ["find(...) compared with end() shown as in / not in"]);
  assert.deepEqual(two.notes[lines.indexOf("        print k")], ["removed std::", "stream output shown as print"].slice(1));
});
check("pseudocode symbols are nested by indentation", () => {
  const text = simplify("#define MAX 3\nenum Color { Red, Green };\nclass A : public B {\n  int n = 0;\npublic:\n  A(int x) : n(x) {}\n  ~A() {}\n  int get() const { return n; }\n  bool operator==(const A& o) const { return n == o.n; }\n};\n\nint A::twice() {\n  return n * 2;\n}\n", 2).text;
  const symbols = pseudoSymbols(text);
  assert.deepEqual(symbols.map((s) => `${s.kind} ${s.name}`), ["constant MAX", "enum Color", "class A", "function A.twice"]);
  const cls = symbols[2];
  assert.deepEqual(cls.children.map((s) => `${s.kind} ${s.name}${s.detail ? ` ${s.detail}` : ""}`), [
    "field n int = 0", "constructor A (x: int)", "constructor ~A ()", "function get () -> int", "operator operator == (o: A) -> bool",
  ]);
  const lines = text.split("\n");
  assert.equal(lines[cls.line], "class A extends B:");
  assert.equal(lines[cls.endLine].trim(), "return n == o.n");
  assert.equal(lines[symbols[3].endLine].trim(), "return n * 2");
});
check("the definition around a line is found, with its template header", () => {
  const src = "int a;\n\ntemplate <typename T>\nT twice(T x) {\n  return x + x;\n}\n\nstruct P {\n  int f() {\n    return 1;\n  }\n};\n";
  assert.deepEqual(enclosingDefinition(src, 4), { startLine: 2, endLine: 5 });
  assert.deepEqual(enclosingDefinition(src, 9), { startLine: 8, endLine: 10 });
  assert.deepEqual(enclosingDefinition(src, 7), { startLine: 7, endLine: 11 });
  assert.equal(enclosingDefinition(src, 0), undefined);
});
check("part of a view can be cut out by source lines", () => {
  const src = "struct P {\n  int f() {\n    co_await x;\n    return v.size();\n  }\n  int g();\n};\n";
  const part = extractLines(simplify(src, 2), 1, 4);
  assert.equal(part.text, "function f() -> int:\n    co_await x\n    return length(v)\n");
  assert.deepEqual(part.lineMap, [1, 2, 3]);
  assert.deepEqual(part.fallbackLines, [1]);
  assert.deepEqual(part.notes, { 2: ["size() shown in plain words"] });
  assert.equal(extractLines(simplify(src, 1), 5, 5).text, "int g();\n");
});
check("markdown export fences safely", () => {
  const md = toMarkdown("print \"```\"\n", { title: "a.cpp", levelName: "Pseudocode", language: "text", original: "int x;\n" });
  assert.equal(md, '# a.cpp\n\n## Pseudocode\n\n````text\nprint "```"\n````\n\n## Original\n\n```cpp\nint x;\n```\n');
  assert.equal(toMarkdown("x\n", { title: "a.cpp", levelName: "Declutter", language: "cpp" }), "# a.cpp\n\n## Declutter\n\n```cpp\nx\n```\n");
});

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exitCode = failed ? 1 : 0;
