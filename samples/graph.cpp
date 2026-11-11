#include <algorithm>
#include <iostream>
#include <limits>
#include <memory>
#include <queue>
#include <string>
#include <unordered_map>
#include <vector>

namespace routing {
namespace detail {

struct Edge {
    std::size_t target;
    double weight;
};

}  // namespace detail

enum class NodeState { Unvisited, Queued, Done };

class Node {
public:
    explicit Node(std::string name) : name_(std::move(name)), state_(NodeState::Unvisited) {}

    [[nodiscard]] const std::string& name() const noexcept { return name_; }
    [[nodiscard]] bool isActive() const noexcept { return active_; }
    void deactivate() noexcept { active_ = false; }

    void addEdge(std::size_t target, double weight) {
        edges_.push_back(detail::Edge{target, weight});
    }

    const std::vector<detail::Edge>& edges() const { return edges_; }

private:
    std::string name_;
    NodeState state_;
    bool active_ = true;
    std::vector<detail::Edge> edges_;
};

class Graph {
public:
    Graph() = default;
    virtual ~Graph() = default;

    std::size_t addNode(const std::string& name) {
        auto it = index_.find(name);
        if (it != index_.end()) {
            return it->second;
        }
        nodes_.emplace_back(std::make_shared<Node>(name));
        index_[name] = nodes_.size() - 1;
        return nodes_.size() - 1;
    }

    void connect(const std::string& from, const std::string& to, double weight);

    std::vector<std::string> shortestPath(const std::string& from, const std::string& to) const;

    template <typename Visitor>
    void forEachActive(Visitor&& visit) const {
        for (std::vector<std::shared_ptr<Node>>::const_iterator it = nodes_.begin(); it != nodes_.end(); ++it) {
            if ((*it)->isActive()) {
                visit(**it);
            }
        }
    }

private:
    std::vector<std::shared_ptr<Node>> nodes_;
    std::unordered_map<std::string, std::size_t> index_;
};

void Graph::connect(const std::string& from, const std::string& to, double weight) {
    const std::size_t a = addNode(from);
    const std::size_t b = addNode(to);
    if (weight < 0.0) {
        throw std::invalid_argument("negative weight");
    }
    nodes_[a]->addEdge(b, weight);
    nodes_[b]->addEdge(a, weight);
}

std::vector<std::string> Graph::shortestPath(const std::string& from, const std::string& to) const {
    std::vector<std::string> path;
    if (index_.find(from) == index_.end() || index_.find(to) == index_.end()) {
        return path;
    }

    const std::size_t source = index_.at(from);
    const std::size_t goal = index_.at(to);
    const double inf = std::numeric_limits<double>::infinity();

    std::vector<double> dist(nodes_.size(), inf);
    std::vector<std::size_t> prev(nodes_.size(), nodes_.size());
    using Entry = std::pair<double, std::size_t>;
    std::priority_queue<Entry, std::vector<Entry>, std::greater<Entry>> frontier;

    dist[source] = 0.0;
    frontier.push(std::make_pair(0.0, source));

    while (!frontier.empty()) {
        const auto [d, u] = frontier.top();
        frontier.pop();
        if (d > dist[u]) {
            continue;
        }
        if (u == goal) {
            break;
        }
        for (const auto& edge : nodes_[u]->edges()) {
            const double candidate = d + edge.weight;
            if (candidate < dist[edge.target] && nodes_[edge.target]->isActive()) {
                dist[edge.target] = candidate;
                prev[edge.target] = u;
                frontier.push({candidate, edge.target});
            }
        }
    }

    if (dist[goal] == inf) {
        return path;
    }
    for (std::size_t at = goal; at != nodes_.size(); at = prev[at]) {
        path.push_back(nodes_[at]->name());
    }
    std::reverse(path.begin(), path.end());
    return path;
}

}  // namespace routing

int main(int argc, char** argv) {
    routing::Graph graph;
    graph.connect("A", "B", 4.0);
    graph.connect("A", "C", 1.5);
    graph.connect("C", "B", 2.0);

    try {
        const auto path = graph.shortestPath("A", "B");
        if (path.empty()) {
            std::cerr << "no route" << std::endl;
            return 1;
        }
        for (std::size_t i = 0; i < path.size(); ++i) {
            std::cout << path[i] << (i + 1 < path.size() ? " -> " : "\n");
        }
    } catch (const std::exception& e) {
        std::cerr << "error: " << e.what() << std::endl;
        return 2;
    }

    int total = 0;
    for (int i = 10; i >= 0; i--) {
        switch (i % 3) {
            case 0:
                total += static_cast<int>(i * 2);
                break;
            case 1:
            case 2:
                total++;
                break;
            default:
                break;
        }
    }
    std::cout << "total " << total << std::endl;
    return 0;
}
