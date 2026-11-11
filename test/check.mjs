// Regression checks for the deterministic levels. Run with: npm test
import assert from "node:assert/strict";
import { createRequire } from "module";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const { initParser, simplify } = require(join(dist, "engine.js"));
await initParser(dist);

const l1 = (src) => simplify(src, 1).text;
const l2 = (src) => simplify(src, 2).text.trim();
const body = (stmts) => l2(`void f() {\n${stmts}\n}`).split("\n").slice(1).map((l) => l.trim()).join("\n");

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

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exitCode = failed ? 1 : 0;
