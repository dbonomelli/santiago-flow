import type {
  NetworkEdge,
  PathResult,
  RouteInfo,
  RouteStep,
  SantiagoNetwork,
  StationNode,
} from '../types/transit';

export interface PathfinderOptions {
  closedNodeIds?: ReadonlySet<string>;
  allowBusBridges?: boolean;
}

interface HeapItem {
  nodeId: string;
  dist: number;
}

class MinHeap {
  private items: HeapItem[] = [];

  get size(): number {
    return this.items.length;
  }

  push(item: HeapItem): void {
    this.items.push(item);
    this.bubbleUp(this.items.length - 1);
  }

  pop(): HeapItem | undefined {
    if (this.items.length === 0) return undefined;
    const min = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      this.bubbleDown(0);
    }
    return min;
  }

  private bubbleUp(index: number): void {
    let idx = index;
    while (idx > 0) {
      const parentIdx = Math.floor((idx - 1) / 2);
      if (this.items[parentIdx].dist <= this.items[idx].dist) break;
      [this.items[parentIdx], this.items[idx]] = [this.items[idx], this.items[parentIdx]];
      idx = parentIdx;
    }
  }

  private bubbleDown(index: number): void {
    let idx = index;
    const len = this.items.length;
    while (true) {
      const left = 2 * idx + 1;
      const right = 2 * idx + 2;
      let smallest = idx;

      if (left < len && this.items[left].dist < this.items[smallest].dist) {
        smallest = left;
      }
      if (right < len && this.items[right].dist < this.items[smallest].dist) {
        smallest = right;
      }
      if (smallest === idx) break;
      [this.items[idx], this.items[smallest]] = [this.items[smallest], this.items[idx]];
      idx = smallest;
    }
  }
}

export interface CompiledGraph {
  adjacency: Map<string, NetworkEdge[]>;
  routeById: Map<string, RouteInfo>;
}

const graphCache = new WeakMap<SantiagoNetwork, CompiledGraph>();

export function getCompiledGraph(network: SantiagoNetwork): CompiledGraph {
  const cached = graphCache.get(network);
  if (cached) return cached;

  const routeById = new Map<string, RouteInfo>();
  for (const [key, route] of Object.entries(network.routes)) {
    routeById.set(key, route);
    routeById.set(route.id, route);
  }

  const adjacency = new Map<string, NetworkEdge[]>();
  for (const nodeId of Object.keys(network.nodes)) {
    adjacency.set(nodeId, []);
  }
  for (const edge of network.edges) {
    let list = adjacency.get(edge.source);
    if (!list) {
      list = [];
      adjacency.set(edge.source, list);
    }
    list.push(edge);
  }

  const compiled: CompiledGraph = { adjacency, routeById };
  graphCache.set(network, compiled);
  return compiled;
}

interface RawDijkstraResult {
  found: boolean;
  pathNodeIds: string[];
  pathEdges: NetworkEdge[];
  totalTimeSeconds: number;
}

function runDijkstra(
  network: SantiagoNetwork,
  compiled: CompiledGraph,
  originId: string,
  destinationId: string,
  closedNodeIds: ReadonlySet<string>,
  allowBusBridges: boolean
): RawDijkstraResult {
  if (originId === destinationId) {
    return {
      found: true,
      pathNodeIds: [originId],
      pathEdges: [],
      totalTimeSeconds: 0,
    };
  }

  const dist = new Map<string, number>();
  const prevNode = new Map<string, string>();
  const prevEdge = new Map<string, NetworkEdge>();
  const visited = new Set<string>();
  const heap = new MinHeap();

  dist.set(originId, 0);
  heap.push({ nodeId: originId, dist: 0 });

  while (heap.size > 0) {
    const current = heap.pop()!;
    if (visited.has(current.nodeId)) continue;
    visited.add(current.nodeId);

    if (current.nodeId === destinationId) break;

    const outgoing = compiled.adjacency.get(current.nodeId);
    if (!outgoing) continue;

    for (const edge of outgoing) {
      const targetId = edge.target;
      if (visited.has(targetId)) continue;
      if (closedNodeIds.has(targetId)) continue;

      if (!allowBusBridges) {
        const edgeRoute = compiled.routeById.get(edge.routeId);
        if (edgeRoute?.mode === 'BUS') continue;
        const targetNode = network.nodes[targetId];
        if (targetNode?.mode === 'BUS' && targetId !== destinationId) continue;
      }

      const nextDist = current.dist + edge.travelTimeSec;
      const knownDist = dist.get(targetId);
      if (knownDist === undefined || nextDist < knownDist) {
        dist.set(targetId, nextDist);
        prevNode.set(targetId, current.nodeId);
        prevEdge.set(targetId, edge);
        heap.push({ nodeId: targetId, dist: nextDist });
      }
    }
  }

  const finalDist = dist.get(destinationId);
  if (finalDist === undefined) {
    return {
      found: false,
      pathNodeIds: [],
      pathEdges: [],
      totalTimeSeconds: 0,
    };
  }

  const pathNodeIds: string[] = [];
  const pathEdges: NetworkEdge[] = [];
  let cursor: string | undefined = destinationId;

  while (cursor !== undefined) {
    pathNodeIds.push(cursor);
    const incoming = prevEdge.get(cursor);
    if (incoming) {
      pathEdges.push(incoming);
    }
    cursor = prevNode.get(cursor);
  }

  pathNodeIds.reverse();
  pathEdges.reverse();

  return {
    found: true,
    pathNodeIds,
    pathEdges,
    totalTimeSeconds: finalDist,
  };
}

