export type TransitMode = 'METRO' | 'BUS';

export interface RouteInfo {
  id: string;
  shortName: string;
  longName: string;
  mode: TransitMode;
  color: string;
  shapes: [number, number][][]; // [lng, lat][] per direction
}

export interface StationNode {
  id: string;
  name: string;
  lat: number;
  lng: number;
  mode: TransitMode;
  routes: string[];
  isTransferHub: boolean;
}

export interface NetworkEdge {
  id: string;
  source: string;
  target: string;
  routeId: string;
  type: 'TRANSIT' | 'TRANSFER';
  travelTimeSec: number;
}

export interface SantiagoNetwork {
  metadata: {
    generatedAt: string;
    source: 'DTPM_GTFS' | 'SYNTHETIC_FALLBACK';
    stationCount: number;
    edgeCount: number;
    routeCount: number;
  };
  routes: Record<string, RouteInfo>;
  nodes: Record<string, StationNode>;
  edges: NetworkEdge[];
}

export type PathResultStatus = 'OK' | 'STATION_CLOSED' | 'NO_ROUTE' | 'INVALID_STATION';

export interface RouteStep {
  type: 'TRANSIT' | 'TRANSFER';
  routeId: string;
  routeShortName: string;
  mode: TransitMode | 'TRANSFER';
  color: string;
  fromStation: StationNode;
  toStation: StationNode;
  stopsCount: number;
  durationSec: number;
}

export interface PathResult {
  status: PathResultStatus;
  pathNodes: StationNode[];
  pathEdges: NetworkEdge[];
  totalTimeSeconds: number;
  transfersCount: number;
  reroutedDueToChaos: boolean;
  usedBusBridge: boolean;
  steps: RouteStep[];
  computeTimeMs: number;
}

export type TrafficDensity = 'LOW' | 'RUSH_HOUR' | 'EXTREME';

export interface ChaosIncident {
  id: string;
  timestamp: number;
  stationId: string;
  stationName: string;
  action: 'CLOSED' | 'RESTORED';
  source: 'MANUAL' | 'RANDOM' | 'AUTO_CHAOS';
}
