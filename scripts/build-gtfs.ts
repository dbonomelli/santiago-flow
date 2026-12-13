import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

// ============================================================================
// Types matching public/data/santiago-network.json
// ============================================================================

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

// ============================================================================
// Configuration
// ============================================================================

const RAW_GTFS_DIR = path.resolve(process.cwd(), 'raw-gtfs');
const OUTPUT_FILE = path.resolve(process.cwd(), 'public/data/santiago-network.json');

// Target Metro lines + high-capacity trunk bus corridors acting as Metro bridges
const TARGET_METRO_IDS = new Set(['L1', 'L2', 'L3', 'L4', 'L4A', 'L5', 'L6']);
const TARGET_BUS_SHORT_NAMES = new Set(['506', '210', '401', '405', '507', '106', '201']);

const METRO_COLORS: Record<string, string> = {
  L1: '#E1251B',  // Red
  L2: '#F59E0B',  // Yellow
  L3: '#92400E',  // Brown
  L4: '#1D4ED8',  // Blue
  L4A: '#1D4ED8', // Blue
  L5: '#15803D',  // Green
  L6: '#EC4899',  // Pink
};

const DEFAULT_BUS_COLOR = '#94A3B8'; // Neutral slate for surface bus corridors
const TRANSFER_PENALTY_SEC = 180;    // 3 mins platform transfer
const BUS_METRO_WALK_SEC = 210;      // 3.5 mins surface-to-station walk

// ============================================================================
// CSV / GTFS Parsing Helpers
// ============================================================================

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

