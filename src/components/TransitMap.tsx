'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Map, {
  Layer,
  NavigationControl,
  Popup,
  Source,
  type MapLayerMouseEvent,
  type MapRef,
} from 'react-map-gl/maplibre';
import type { GeoJSONSource } from 'maplibre-gl';
import { TransitSimulator, type SimulationStats } from '@/engine/simulator';
import type {
  PathResult,
  SantiagoNetwork,
  StationNode,
  TrafficDensity,
} from '@/types/transit';

const CARTO_DARK_STYLE =
  'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

const INITIAL_VIEW_STATE = {
  longitude: -70.6483,
  latitude: -33.4426,
  zoom: 12.2,
  pitch: 0,
  bearing: 0,
};

interface TransitMapProps {
  network: SantiagoNetwork;
  originId: string;
  destinationId: string;
  closedNodeIds: ReadonlySet<string>;
  allowBusBridges: boolean;
  pathResult: PathResult;
  playing: boolean;
  speedMultiplier: number;
  density: TrafficDensity;
  chaosClickMode: boolean;
  onSelectOrigin: (stationId: string) => void;
  onSelectDestination: (stationId: string) => void;
  onToggleStationClosure: (stationId: string) => void;
  onStatsUpdate: (stats: SimulationStats) => void;
}

const EMPTY_FC: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

