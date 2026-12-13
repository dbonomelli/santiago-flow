import { findShortestPath } from './pathfinder';
import type {
  RouteInfo,
  SantiagoNetwork,
  StationNode,
  TrafficDensity,
} from '../types/transit';

export interface SimulationConfig {
  playing: boolean;
  speedMultiplier: number; // 1, 2, 5
  density: TrafficDensity;
  closedNodeIds: ReadonlySet<string>;
  allowBusBridges: boolean;
}

export interface SimulationStats {
  activeVehicles: number;
  activeCommuters: number;
  reroutedCommuters: number;
  avgNetworkLoad: number;
}

interface PolylineData {
  coords: [number, number][];
  cumDist: number[];
  totalDist: number;
}

interface SimulatedVehicle {
  id: string;
  routeKey: string;
  routeId: string;
  routeShortName: string;
  mode: 'METRO' | 'BUS';
  color: string;
  polyline: PolylineData;
  progress: number; // 0..1
  direction: 1 | -1;
  speedPerSec: number;
  lng: number;
  lat: number;
  halted: boolean;
  routeStations: Array<{ nodeId: string; progress: number }>;
}

interface SimulatedCommuter {
  id: string;
  originId: string;
  destinationId: string;
  pathPolyline: PolylineData;
  pathNodeIds: string[];
  progress: number; // 0..1 along pathPolyline
  speedPerSec: number;
  rerouted: boolean;
  usedBusBridge: boolean;
  lng: number;
  lat: number;
}

function buildPolyline(coords: [number, number][]): PolylineData {
  const cumDist: number[] = [0];
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const dx = coords[i][0] - coords[i - 1][0];
    const dy = coords[i][1] - coords[i - 1][1];
    total += Math.hypot(dx, dy);
    cumDist.push(total);
  }
  return { coords, cumDist, totalDist: total || 1e-6 };
}

function samplePolyline(poly: PolylineData, t: number): [number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  const targetDist = clamped * poly.totalDist;
  const { coords, cumDist } = poly;

  if (coords.length === 0) return [-70.6483, -33.4426];
  if (coords.length === 1 || targetDist <= 0) return coords[0];
  if (targetDist >= poly.totalDist) return coords[coords.length - 1];

  for (let i = 1; i < cumDist.length; i++) {
    if (cumDist[i] >= targetDist) {
      const segLen = cumDist[i] - cumDist[i - 1];
      const frac = segLen > 0 ? (targetDist - cumDist[i - 1]) / segLen : 0;
      const lng = coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * frac;
      const lat = coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * frac;
      return [lng, lat];
    }
  }
  return coords[coords.length - 1];
}

interface RouteShapeEntry {
  polyline: PolylineData;
  stations: Array<{ nodeId: string; progress: number }>;
}

function projectStationToPolylineWithDist(
  poly: PolylineData,
  station: StationNode
): { progress: number; dist: number } {
  let bestDist = Infinity;
  let bestProgress = 0;

  for (let i = 0; i < poly.coords.length; i++) {
    const [lng, lat] = poly.coords[i];
    const d = Math.hypot(lng - station.lng, lat - station.lat);
    if (d < bestDist) {
      bestDist = d;
      bestProgress = poly.cumDist[i] / poly.totalDist;
    }
  }
  return { progress: bestProgress, dist: bestDist };
}

const HIGH_TRAFFIC_OD_PAIRS: Array<[string, string]> = [
  ['L1:SP', 'L1:TOB'],
  ['L1:EC', 'L1:BAQ'],
  ['L2:CAL', 'L5:IRA'],
  ['L1:USACH', 'L1:LL'],
  ['L5:QN', 'L1:TOB'],
  ['L2:PO', 'L1:PV'],
  ['L1:EC', 'L5:IRA'],
  ['L5:SP', 'L1:MM'],
  ['L2:CAL', 'L1:TOB'],
  ['L1:LH', 'L5:PB'],
];

const DENSITY_VEHICLES_PER_ROUTE: Record<TrafficDensity, number> = {
  LOW: 3,
  RUSH_HOUR: 5,
  EXTREME: 8,
};

const DENSITY_COMMUTERS: Record<TrafficDensity, number> = {
  LOW: 50,
  RUSH_HOUR: 75,
  EXTREME: 100,
};

