#include <map>
using namespace std;
#define MAX_ITEMS 100

template <typename T>
class Stack : public Base<T> {
    T* data;
    int count = 0;
public:
    void push(const T& v) { data[count++] = v; }
    T pop() {
        if (count == 0) throw runtime_error("empty");
        return data[--count];
    }
    bool operator==(const Stack& other) const { return count == other.count; }
};

static inline int gcd(int a, int b) {
    while (b != 0) {
        int t = a % b;
        a = b;
        b = t;
    }
    return a;
}

void process(map<string, vector<int>>& groups, char* label, int values[], Shape* s) {
    for (auto& [key, list] : groups) {
        sort(list.begin(), list.end(), [](int x, int y) { return x > y; });
        auto it = find(list.begin(), list.end(), 42);
        if (it == list.end() && !groups.contains(key)) continue;
        else if (list.size() > MAX_ITEMS) list.clear();
        else { list.push_back(0); }
    }
    if (auto* c = dynamic_cast<Circle*>(s); c != nullptr) {
        c->radius *= 2;
    }
    int i = 0;
    do {
        i += 2;
    } while (i < 10);
    for (int j = 0; j < 10; j += 2) { if (j == 4) break; }
    for (;;) { break; }
    unique_ptr<Shape> p = make_unique<Circle>(1.0);
    int* raw = new int[5];
    delete[] raw;
    int x = static_cast<int>(3.7) + (int)2.2;
    string msg = "n=" + to_string(x);
    cin >> x >> i;
    auto f = [&](int v) { x += v; i++; };
    f(std::move(x));
}