export default function TransitMap({
  network,
  originId,
  destinationId,
  closedNodeIds,
  allowBusBridges,
  pathResult,
  playing,
  speedMultiplier,
  density,
  chaosClickMode,
  onSelectOrigin,
  onSelectDestination,
  onToggleStationClosure,
  onStatsUpdate,
}: TransitMapProps) {
  const mapRef = useRef<MapRef | null>(null);
  const simulatorRef = useRef<TransitSimulator | null>(null);
  const [mapLoaded, setMapLoaded] = useState(false);
  const [inspectedStation, setInspectedStation] = useState<StationNode | null>(null);
  const [hoveredStationId, setHoveredStationId] = useState<string | null>(null);

  // Latest config in refs so the 60fps rAF loop never restarts on UI changes
  const configRef = useRef({
    playing,
    speedMultiplier,
    density,
    closedNodeIds,
    allowBusBridges,
    originId,
    destinationId,
  });

  useEffect(() => {
    configRef.current = {
      playing,
      speedMultiplier,
      density,
      closedNodeIds,
      allowBusBridges,
      originId,
      destinationId,
    };
  }, [
    playing,
    speedMultiplier,
    density,
    closedNodeIds,
    allowBusBridges,
    originId,
    destinationId,
  ]);

  // Initialize simulator once per network
  useEffect(() => {
    simulatorRef.current = new TransitSimulator(network, configRef.current.density);
  }, [network]);

  // Static transit lines GeoJSON
  const linesGeoJSON = useMemo<GeoJSON.FeatureCollection<GeoJSON.LineString>>(() => {
    const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
    for (const route of Object.values(network.routes)) {
      for (let i = 0; i < route.shapes.length; i++) {
        const coords = route.shapes[i];
        if (coords.length < 2) continue;
        features.push({
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: coords,
          },
          properties: {
            id: `${route.id}:${i}`,
            routeId: route.id,
            shortName: route.shortName,
            mode: route.mode,
            color: route.color,
          },
        });
      }
    }
    return { type: 'FeatureCollection', features };
  }, [network]);

  // Highlighted user-selected path GeoJSON
  const activeRouteGeoJSON = useMemo<GeoJSON.FeatureCollection<GeoJSON.LineString>>(() => {
    if (pathResult.status !== 'OK' || pathResult.pathNodes.length < 2) {
      return { type: 'FeatureCollection', features: [] };
    }

    const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
    for (const edge of pathResult.pathEdges) {
      const from = network.nodes[edge.source];
      const to = network.nodes[edge.target];
      if (!from || !to) continue;
      features.push({
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: [
            [from.lng, from.lat],
            [to.lng, to.lat],
          ],
        },
        properties: {
          edgeType: edge.type,
          routeId: edge.routeId,
          rerouted: pathResult.reroutedDueToChaos,
        },
      });
    }

    return { type: 'FeatureCollection', features };
  }, [network, pathResult]);

  // 60fps simulation loop updating MapLibre GeoJSON sources directly
  useEffect(() => {
    if (!mapLoaded) return;

    let rafId = 0;
    let lastTime = performance.now();
    let lastStatsEmit = 0;

    const tick = (now: number) => {
      const dt = (now - lastTime) / 1000;
      lastTime = now;

      const sim = simulatorRef.current;
      const map = mapRef.current?.getMap();

      if (sim && map) {
        const cfg = configRef.current;
        sim.step(dt, {
          playing: cfg.playing,
          speedMultiplier: cfg.speedMultiplier,
          density: cfg.density,
          closedNodeIds: cfg.closedNodeIds,
          allowBusBridges: cfg.allowBusBridges,
        });

        const stationsSource = map.getSource('stations-source') as GeoJSONSource | undefined;
        const vehiclesSource = map.getSource('vehicles-source') as GeoJSONSource | undefined;
        const commutersSource = map.getSource('commuters-source') as GeoJSONSource | undefined;

        if (stationsSource) {
          stationsSource.setData(
            sim.buildStationsGeoJSON(cfg.closedNodeIds, cfg.originId, cfg.destinationId)
          );
        }
        if (vehiclesSource) {
          vehiclesSource.setData(sim.buildVehiclesGeoJSON());
        }
        if (commutersSource) {
          commutersSource.setData(sim.buildCommutersGeoJSON());
        }

        if (now - lastStatsEmit > 250) {
          lastStatsEmit = now;
          onStatsUpdate(sim.getStats());
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [mapLoaded, onStatsUpdate]);

  const handleMapClick = useCallback(
    (event: MapLayerMouseEvent) => {
      const feature = event.features?.[0];
      if (!feature || !feature.properties?.id) {
        setInspectedStation(null);
        return;
      }

      const stationId = String(feature.properties.id);
      const station = network.nodes[stationId];
      if (!station) return;

      if (event.originalEvent.shiftKey || chaosClickMode) {
        onToggleStationClosure(stationId);
        return;
      }

      setInspectedStation(station);
    },
    [network, chaosClickMode, onToggleStationClosure]
  );

  const handleMouseEnter = useCallback((event: MapLayerMouseEvent) => {
    const id = event.features?.[0]?.properties?.id;
    if (id) setHoveredStationId(String(id));
  }, []);

  const handleMouseLeave = useCallback(() => {
    setHoveredStationId(null);
  }, []);

  const cursor = hoveredStationId
    ? chaosClickMode
      ? 'crosshair'
      : 'pointer'
    : 'grab';

  return (
    <div className="relative h-full w-full">
      <Map
        ref={mapRef}
        initialViewState={INITIAL_VIEW_STATE}
        mapStyle={CARTO_DARK_STYLE}
        interactiveLayerIds={['stations-layer', 'stations-glow-layer']}
        cursor={cursor}
        onLoad={() => setMapLoaded(true)}
        onClick={handleMapClick}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        attributionControl={false}
        style={{ width: '100%', height: '100%' }}
      >
        <NavigationControl position="bottom-right" showCompass={false} />

        {/* 1. Base Transit Lines (Metro solid, Bus dashed) */}
        <Source id="lines-source" type="geojson" data={linesGeoJSON}>
          <Layer
            id="lines-layer-metro"
            type="line"
            filter={['==', ['get', 'mode'], 'METRO']}
            layout={{ 'line-join': 'round', 'line-cap': 'round' }}
            paint={{
              'line-color': ['get', 'color'],
              'line-width': 4,
              'line-opacity': 0.72,
            }}
          />
          <Layer
            id="lines-layer-bus"
            type="line"
            filter={['==', ['get', 'mode'], 'BUS']}
            layout={{ 'line-join': 'round', 'line-cap': 'round' }}
            paint={{
              'line-color': ['get', 'color'],
              'line-width': 3,
              'line-opacity': 0.65,
              'line-dasharray': [2, 2],
            }}
          />
        </Source>

        {/* 2. Highlighted User-Selected Active Route */}
        <Source id="active-route-source" type="geojson" data={activeRouteGeoJSON}>
          <Layer
            id="active-route-casing"
            type="line"
            layout={{ 'line-join': 'round', 'line-cap': 'round' }}
            paint={{
              'line-color': [
                'case',
                ['boolean', ['get', 'rerouted'], false],
                '#EF4444',
                '#FFFFFF',
              ],
              'line-width': 10,
              'line-opacity': 0.35,
              'line-blur': 4,
            }}
          />
          <Layer
            id="active-route-layer"
            type="line"
            layout={{ 'line-join': 'round', 'line-cap': 'round' }}
            paint={{
              'line-color': '#F8FAFC',
              'line-width': 3.5,
              'line-opacity': 0.96,
            }}
          />
        </Source>

        {/* 3. Background Commuter Flows */}
        <Source id="commuters-source" type="geojson" data={EMPTY_FC}>
          <Layer
            id="commuters-layer"
            type="circle"
            paint={{
              'circle-radius': [
                'case',
                ['boolean', ['get', 'rerouted'], false],
                3.2,
                2.0,
              ],
              'circle-color': [
                'case',
                ['boolean', ['get', 'rerouted'], false],
                '#EF4444',
                '#CBD5E1',
              ],
              'circle-opacity': [
                'case',
                ['boolean', ['get', 'rerouted'], false],
                0.85,
                0.35,
              ],
              'circle-blur': 0.3,
            }}
          />
        </Source>

        {/* 4. Stations (dynamic passengerLoad pulse glow + closed danger-zone red rings) */}
        <Source id="stations-source" type="geojson" data={EMPTY_FC}>
          <Layer
            id="stations-glow-layer"
            type="circle"
            paint={{
              'circle-radius': [
                '+',
                8,
                ['*', ['coalesce', ['get', 'passengerLoad'], 0.15], 16],
              ],
              'circle-color': [
                'case',
                ['boolean', ['get', 'isClosed'], false],
                '#EF4444',
                ['get', 'color'],
              ],
              'circle-opacity': [
                'case',
                ['boolean', ['get', 'isClosed'], false],
                0.55,
                ['*', ['coalesce', ['get', 'passengerLoad'], 0.15], 0.45],
              ],
              'circle-blur': 0.85,
            }}
          />
          <Layer
            id="stations-closed-ring"
            type="circle"
            filter={['==', ['get', 'isClosed'], true]}
            paint={{
              'circle-radius': [
                '+',
                9,
                ['*', ['coalesce', ['get', 'passengerLoad'], 0.9], 6],
              ],
              'circle-color': 'rgba(239, 68, 68, 0.18)',
              'circle-stroke-width': 2.5,
              'circle-stroke-color': '#EF4444',
            }}
          />
          <Layer
            id="stations-layer"
            type="circle"
            paint={{
              'circle-radius': [
                'case',
                ['boolean', ['get', 'isOrigin'], false],
                8,
                ['boolean', ['get', 'isDestination'], false],
                8,
                ['boolean', ['get', 'isTransferHub'], false],
                6.5,
                ['==', ['get', 'mode'], 'BUS'],
                4.2,
                5,
              ],
              'circle-color': [
                'case',
                ['boolean', ['get', 'isClosed'], false],
                '#EF4444',
                ['boolean', ['get', 'isOrigin'], false],
                '#FFFFFF',
                ['boolean', ['get', 'isDestination'], false],
                '#94A3B8',
                '#0F172A',
              ],
              'circle-stroke-width': [
                'case',
                ['boolean', ['get', 'isOrigin'], false],
                2.5,
                ['boolean', ['get', 'isDestination'], false],
                2.5,
                ['boolean', ['get', 'isTransferHub'], false],
                2.5,
                2,
              ],
              'circle-stroke-color': [
                'case',
                ['boolean', ['get', 'isClosed'], false],
                '#FEE2E2',
                ['boolean', ['get', 'isOrigin'], false],
                '#0F172A',
                ['boolean', ['get', 'isDestination'], false],
                '#FFFFFF',
                ['get', 'color'],
              ],
            }}
          />
          <Layer
            id="stations-label-layer"
            type="symbol"
            minzoom={11.8}
            layout={{
              'text-field': ['get', 'name'],
              'text-size': 10.5,
              'text-offset': [0, 1.3],
              'text-anchor': 'top',
              'text-optional': true,
            }}
            paint={{
              'text-color': [
                'case',
                ['boolean', ['get', 'isClosed'], false],
                '#FCA5A5',
                '#CBD5E1',
              ],
              'text-halo-color': '#020617',
              'text-halo-width': 1.4,
            }}
          />
        </Source>

        {/* 5. Moving Vehicles (Trains & Buses) */}
        <Source id="vehicles-source" type="geojson" data={EMPTY_FC}>
          <Layer
            id="vehicles-layer"
            type="circle"
            paint={{
              'circle-radius': ['case', ['==', ['get', 'mode'], 'METRO'], 4.8, 3.8],
              'circle-color': '#FFFFFF',
              'circle-stroke-width': 2.2,
              'circle-stroke-color': ['get', 'color'],
            }}
          />
        </Source>

        {/* Station Inspector Popup */}
        {inspectedStation && (
          <Popup
            longitude={inspectedStation.lng}
            latitude={inspectedStation.lat}
            anchor="bottom"
            offset={14}
            closeOnClick={false}
            onClose={() => setInspectedStation(null)}
            className="santiago-popup"
          >
            <div className="min-w-[210px] rounded-xl border border-slate-700/80 bg-slate-950/95 p-3 text-slate-100 shadow-2xl backdrop-blur-md">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    {inspectedStation.mode} · {inspectedStation.routes.join(', ')}
                  </p>
                  <h3 className="text-sm font-semibold text-white">
                    {inspectedStation.name}
                  </h3>
                </div>
                {closedNodeIds.has(inspectedStation.id) && (
                  <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-red-300">
                    Closed
                  </span>
                )}
              </div>

              <div className="mt-3 grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onSelectOrigin(inspectedStation.id);
                    setInspectedStation(null);
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs font-medium text-slate-100 transition hover:bg-slate-800"
                >
                  Set Origin
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSelectDestination(inspectedStation.id);
                    setInspectedStation(null);
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs font-medium text-slate-100 transition hover:bg-slate-800"
                >
                  Set Dest
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  onToggleStationClosure(inspectedStation.id);
                  setInspectedStation(null);
                }}
                className={`mt-1.5 w-full rounded-lg px-2 py-1.5 text-xs font-semibold transition ${
                  closedNodeIds.has(inspectedStation.id)
                    ? 'border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700'
                    : 'bg-red-600/85 text-white hover:bg-red-600'
                }`}
              >
                {closedNodeIds.has(inspectedStation.id)
                  ? 'Restore Station'
                  : 'Shut Down Station (Danger)'}
              </button>
            </div>
          </Popup>
        )}
      </Map>
    </div>
  );
}