export class TransitSimulator {
  private network: SantiagoNetwork;
  private vehicles: SimulatedVehicle[] = [];
  private commuters: SimulatedCommuter[] = [];
  private passengerLoads = new Map<string, number>();
  private routeShapes = new Map<string, RouteShapeEntry[]>();
  private currentDensity: TrafficDensity = 'RUSH_HOUR';
  private lastClosedSignature = '';
  private lastAllowBusBridges = true;
  private elapsedSec = 0;
  private nodeIds: string[];

  constructor(network: SantiagoNetwork, initialDensity: TrafficDensity = 'RUSH_HOUR') {
    this.network = network;
    this.nodeIds = Object.keys(network.nodes);
    this.currentDensity = initialDensity;

    for (const nodeId of this.nodeIds) {
      this.passengerLoads.set(nodeId, 0.15);
    }

    for (const [routeKey, route] of Object.entries(network.routes)) {
      const validShapes = route.shapes.filter((s) => s && s.length >= 2);
      if (validShapes.length === 0) continue;

      const entries: RouteShapeEntry[] = validShapes.map((shape) => ({
        polyline: buildPolyline(shape),
        stations: [],
      }));

      const routeNodes = Object.values(network.nodes).filter(
        (n) => n.routes.includes(route.id) || n.routes.includes(routeKey)
      );

      for (const node of routeNodes) {
        const projections = entries.map((entry) =>
          projectStationToPolylineWithDist(entry.polyline, node)
        );
        const minDist = Math.min(...projections.map((p) => p.dist));
        const threshold = Math.max(minDist * 1.5, 0.0012);

        for (let sIdx = 0; sIdx < entries.length; sIdx++) {
          if (projections[sIdx].dist <= threshold) {
            entries[sIdx].stations.push({
              nodeId: node.id,
              progress: projections[sIdx].progress,
            });
          }
        }
      }

      for (const entry of entries) {
        entry.stations.sort((a, b) => a.progress - b.progress);
      }

      this.routeShapes.set(routeKey, entries);
    }

    this.spawnVehicles(initialDensity);
    this.spawnCommuters(initialDensity, new Set(), true);
  }

  private spawnVehicles(density: TrafficDensity): void {
    const countPerRoute = DENSITY_VEHICLES_PER_ROUTE[density];
    const nextVehicles: SimulatedVehicle[] = [];

    for (const [routeKey, route] of Object.entries(this.network.routes)) {
      const shapes = this.routeShapes.get(routeKey);
      if (!shapes || shapes.length === 0) continue;
      const baseSpeed = route.mode === 'METRO' ? 0.042 : 0.026;

      for (let i = 0; i < countPerRoute; i++) {
        const shapeEntry = shapes[i % shapes.length];
        const progress = (i + 0.5) / countPerRoute;
        const direction: 1 | -1 = shapes.length > 1 ? 1 : i % 2 === 0 ? 1 : -1;
        const [lng, lat] = samplePolyline(shapeEntry.polyline, progress);

        nextVehicles.push({
          id: `${routeKey}:v${i}`,
          routeKey,
          routeId: route.id,
          routeShortName: route.shortName,
          mode: route.mode,
          color: route.color,
          polyline: shapeEntry.polyline,
          progress,
          direction,
          speedPerSec: baseSpeed * (0.92 + ((i * 17) % 10) * 0.016),
          lng,
          lat,
          halted: false,
          routeStations: shapeEntry.stations,
        });
      }
    }

    this.vehicles = nextVehicles;
  }

  private pickOdPair(index: number): [string, string] {
    if (index < HIGH_TRAFFIC_OD_PAIRS.length * 4) {
      const [o, d] = HIGH_TRAFFIC_OD_PAIRS[index % HIGH_TRAFFIC_OD_PAIRS.length];
      if (this.network.nodes[o] && this.network.nodes[d]) {
        return index % 2 === 0 ? [o, d] : [d, o];
      }
    }
    const metroIds = this.nodeIds.filter((id) => this.network.nodes[id].mode === 'METRO');
    const pool = metroIds.length >= 2 ? metroIds : this.nodeIds;
    const o = pool[(index * 7) % pool.length];
    const d = pool[(index * 13 + 3) % pool.length];
    return o === d ? [pool[0], pool[pool.length - 1]] : [o, d];
  }

