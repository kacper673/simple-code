#pragma once
#include <map>
#include <string>
#include <vector>

#define INVENTORY_API
#define MAX_STOCK 500
#define SQUARE(x) ((x) * (x))
#define LOG(msg) do { std::cerr << "[inv] " << msg << std::endl; } while (0)
#define STR(x) #x

namespace shop {
namespace model {

enum class Category { Food, Tools, Toys };

struct Item {
    std::string name;
    int quantity = 0;
    double price = 0.0;
    Category category = Category::Food;
};

using ItemList = std::vector<Item>;
using PriceTable = std::map<std::string, double>;

class INVENTORY_API Inventory {
public:
    bool add(const Item& item);
    double total() const;

private:
    ItemList items_;
    PriceTable prices_;
    std::map<std::string, int> counts_;
};

}  // namespace model
}  // namespace shop