function buildRouteSteps(
  network: SantiagoNetwork,
  compiled: CompiledGraph,
  pathEdges: NetworkEdge[]
): RouteStep[] {
  const steps: RouteStep[] = [];

  for (const edge of pathEdges) {
    const fromStation = network.nodes[edge.source];
    const toStation = network.nodes[edge.target];
    if (!fromStation || !toStation) continue;

    if (edge.type === 'TRANSFER') {
      steps.push({
        type: 'TRANSFER',
        routeId: 'TRANSFER',
        routeShortName: 'Transfer',
        mode: 'TRANSFER',
        color: '#94A3B8',
        fromStation,
        toStation,
        stopsCount: 0,
        durationSec: edge.travelTimeSec,
      });
      continue;
    }

    const route = compiled.routeById.get(edge.routeId);
    const lastStep = steps[steps.length - 1];

    if (lastStep && lastStep.type === 'TRANSIT' && lastStep.routeId === edge.routeId) {
      lastStep.toStation = toStation;
      lastStep.stopsCount += 1;
      lastStep.durationSec += edge.travelTimeSec;
    } else {
      steps.push({
        type: 'TRANSIT',
        routeId: edge.routeId,
        routeShortName: route?.shortName ?? edge.routeId,
        mode: route?.mode ?? fromStation.mode,
        color: route?.color ?? '#38BDF8',
        fromStation,
        toStation,
        stopsCount: 1,
        durationSec: edge.travelTimeSec,
      });
    }
  }

  return steps;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

export function findShortestPath(
  network: SantiagoNetwork,
  originId: string,
  destinationId: string,
  options: PathfinderOptions = {}
): PathResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const closedNodeIds = options.closedNodeIds ?? EMPTY_SET;
  const allowBusBridges = options.allowBusBridges ?? true;

  const emptyResult = (status: PathResult['status']): PathResult => ({
    status,
    pathNodes: [],
    pathEdges: [],
    totalTimeSeconds: 0,
    transfersCount: 0,
    reroutedDueToChaos: false,
    usedBusBridge: false,
    steps: [],
    computeTimeMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
  });

  if (!network.nodes[originId] || !network.nodes[destinationId]) {
    return emptyResult('INVALID_STATION');
  }

  if (closedNodeIds.has(originId) || closedNodeIds.has(destinationId)) {
    return emptyResult('STATION_CLOSED');
  }

  const compiled = getCompiledGraph(network);
  const result = runDijkstra(
    network,
    compiled,
    originId,
    destinationId,
    closedNodeIds,
    allowBusBridges
  );

  if (!result.found) {
    return emptyResult('NO_ROUTE');
  }

  let reroutedDueToChaos = false;
  if (closedNodeIds.size > 0) {
    const baseline = runDijkstra(
      network,
      compiled,
      originId,
      destinationId,
      EMPTY_SET,
      allowBusBridges
    );
    if (baseline.found) {
      const samePath =
        baseline.pathNodeIds.length === result.pathNodeIds.length &&
        baseline.pathNodeIds.every((id, idx) => id === result.pathNodeIds[idx]);
      reroutedDueToChaos = !samePath || result.totalTimeSeconds > baseline.totalTimeSeconds;
    }
  }

  const pathNodes: StationNode[] = result.pathNodeIds.map((id) => network.nodes[id]);
  const transfersCount = result.pathEdges.filter((e) => e.type === 'TRANSFER').length;
  const usedBusBridge =
    result.pathEdges.some((e) => compiled.routeById.get(e.routeId)?.mode === 'BUS') ||
    pathNodes.some((n) => n.mode === 'BUS');
  const steps = buildRouteSteps(network, compiled, result.pathEdges);
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    status: 'OK',
    pathNodes,
    pathEdges: result.pathEdges,
    totalTimeSeconds: result.totalTimeSeconds,
    transfersCount,
    reroutedDueToChaos,
    usedBusBridge,
    steps,
    computeTimeMs: t1 - t0,
  };
}