  private createCommuter(
    index: number,
    closedNodeIds: ReadonlySet<string>,
    allowBusBridges: boolean,
    initialProgress?: number
  ): SimulatedCommuter | null {
    const [originId, destinationId] = this.pickOdPair(index);
    const res = findShortestPath(this.network, originId, destinationId, {
      closedNodeIds,
      allowBusBridges,
    });
    if (res.status !== 'OK' || res.pathNodes.length < 2) return null;

    const pathCoords: [number, number][] = res.pathNodes.map((n) => [n.lng, n.lat]);
    const poly = buildPolyline(pathCoords);
    const progress = initialProgress ?? ((index * 0.137) % 1);
    const [lng, lat] = samplePolyline(poly, progress);

    return {
      id: `c:${index}`,
      originId,
      destinationId,
      pathPolyline: poly,
      pathNodeIds: res.pathNodes.map((n) => n.id),
      progress,
      speedPerSec: 0.032 + ((index * 11) % 7) * 0.004,
      rerouted: res.reroutedDueToChaos,
      usedBusBridge: res.usedBusBridge,
      lng,
      lat,
    };
  }

  private spawnCommuters(
    density: TrafficDensity,
    closedNodeIds: ReadonlySet<string>,
    allowBusBridges: boolean
  ): void {
    const targetCount = DENSITY_COMMUTERS[density];
    const list: SimulatedCommuter[] = [];
    for (let i = 0; i < targetCount; i++) {
      const c = this.createCommuter(i, closedNodeIds, allowBusBridges);
      if (c) list.push(c);
    }
    this.commuters = list;
  }

  private rerouteCommuters(
    closedNodeIds: ReadonlySet<string>,
    allowBusBridges: boolean
  ): void {
    const existingById = new Map(this.commuters.map((c) => [c.id, c]));
    const updated: SimulatedCommuter[] = [];
    const targetCount = DENSITY_COMMUTERS[this.currentDensity];

    for (let i = 0; i < targetCount; i++) {
      const existing = existingById.get(`c:${i}`);
      const next = this.createCommuter(
        i,
        closedNodeIds,
        allowBusBridges,
        existing ? existing.progress : undefined
      );
      if (next) updated.push(next);
    }
    this.commuters = updated;
  }

  public step(rawDeltaSec: number, config: SimulationConfig): void {
    const closedSignature = Array.from(config.closedNodeIds).sort().join(',');

    if (config.density !== this.currentDensity) {
      this.currentDensity = config.density;
      this.spawnVehicles(config.density);
      this.spawnCommuters(config.density, config.closedNodeIds, config.allowBusBridges);
      this.lastClosedSignature = closedSignature;
      this.lastAllowBusBridges = config.allowBusBridges;
    } else if (
      closedSignature !== this.lastClosedSignature ||
      config.allowBusBridges !== this.lastAllowBusBridges
    ) {
      this.lastClosedSignature = closedSignature;
      this.lastAllowBusBridges = config.allowBusBridges;
      this.rerouteCommuters(config.closedNodeIds, config.allowBusBridges);
    }

    if (!config.playing) return;

    const dt = Math.min(rawDeltaSec, 0.1) * config.speedMultiplier;
    this.elapsedSec += dt;

    // 1. Decay station passengerLoad and pulse closed stations
    const baseFloor =
      config.density === 'EXTREME' ? 0.32 : config.density === 'RUSH_HOUR' ? 0.2 : 0.1;

    for (const nodeId of this.nodeIds) {
      if (config.closedNodeIds.has(nodeId)) {
        const pulse = 0.86 + 0.14 * Math.sin(this.elapsedSec * 5.2);
        this.passengerLoads.set(nodeId, pulse);
      } else {
        const current = this.passengerLoads.get(nodeId) ?? baseFloor;
        const decayed = Math.max(baseFloor, current - 0.24 * dt);
        this.passengerLoads.set(nodeId, decayed);
      }
    }

    // 2. Advance vehicles and spike approaching station loads
    for (const v of this.vehicles) {
      const stepDelta = v.speedPerSec * dt * v.direction;
      let nextProgress = v.progress + stepDelta;
      v.halted = false;

      // Check if vehicle is about to enter a closed station along its route
      for (const st of v.routeStations) {
        if (!config.closedNodeIds.has(st.nodeId)) continue;
        const distBefore = Math.abs(v.progress - st.progress);
        const distAfter = Math.abs(nextProgress - st.progress);
        const crossing =
          (v.direction === 1 && v.progress <= st.progress && nextProgress >= st.progress - 0.03) ||
          (v.direction === -1 && v.progress >= st.progress && nextProgress <= st.progress + 0.03);

        if (crossing || (distAfter < 0.03 && distAfter < distBefore)) {
          // Short-turn away from the closed station
          v.direction = v.direction === 1 ? -1 : 1;
          nextProgress = Math.max(0, Math.min(1, v.progress + v.speedPerSec * dt * v.direction));
          v.halted = true;
          this.passengerLoads.set(st.nodeId, 1.0);
          break;
        }
      }

      if (nextProgress >= 1) {
        nextProgress = 1;
        v.direction = -1;
      } else if (nextProgress <= 0) {
        nextProgress = 0;
        v.direction = 1;
      }

      v.progress = nextProgress;
      const [lng, lat] = samplePolyline(v.polyline, v.progress);
      v.lng = lng;
      v.lat = lat;

      // Spike passenger load at nearby open stations
      for (const st of v.routeStations) {
        if (config.closedNodeIds.has(st.nodeId)) continue;
        const d = Math.abs(v.progress - st.progress);
        if (d < 0.025) {
          const prev = this.passengerLoads.get(st.nodeId) ?? 0.15;
          const spike = Math.min(1.0, Math.max(prev, 0.72 + (1 - d / 0.025) * 0.28));
          this.passengerLoads.set(st.nodeId, spike);
        }
      }
    }

    // 3. Advance commuter agents along their computed routes
    for (const c of this.commuters) {
      c.progress += c.speedPerSec * dt;
      if (c.progress >= 1) {
        c.progress = c.progress % 1;
      }
      const [lng, lat] = samplePolyline(c.pathPolyline, c.progress);
      c.lng = lng;
      c.lat = lat;
    }
  }

