// Minimum-cost maximum flow by successive shortest paths: repeatedly send flow along the cheapest
// remaining path. Costs must start non-negative (integers keep the arithmetic exact).
// The plain version: the optimiser uses a shortened copy for its own graph, and the tests hold it against this one.

export interface Edge { to: number; cap: number; cost: number }

export interface Graph {
  /** Edges are stored in pairs: edge i and its reverse i ^ 1 (used to undo an earlier choice). */
  edges: Edge[];
  /** Edge indexes leaving each node. */
  out: number[][];
}

export function createGraph(nodes: number): Graph {
  return { edges: [], out: Array.from({ length: nodes }, () => []) };
}

/** Returns the edge index; after solving, `edges[index ^ 1].cap` is the flow it carries. */
export function addEdge(g: Graph, from: number, to: number, cap: number, cost: number): number {
  const index = g.edges.length;
  g.edges.push({ to, cap, cost }, { to: from, cap: 0, cost: -cost });
  g.out[from].push(index);
  g.out[to].push(index + 1);
  return index;
}

export function minCostFlow(g: Graph, source: number, sink: number): { flow: number; cost: number } {
  const n = g.out.length;
  // Potentials make every residual cost non-negative, so Dijkstra works despite reverse edges.
  const potential = new Array<number>(n).fill(0);
  let flow = 0;
  let cost = 0;
  for (;;) {
    const dist = new Array<number>(n).fill(Infinity);
    const via = new Array<number>(n).fill(-1);
    const done = new Array<boolean>(n).fill(false);
    dist[source] = 0;
    // Array-based Dijkstra: the graphs here have about a hundred nodes.
    for (;;) {
      let u = -1;
      for (let v = 0; v < n; v++) if (!done[v] && dist[v] < Infinity && (u < 0 || dist[v] < dist[u])) u = v;
      if (u < 0) break;
      done[u] = true;
      for (const i of g.out[u]) {
        const e = g.edges[i];
        if (e.cap === 0) continue;
        const d = dist[u] + e.cost + potential[u] - potential[e.to];
        if (d < dist[e.to]) {
          dist[e.to] = d;
          via[e.to] = i;
        }
      }
    }
    if (dist[sink] === Infinity) return { flow, cost };
    for (let v = 0; v < n; v++) if (dist[v] < Infinity) potential[v] += dist[v];

    let amount = Infinity;
    for (let v = sink; v !== source; v = g.edges[via[v] ^ 1].to) amount = Math.min(amount, g.edges[via[v]].cap);
    for (let v = sink; v !== source; v = g.edges[via[v] ^ 1].to) {
      g.edges[via[v]].cap -= amount;
      g.edges[via[v] ^ 1].cap += amount;
      cost += amount * g.edges[via[v]].cost;
    }
    flow += amount;
  }
}