async function streamGtfsTable(
  filePath: string,
  onRow: (row: Record<string, string>) => void
): Promise<void> {
  const fileStream = fs.createReadStream(filePath, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

  let headers: string[] | null = null;

  for await (const rawLine of rl) {
    const line = rawLine.replace(/^\uFEFF/, ''); // Strip UTF-8 BOM
    if (!line.trim()) continue;

    if (!headers) {
      headers = parseCsvLine(line);
      continue;
    }

    const values = parseCsvLine(line);
    const record: Record<string, string> = {};
    for (let i = 0; i < headers.length; i++) {
      record[headers[i]] = values[i] ?? '';
    }
    onRow(record);
  }
}

function gtfsTimeToSeconds(timeStr: string): number {
  const parts = timeStr.split(':').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return 0;
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function normalizeStationName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Remove accents
    .replace(/\(m\)|metro|estacion|est\./g, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// ============================================================================
// Main GTFS Ingestion Pipeline
// ============================================================================

async function buildFromGtfs(): Promise<SantiagoNetwork> {
  console.log('1/5 Reading routes.txt...');
  const selectedRoutes = new Map<string, RouteInfo>();

  await streamGtfsTable(path.join(RAW_GTFS_DIR, 'routes.txt'), (row) => {
    const routeId = row.route_id;
    const shortName = (row.route_short_name || routeId).toUpperCase();
    const routeType = row.route_type; // '1' = Subway/Metro, '3' = Bus

    const isMetro =
      routeType === '1' ||
      TARGET_METRO_IDS.has(routeId.toUpperCase()) ||
      TARGET_METRO_IDS.has(shortName);

    const isTargetBus = !isMetro && TARGET_BUS_SHORT_NAMES.has(shortName);

    if (isMetro || isTargetBus) {
      const canonicalKey = isMetro ? shortName : routeId;
      const color = isMetro
        ? METRO_COLORS[shortName] || (row.route_color ? `#${row.route_color}` : '#E1251B')
        : row.route_color
          ? `#${row.route_color}`
          : DEFAULT_BUS_COLOR;

      selectedRoutes.set(routeId, {
        id: canonicalKey,
        shortName,
        longName: row.route_long_name || shortName,
        mode: isMetro ? 'METRO' : 'BUS',
        color,
        shapes: [],
      });
    }
  });

  console.log(`   Found ${selectedRoutes.size} matching routes.`);

  console.log('2/5 Reading trips.txt...');
  const tripsById = new Map<
    string,
    { routeId: string; directionId: string; shapeId: string }
  >();

  await streamGtfsTable(path.join(RAW_GTFS_DIR, 'trips.txt'), (row) => {
    if (selectedRoutes.has(row.route_id)) {
      tripsById.set(row.trip_id, {
        routeId: row.route_id,
        directionId: row.direction_id || '0',
        shapeId: row.shape_id || '',
      });
    }
  });

  console.log(`   Matched ${tripsById.size} trips.`);

  console.log('3/5 Streaming stop_times.txt (filtering relevant trips)...');
  interface StopTimeEntry {
    stopId: string;
    sequence: number;
    arrivalSec: number;
    departureSec: number;
  }
  const tripStopTimes = new Map<string, StopTimeEntry[]>();

  await streamGtfsTable(path.join(RAW_GTFS_DIR, 'stop_times.txt'), (row) => {
    if (!tripsById.has(row.trip_id)) return;

    let list = tripStopTimes.get(row.trip_id);
    if (!list) {
      list = [];
      tripStopTimes.set(row.trip_id, list);
    }

    list.push({
      stopId: row.stop_id,
      sequence: Number(row.stop_sequence),
      arrivalSec: gtfsTimeToSeconds(row.arrival_time),
      departureSec: gtfsTimeToSeconds(row.departure_time),
    });
  });

  // Pick the longest canonical trip per (routeId + directionId) for full line coverage
  const canonicalTrips = new Map<string, string>();
  for (const [tripId, meta] of tripsById.entries()) {
    const stops = tripStopTimes.get(tripId);
    if (!stops || stops.length < 2) continue;

    const dirKey = `${meta.routeId}:${meta.directionId}`;
    const existingTripId = canonicalTrips.get(dirKey);
    if (!existingTripId || stops.length > (tripStopTimes.get(existingTripId)?.length ?? 0)) {
      canonicalTrips.set(dirKey, tripId);
    }
  }

  console.log(`   Selected ${canonicalTrips.size} canonical directional trips.`);

  const usedStopIds = new Set<string>();
  const usedShapeIds = new Set<string>();

  for (const tripId of canonicalTrips.values()) {
    const meta = tripsById.get(tripId)!;
    if (meta.shapeId) usedShapeIds.add(meta.shapeId);
    for (const st of tripStopTimes.get(tripId)!) {
      usedStopIds.add(st.stopId);
    }
  }

  console.log('4/5 Reading stops.txt and shapes.txt...');
  const rawStops = new Map<
    string,
    { id: string; name: string; lat: number; lng: number }
  >();

  await streamGtfsTable(path.join(RAW_GTFS_DIR, 'stops.txt'), (row) => {
    if (usedStopIds.has(row.stop_id)) {
      rawStops.set(row.stop_id, {
        id: row.stop_id,
        name: row.stop_name,
        lat: Number(row.stop_lat),
        lng: Number(row.stop_lon),
      });
    }
  });

  const rawShapes = new Map<string, { seq: number; coord: [number, number] }[]>();
  const shapesPath = path.join(RAW_GTFS_DIR, 'shapes.txt');
  if (fs.existsSync(shapesPath)) {
    await streamGtfsTable(shapesPath, (row) => {
      if (!usedShapeIds.has(row.shape_id)) return;
      let pts = rawShapes.get(row.shape_id);
      if (!pts) {
        pts = [];
        rawShapes.set(row.shape_id, pts);
      }
      pts.push({
        seq: Number(row.shape_pt_sequence),
        coord: [Number(row.shape_pt_lon), Number(row.shape_pt_lat)],
      });
    });
  }

  console.log('5/5 Building graph nodes, transit edges, and transfer hubs...');
  const routesRecord: Record<string, RouteInfo> = {};
  const nodesRecord: Record<string, StationNode> = {};
  const edges: NetworkEdge[] = [];
  const edgeDedupe = new Set<string>();

  for (const tripId of canonicalTrips.values()) {
    const meta = tripsById.get(tripId)!;
    const route = selectedRoutes.get(meta.routeId)!;
    routesRecord[route.id] = route;

    if (meta.shapeId && rawShapes.has(meta.shapeId)) {
      const sortedCoords = rawShapes
        .get(meta.shapeId)!
        .sort((a, b) => a.seq - b.seq)
        .map((p) => p.coord);
      if (sortedCoords.length > 1) {
        route.shapes.push(sortedCoords);
      }
    }

    const orderedStops = [...tripStopTimes.get(tripId)!].sort(
      (a, b) => a.sequence - b.sequence
    );

    for (const st of orderedStops) {
      const stopInfo = rawStops.get(st.stopId);
      if (!stopInfo) continue;

      const nodeId = `${route.id}:${stopInfo.id}`;
      if (!nodesRecord[nodeId]) {
        nodesRecord[nodeId] = {
          id: nodeId,
          name: stopInfo.name,
          lat: stopInfo.lat,
          lng: stopInfo.lng,
          mode: route.mode,
          routes: [route.id],
          isTransferHub: false,
        };
      } else if (!nodesRecord[nodeId].routes.includes(route.id)) {
        nodesRecord[nodeId].routes.push(route.id);
      }
    }

    for (let i = 0; i < orderedStops.length - 1; i++) {
      const curr = orderedStops[i];
      const next = orderedStops[i + 1];
      if (!rawStops.has(curr.stopId) || !rawStops.has(next.stopId)) continue;

      const sourceId = `${route.id}:${curr.stopId}`;
      const targetId = `${route.id}:${next.stopId}`;
      const edgeKey = `${sourceId}->${targetId}:${route.id}`;

      if (!edgeDedupe.has(edgeKey)) {
        edgeDedupe.add(edgeKey);
        const deltaSec = next.arrivalSec - curr.departureSec;
        const travelTimeSec = deltaSec > 15 && deltaSec < 1800 ? deltaSec : 110;

        edges.push({
          id: edgeKey,
          source: sourceId,
          target: targetId,
          routeId: route.id,
          type: 'TRANSIT',
          travelTimeSec,
        });
      }
    }

    if (route.shapes.length === 0) {
      const fallbackCoords: [number, number][] = orderedStops
        .map((st) => rawStops.get(st.stopId))
        .filter((s): s is NonNullable<typeof s> => Boolean(s))
        .map((s) => [s.lng, s.lat]);
      if (fallbackCoords.length > 1) {
        route.shapes.push(fallbackCoords);
      }
    }
  }

  const allNodes = Object.values(nodesRecord);
  for (let i = 0; i < allNodes.length; i++) {
    for (let j = i + 1; j < allNodes.length; j++) {
      const a = allNodes[i];
      const b = allNodes[j];
      if (a.routes[0] === b.routes[0]) continue;

      const distMeters = haversineMeters(a.lat, a.lng, b.lat, b.lng);
      const sameMetroName =
        a.mode === 'METRO' &&
        b.mode === 'METRO' &&
        normalizeStationName(a.name) === normalizeStationName(b.name) &&
        distMeters < 400;

      const busToMetroBridge = a.mode !== b.mode && distMeters <= 220;

      if (sameMetroName || busToMetroBridge) {
        if (sameMetroName) {
          a.isTransferHub = true;
          b.isTransferHub = true;
        }
        const penalty = sameMetroName ? TRANSFER_PENALTY_SEC : BUS_METRO_WALK_SEC;

        edges.push(
          {
            id: `transfer:${a.id}->${b.id}`,
            source: a.id,
            target: b.id,
            routeId: 'TRANSFER',
            type: 'TRANSFER',
            travelTimeSec: penalty,
          },
          {
            id: `transfer:${b.id}->${a.id}`,
            source: b.id,
            target: a.id,
            routeId: 'TRANSFER',
            type: 'TRANSFER',
            travelTimeSec: penalty,
          }
        );
      }
    }
  }

  return {
    metadata: {
      generatedAt: new Date().toISOString(),
      source: 'DTPM_GTFS',
      stationCount: Object.keys(nodesRecord).length,
      edgeCount: edges.length,
      routeCount: Object.keys(routesRecord).length,
    },
    routes: routesRecord,
    nodes: nodesRecord,
    edges,
  };
}

// ============================================================================
// Synthetic Fallback Generator (when raw-gtfs/ is not present)
// ============================================================================

function buildSyntheticSantiagoFallback(): SantiagoNetwork {
  console.warn(
    '⚠️  raw-gtfs/ directory not found. Generating realistic Santiago core network fallback...'
  );

  const routes: Record<string, RouteInfo> = {
    L1: { id: 'L1', shortName: 'L1', longName: 'Línea 1 (San Pablo - Los Dominicos)', mode: 'METRO', color: '#E1251B', shapes: [] },
    L2: { id: 'L2', shortName: 'L2', longName: 'Línea 2 (Vespucio Norte - Hospital El Pino)', mode: 'METRO', color: '#F59E0B', shapes: [] },
    L3: { id: 'L3', shortName: 'L3', longName: 'Línea 3 (Plaza Quilicura - Fernando Castillo Velasco)', mode: 'METRO', color: '#92400E', shapes: [] },
    L4: { id: 'L4', shortName: 'L4', longName: 'Línea 4 (Tobalaba - Plaza de Puente Alto)', mode: 'METRO', color: '#1D4ED8', shapes: [] },
    L5: { id: 'L5', shortName: 'L5', longName: 'Línea 5 (Plaza de Maipú - Vicente Valdés)', mode: 'METRO', color: '#15803D', shapes: [] },
    L6: { id: 'L6', shortName: 'L6', longName: 'Línea 6 (Cerrillos - Los Leones)', mode: 'METRO', color: '#EC4899', shapes: [] },
    B506: { id: '506', shortName: '506', longName: 'Bus 506 (Corredor Alameda / Grecia)', mode: 'BUS', color: '#94A3B8', shapes: [] },
  };

  const stations: Array<{ id: string; name: string; lat: number; lng: number; route: string; hub?: boolean }> = [
    // Línea 1 Core
    { id: 'L1:SP', name: 'San Pablo', lat: -33.4453, lng: -70.7231, route: 'L1', hub: true },
    { id: 'L1:USACH', name: 'Universidad de Santiago', lat: -33.4519, lng: -70.6861, route: 'L1' },
    { id: 'L1:EC', name: 'Estación Central', lat: -33.4513, lng: -70.6788, route: 'L1' },
    { id: 'L1:LH', name: 'Los Héroes', lat: -33.4463, lng: -70.6606, route: 'L1', hub: true },
    { id: 'L1:LM', name: 'La Moneda', lat: -33.4449, lng: -70.6536, route: 'L1' },
    { id: 'L1:UCH', name: 'Universidad de Chile', lat: -33.4426, lng: -70.6483, route: 'L1' },
    { id: 'L1:SL', name: 'Santa Lucía', lat: -33.4419, lng: -70.6448, route: 'L1' },
    { id: 'L1:UC', name: 'Universidad Católica', lat: -33.4404, lng: -70.6398, route: 'L1' },
    { id: 'L1:BAQ', name: 'Baquedano', lat: -33.4373, lng: -70.6344, route: 'L1', hub: true },
    { id: 'L1:SAL', name: 'Salvador', lat: -33.4335, lng: -70.6258, route: 'L1' },
    { id: 'L1:MM', name: 'Manuel Montt', lat: -33.4285, lng: -70.6186, route: 'L1' },
    { id: 'L1:PV', name: 'Pedro de Valdivia', lat: -33.4249, lng: -70.6136, route: 'L1' },
    { id: 'L1:LL', name: 'Los Leones', lat: -33.4215, lng: -70.6094, route: 'L1' },
    { id: 'L1:TOB', name: 'Tobalaba', lat: -33.4184, lng: -70.6016, route: 'L1' },

    // Línea 2 Core
    { id: 'L2:CAL', name: 'Puente Cal y Canto', lat: -33.4331, lng: -70.6542, route: 'L2' },
    { id: 'L2:SA', name: 'Santa Ana', lat: -33.4383, lng: -70.6597, route: 'L2', hub: true },
    { id: 'L2:LH', name: 'Los Héroes', lat: -33.4465, lng: -70.6608, route: 'L2', hub: true },
    { id: 'L2:TOES', name: 'Toesca', lat: -33.4533, lng: -70.6625, route: 'L2' },
    { id: 'L2:PO', name: 'Parque O’Higgins', lat: -33.4614, lng: -70.6644, route: 'L2' },

    // Línea 5 Core
    { id: 'L5:SP', name: 'San Pablo', lat: -33.4455, lng: -70.7233, route: 'L5', hub: true },
    { id: 'L5:QN', name: 'Quinta Normal', lat: -33.4414, lng: -70.6808, route: 'L5' },
    { id: 'L5:CUM', name: 'Cumming', lat: -33.4396, lng: -70.6687, route: 'L5' },
    { id: 'L5:SA', name: 'Santa Ana', lat: -33.4381, lng: -70.6595, route: 'L5', hub: true },
    { id: 'L5:PA', name: 'Plaza de Armas', lat: -33.4375, lng: -70.6504, route: 'L5' },
    { id: 'L5:BA', name: 'Bellas Artes', lat: -33.4368, lng: -70.6422, route: 'L5' },
    { id: 'L5:BAQ', name: 'Baquedano', lat: -33.4375, lng: -70.6346, route: 'L5', hub: true },
    { id: 'L5:PB', name: 'Parque Bustamante', lat: -33.4426, lng: -70.6317, route: 'L5' },
    { id: 'L5:SI', name: 'Santa Isabel', lat: -33.4475, lng: -70.6305, route: 'L5' },
    { id: 'L5:IRA', name: 'Irarrázaval', lat: -33.4531, lng: -70.6285, route: 'L5' },

    // Línea 3 Core (Brown)
    { id: 'L3:CAL', name: 'Puente Cal y Canto', lat: -33.4333, lng: -70.6540, route: 'L3', hub: true },
    { id: 'L3:PA', name: 'Plaza de Armas', lat: -33.4377, lng: -70.6502, route: 'L3', hub: true },
    { id: 'L3:UCH', name: 'Universidad de Chile', lat: -33.4428, lng: -70.6481, route: 'L3', hub: true },
    { id: 'L3:PAL', name: 'Parque Almagro', lat: -33.4525, lng: -70.6507, route: 'L3' },
    { id: 'L3:MAT', name: 'Matta', lat: -33.4590, lng: -70.6373, route: 'L3' },
    { id: 'L3:IRA', name: 'Irarrázaval', lat: -33.4533, lng: -70.6283, route: 'L3', hub: true },
    { id: 'L3:MEY', name: 'Monseñor Eyzaguirre', lat: -33.4535, lng: -70.6164, route: 'L3' },
    { id: 'L3:NUN', name: 'Ñuñoa', lat: -33.4543, lng: -70.6054, route: 'L3', hub: true },

    // Línea 4 Core (Blue)
    { id: 'L4:TOB', name: 'Tobalaba', lat: -33.4186, lng: -70.6014, route: 'L4', hub: true },
    { id: 'L4:CC', name: 'Cristóbal Colón', lat: -33.4265, lng: -70.5912, route: 'L4' },
    { id: 'L4:FB', name: 'Francisco Bilbao', lat: -33.4322, lng: -70.5844, route: 'L4' },
    { id: 'L4:PG', name: 'Príncipe de Gales', lat: -33.4396, lng: -70.5784, route: 'L4' },
    { id: 'L4:SB', name: 'Simón Bolívar', lat: -33.4465, lng: -70.5742, route: 'L4' },
    { id: 'L4:PE', name: 'Plaza Egaña', lat: -33.4525, lng: -70.5711, route: 'L4' },

    // Línea 6 Core (Pink)
    { id: 'L6:CER', name: 'Cerrillos', lat: -33.4832, lng: -70.6956, route: 'L6' },
    { id: 'L6:LV', name: 'Lo Valledor', lat: -33.4782, lng: -70.6808, route: 'L6' },
    { id: 'L6:FRA', name: 'Franklin', lat: -33.4733, lng: -70.6494, route: 'L6' },
    { id: 'L6:NUB', name: 'Ñuble', lat: -33.4673, lng: -70.6299, route: 'L6' },
    { id: 'L6:EN', name: 'Estadio Nacional', lat: -33.4631, lng: -70.6126, route: 'L6' },
    { id: 'L6:NUN', name: 'Ñuñoa', lat: -33.4545, lng: -70.6052, route: 'L6', hub: true },
    { id: 'L6:IS', name: 'Inés de Suárez', lat: -33.4417, lng: -70.6053, route: 'L6' },
    { id: 'L6:LL', name: 'Los Leones', lat: -33.4217, lng: -70.6092, route: 'L6', hub: true },

    // Bus 506 Alameda Bridge
    { id: 'B506:EC', name: 'Parada Estación Central (506)', lat: -33.4517, lng: -70.6785, route: 'B506' },
    { id: 'B506:LH', name: 'Parada Los Héroes (506)', lat: -33.4467, lng: -70.6602, route: 'B506' },
    { id: 'B506:UCH', name: 'Parada U. de Chile (506)', lat: -33.4429, lng: -70.6480, route: 'B506' },
    { id: 'B506:BAQ', name: 'Parada Plaza Italia (506)', lat: -33.4378, lng: -70.6341, route: 'B506' },
  ];

  const nodes: Record<string, StationNode> = {};
  for (const s of stations) {
    nodes[s.id] = {
      id: s.id,
      name: s.name,
      lat: s.lat,
      lng: s.lng,
      mode: routes[s.route].mode,
      routes: [routes[s.route].id],
      isTransferHub: Boolean(s.hub),
    };
  }

  const edges: NetworkEdge[] = [];
  const connectSequence = (ids: string[], routeKey: string, secPerHop: number) => {
    const coords: [number, number][] = [];
    for (let i = 0; i < ids.length; i++) {
      coords.push([nodes[ids[i]].lng, nodes[ids[i]].lat]);
      if (i < ids.length - 1) {
        edges.push(
          { id: `${ids[i]}->${ids[i + 1]}`, source: ids[i], target: ids[i + 1], routeId: routes[routeKey].id, type: 'TRANSIT', travelTimeSec: secPerHop },
          { id: `${ids[i + 1]}->${ids[i]}`, source: ids[i + 1], target: ids[i], routeId: routes[routeKey].id, type: 'TRANSIT', travelTimeSec: secPerHop }
        );
      }
    }
    routes[routeKey].shapes.push(coords);
  };

  connectSequence(['L1:SP', 'L1:USACH', 'L1:EC', 'L1:LH', 'L1:LM', 'L1:UCH', 'L1:SL', 'L1:UC', 'L1:BAQ', 'L1:SAL', 'L1:MM', 'L1:PV', 'L1:LL', 'L1:TOB'], 'L1', 105);
  connectSequence(['L2:CAL', 'L2:SA', 'L2:LH', 'L2:TOES', 'L2:PO'], 'L2', 110);
  connectSequence(['L3:CAL', 'L3:PA', 'L3:UCH', 'L3:PAL', 'L3:MAT', 'L3:IRA', 'L3:MEY', 'L3:NUN'], 'L3', 115);
  connectSequence(['L4:TOB', 'L4:CC', 'L4:FB', 'L4:PG', 'L4:SB', 'L4:PE'], 'L4', 115);
  connectSequence(['L5:SP', 'L5:QN', 'L5:CUM', 'L5:SA', 'L5:PA', 'L5:BA', 'L5:BAQ', 'L5:PB', 'L5:SI', 'L5:IRA'], 'L5', 115);
  connectSequence(['L6:CER', 'L6:LV', 'L6:FRA', 'L6:NUB', 'L6:EN', 'L6:NUN', 'L6:IS', 'L6:LL'], 'L6', 115);
  connectSequence(['B506:EC', 'B506:LH', 'B506:UCH', 'B506:BAQ'], 'B506', 240);

  const linkBidirectional = (a: string, b: string, sec: number) => {
    edges.push(
      { id: `transfer:${a}->${b}`, source: a, target: b, routeId: 'TRANSFER', type: 'TRANSFER', travelTimeSec: sec },
      { id: `transfer:${b}->${a}`, source: b, target: a, routeId: 'TRANSFER', type: 'TRANSFER', travelTimeSec: sec }
    );
  };

  // Metro transfer hubs
  linkBidirectional('L1:SP', 'L5:SP', TRANSFER_PENALTY_SEC);
  linkBidirectional('L1:LH', 'L2:LH', TRANSFER_PENALTY_SEC);
  linkBidirectional('L2:SA', 'L5:SA', TRANSFER_PENALTY_SEC);
  linkBidirectional('L1:BAQ', 'L5:BAQ', TRANSFER_PENALTY_SEC);
  linkBidirectional('L2:CAL', 'L3:CAL', TRANSFER_PENALTY_SEC);
  linkBidirectional('L5:PA', 'L3:PA', TRANSFER_PENALTY_SEC);
  linkBidirectional('L1:UCH', 'L3:UCH', TRANSFER_PENALTY_SEC);
  linkBidirectional('L5:IRA', 'L3:IRA', TRANSFER_PENALTY_SEC);
  linkBidirectional('L3:NUN', 'L6:NUN', TRANSFER_PENALTY_SEC);
  linkBidirectional('L1:LL', 'L6:LL', TRANSFER_PENALTY_SEC);
  linkBidirectional('L1:TOB', 'L4:TOB', TRANSFER_PENALTY_SEC);

  // Bus 506 surface-to-Metro bridges
  linkBidirectional('L1:EC', 'B506:EC', BUS_METRO_WALK_SEC);
  linkBidirectional('L1:LH', 'B506:LH', BUS_METRO_WALK_SEC);
  linkBidirectional('L1:UCH', 'B506:UCH', BUS_METRO_WALK_SEC);
  linkBidirectional('L1:BAQ', 'B506:BAQ', BUS_METRO_WALK_SEC);

  return {
    metadata: {
      generatedAt: new Date().toISOString(),
      source: 'SYNTHETIC_FALLBACK',
      stationCount: Object.keys(nodes).length,
      edgeCount: edges.length,
      routeCount: Object.keys(routes).length,
    },
    routes,
    nodes,
    edges,
  };
}

// ============================================================================
// Entrypoint
// ============================================================================

async function main() {
  const hasRawGtfs =
    fs.existsSync(RAW_GTFS_DIR) &&
    fs.existsSync(path.join(RAW_GTFS_DIR, 'routes.txt')) &&
    fs.existsSync(path.join(RAW_GTFS_DIR, 'stops.txt')) &&
    fs.existsSync(path.join(RAW_GTFS_DIR, 'stop_times.txt'));

  const network = hasRawGtfs
    ? await buildFromGtfs()
    : buildSyntheticSantiagoFallback();

  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(network, null, 2), 'utf8');

  console.log(`\n✅ Wrote ${OUTPUT_FILE}`);
  console.log(
    `   Source: ${network.metadata.source} | Routes: ${network.metadata.routeCount} | Nodes: ${network.metadata.stationCount} | Edges: ${network.metadata.edgeCount}`
  );
}

main().catch((err) => {
  console.error('❌ Failed to build Santiago network JSON:', err);
  process.exit(1);
});