  public getPassengerLoad(nodeId: string): number {
    return this.passengerLoads.get(nodeId) ?? 0.15;
  }

  public buildStationsGeoJSON(
    closedNodeIds: ReadonlySet<string>,
    originId: string,
    destinationId: string
  ): GeoJSON.FeatureCollection<GeoJSON.Point> {
    const features: GeoJSON.Feature<GeoJSON.Point>[] = [];

    for (const node of Object.values(this.network.nodes)) {
      const routeId = node.routes[0];
      const route: RouteInfo | undefined =
        this.network.routes[routeId] ??
        Object.values(this.network.routes).find((r) => r.id === routeId);
      const isClosed = closedNodeIds.has(node.id);
      const isOrigin = node.id === originId;
      const isDestination = node.id === destinationId;
      const load = this.passengerLoads.get(node.id) ?? 0.15;

      features.push({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [node.lng, node.lat],
        },
        properties: {
          id: node.id,
          name: node.name,
          mode: node.mode,
          routeId: route?.shortName ?? routeId,
          color: route?.color ?? '#38BDF8',
          isTransferHub: node.isTransferHub,
          isClosed,
          isOrigin,
          isDestination,
          passengerLoad: Number(load.toFixed(3)),
        },
      });
    }

    return { type: 'FeatureCollection', features };
  }

  public buildVehiclesGeoJSON(): GeoJSON.FeatureCollection<GeoJSON.Point> {
    return {
      type: 'FeatureCollection',
      features: this.vehicles.map((v) => ({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [v.lng, v.lat],
        },
        properties: {
          id: v.id,
          routeId: v.routeShortName,
          mode: v.mode,
          color: v.color,
          halted: v.halted,
        },
      })),
    };
  }

  public buildCommutersGeoJSON(): GeoJSON.FeatureCollection<GeoJSON.Point> {
    return {
      type: 'FeatureCollection',
      features: this.commuters.map((c) => ({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [c.lng, c.lat],
        },
        properties: {
          id: c.id,
          rerouted: c.rerouted,
          usedBusBridge: c.usedBusBridge,
        },
      })),
    };
  }

  public getStats(): SimulationStats {
    let totalLoad = 0;
    for (const val of this.passengerLoads.values()) {
      totalLoad += val;
    }
    const reroutedCommuters = this.commuters.filter((c) => c.rerouted).length;

    return {
      activeVehicles: this.vehicles.length,
      activeCommuters: this.commuters.length,
      reroutedCommuters,
      avgNetworkLoad: this.nodeIds.length > 0 ? totalLoad / this.nodeIds.length : 0,
    };
  }
}
