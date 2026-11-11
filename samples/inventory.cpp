#include "inventory.h"

#include <algorithm>
#include <iostream>
#include <type_traits>

namespace shop::model {

template <typename T, typename = std::enable_if_t<std::is_arithmetic_v<T>>>
T clamp_stock(T value) {
    return value > MAX_STOCK ? MAX_STOCK : value;
}

template <std::integral T, int N>
    requires std::is_signed_v<T> && (!std::is_same_v<T, bool>)
T scaled(T value) {
    return SQUARE(value) * N;
}

bool Inventory::add(const shop::model::Item& item) {
    auto [pos, inserted] = counts_.insert({item.name, item.quantity});
    if (!inserted) {
        LOG("duplicate " << item.name);
        return false;
    }
    items_.push_back(item);
    prices_[item.name] = item.price;
    return true;
}

double Inventory::total() const {
    double sum = 0.0;
    for (ItemList::const_iterator it = items_.begin(); it != items_.end(); ++it) {
        sum += it->price * (*it).quantity;
    }
    for (const auto& [name, price] : prices_) {
        if (price < 0) LOG(STR(negative) << name);
    }
    return sum;
}

bool anyToys(const ItemList& items) {
    return std::any_of(items.begin(), items.end(), [](const Item& item) { return item.category == Category::Toys; });
}

int report(ItemList& items) {
    Category wanted;
    ItemList cheap;
    int expensive = std::count_if(items.begin(), items.end(), [](const Item& i) { return i.price > 100; });
    auto first = std::find_if(items.begin(), items.end(), [&](const Item& i) { return i.quantity == 0; });
    std::for_each(items.begin(), items.end(), [&](Item& item) {
        if (item.quantity == 0) return;
        item.quantity = clamp_stock(item.quantity);
    });
    for (std::size_t i = 0; i < items.size(); ++i) {
        std::cout << items[i].name << "\n";
    }
    return expensive;
}

}  // namespace shop::model
