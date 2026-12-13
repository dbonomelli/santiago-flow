'use client';

import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  Bus,
  ChevronDown,
  ChevronUp,
  Flame,
  Gauge,
  Navigation,
  Pause,
  Play,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  TrainFront,
  Zap,
} from 'lucide-react';
import type { SimulationStats } from '@/engine/simulator';
import type {
  ChaosIncident,
  PathResult,
  SantiagoNetwork,
  StationNode,
  TrafficDensity,
} from '@/types/transit';

interface ControlHUDProps {
  network: SantiagoNetwork;
  originId: string;
  destinationId: string;
  allowBusBridges: boolean;
  pathResult: PathResult;
  playing: boolean;
  speedMultiplier: number;
  density: TrafficDensity;
  closedNodeIds: ReadonlySet<string>;
  autoChaos: boolean;
  chaosClickMode: boolean;
  incidents: ChaosIncident[];
  stats: SimulationStats;
  onSelectOrigin: (stationId: string) => void;
  onSelectDestination: (stationId: string) => void;
  onSwapStations: () => void;
  onToggleBusBridges: () => void;
  onTogglePlaying: () => void;
  onSetSpeed: (speed: number) => void;
  onSetDensity: (density: TrafficDensity) => void;
  onTriggerRandomOutage: () => void;
  onToggleAutoChaos: () => void;
  onToggleChaosClickMode: () => void;
  onRestoreStation: (stationId: string) => void;
  onResetAllOutages: () => void;
}

const DENSITY_OPTIONS: Array<{ value: TrafficDensity; label: string }> = [
  { value: 'LOW', label: 'Low' },
  { value: 'RUSH_HOUR', label: 'Rush Hour' },
  { value: 'EXTREME', label: 'Extreme' },
];

const SPEED_OPTIONS = [1, 2, 5];

function formatDuration(seconds: number): string {
  const mins = Math.round(seconds / 60);
  if (mins < 1) return '< 1 min';
  return `${mins} min`;
}

function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

interface StationSelectorProps {
  label: string;
  accentClass: string;
  selectedId: string;
  stations: StationNode[];
  closedNodeIds: ReadonlySet<string>;
  onSelect: (id: string) => void;
}

function StationSelector({
  label,
  accentClass,
  selectedId,
  stations,
  closedNodeIds,
  onSelect,
}: StationSelectorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const selected = stations.find((s) => s.id === selectedId);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return stations;
    return stations.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.routes.some((r) => r.toLowerCase().includes(q)) ||
        s.id.toLowerCase().includes(q)
    );
  }, [query, stations]);

  return (
    <div className="relative">
      <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        {label}
      </label>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-700/70 bg-slate-900/80 px-3 py-2 text-left text-sm text-slate-100 transition hover:border-slate-500"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${accentClass}`} />
          <span className="truncate font-medium">
            {selected ? selected.name : 'Select station'}
          </span>
          {selected && (
            <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
              {selected.routes[0]}
            </span>
          )}
        </div>
        {open ? (
          <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
        ) : (
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
        )}
      </button>

      {open && (
        <div className="absolute left-0 right-0 z-40 mt-1.5 overflow-hidden rounded-xl border border-slate-700/90 bg-slate-950/98 shadow-2xl backdrop-blur-xl">
          <div className="flex items-center gap-2 border-b border-slate-800 px-2.5 py-2">
            <Search className="h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search station or line..."
              autoFocus
              className="w-full bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
            />
          </div>
          <div className="max-h-52 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <p className="px-3 py-2 text-xs text-slate-500">No stations found</p>
            ) : (
              filtered.map((station) => {
                const isClosed = closedNodeIds.has(station.id);
                const isSelected = station.id === selectedId;
                return (
                  <button
                    key={station.id}
                    type="button"
                    onClick={() => {
                      onSelect(station.id);
                      setOpen(false);
                      setQuery('');
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                      isSelected
                        ? 'bg-cyan-500/20 text-cyan-200'
                        : 'text-slate-200 hover:bg-slate-800/80'
                    }`}
                  >
                    <span className="truncate">
                      {station.name}
                      {isClosed && (
                        <span className="ml-1.5 text-[10px] font-semibold text-rose-400">
                          (CLOSED)
                        </span>
                      )}
                    </span>
                    <span className="ml-2 shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                      {station.routes[0]}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function ControlHUD({
  network,
  originId,
  destinationId,
  allowBusBridges,
  pathResult,
  playing,
  speedMultiplier,
  density,
  closedNodeIds,
  autoChaos,
  chaosClickMode,
  incidents,
  stats,
  onSelectOrigin,
  onSelectDestination,
  onSwapStations,
  onToggleBusBridges,
  onTogglePlaying,
  onSetSpeed,
  onSetDensity,
  onTriggerRandomOutage,
  onToggleAutoChaos,
  onToggleChaosClickMode,
  onRestoreStation,
  onResetAllOutages,
}: ControlHUDProps) {
  const [collapsed, setCollapsed] = useState(false);

  const sortedStations = useMemo(() => {
    return Object.values(network.nodes).sort((a, b) => {
      if (a.mode !== b.mode) return a.mode === 'METRO' ? -1 : 1;
      const byName = a.name.localeCompare(b.name, 'es');
      if (byName !== 0) return byName;
      return (a.routes[0] ?? '').localeCompare(b.routes[0] ?? '');
    });
  }, [network]);

  const closedStations = useMemo(() => {
    return Array.from(closedNodeIds)
      .map((id) => network.nodes[id])
      .filter((n): n is StationNode => Boolean(n));
  }, [closedNodeIds, network]);

  const densityIndex = DENSITY_OPTIONS.findIndex((d) => d.value === density);

  return (
    <>
      {/* Top-Left Brand + Live Telemetry Bar */}
      <div className="pointer-events-none fixed left-4 top-4 z-20 flex flex-wrap items-center gap-3">
        <div className="pointer-events-auto flex items-center gap-3 rounded-2xl border border-slate-700/70 bg-slate-950/80 px-4 py-2.5 shadow-2xl backdrop-blur-xl">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-rose-600 to-cyan-500 text-white shadow-lg shadow-rose-500/20">
            <TrainFront className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-bold tracking-tight text-white">
                Santiago Flow
              </h1>
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                {network.metadata.source === 'DTPM_GTFS' ? 'GTFS LIVE' : 'CORE SIM'}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Metro de Santiago &amp; Red Movilidad Chaos Simulator
            </p>
          </div>
        </div>

        <div className="pointer-events-auto hidden items-center gap-4 rounded-2xl border border-slate-700/60 bg-slate-950/75 px-4 py-2 text-xs text-slate-300 shadow-xl backdrop-blur-xl lg:flex">
          <div className="flex items-center gap-1.5">
            <Activity className="h-3.5 w-3.5 text-cyan-400" />
            <span className="text-slate-400">Vehicles:</span>
            <span className="font-mono font-semibold text-white">{stats.activeVehicles}</span>
          </div>
          <div className="h-3.5 w-px bg-slate-800" />
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-sky-400" />
            <span className="text-slate-400">Commuters:</span>
            <span className="font-mono font-semibold text-white">{stats.activeCommuters}</span>
          </div>
          <div className="h-3.5 w-px bg-slate-800" />
          <div className="flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
            <span className="text-slate-400">Rerouted:</span>
            <span className="font-mono font-semibold text-amber-300">
              {stats.reroutedCommuters}
            </span>
          </div>
          <div className="h-3.5 w-px bg-slate-800" />
          <div className="flex items-center gap-1.5">
            <Gauge className="h-3.5 w-3.5 text-rose-400" />
            <span className="text-slate-400">Load:</span>
            <span className="font-mono font-semibold text-white">
              {Math.round(stats.avgNetworkLoad * 100)}%
            </span>
          </div>
        </div>
      </div>

      {/* Right Floating Dashboard Sidebar */}
      <aside className="fixed bottom-4 right-4 top-4 z-20 flex w-[360px] max-w-[calc(100vw-2rem)] flex-col pointer-events-none">
        <div className="pointer-events-auto flex max-h-full flex-col overflow-hidden rounded-2xl border border-slate-700/70 bg-slate-950/82 shadow-2xl backdrop-blur-xl">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
            <div className="flex items-center gap-2">
              <Navigation className="h-4 w-4 text-cyan-400" />
              <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
                Control Center
              </span>
            </div>
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              className="rounded-lg border border-slate-800 bg-slate-900/70 p-1 text-slate-400 transition hover:text-white"
              aria-label={collapsed ? 'Expand control center' : 'Collapse control center'}
            >
              {collapsed ? (
                <ChevronDown className="h-4 w-4" />
              ) : (
                <ChevronUp className="h-4 w-4" />
              )}
            </button>
          </div>

          {!collapsed && (
            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {/* 1. Route Planner Card */}
              <section className="space-y-3 rounded-xl border border-slate-800/90 bg-slate-900/55 p-3.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-cyan-300">
                    Route Planner
                  </h2>
                  <button
                    type="button"
                    onClick={onSwapStations}
                    className="flex items-center gap-1 rounded-lg border border-slate-700/70 bg-slate-800/70 px-2 py-1 text-[11px] font-medium text-slate-300 transition hover:border-cyan-500/50 hover:text-white"
                  >
                    <ArrowLeftRight className="h-3 w-3" />
                    Swap
                  </button>
                </div>

                <StationSelector
                  label="Origin"
                  accentClass="bg-cyan-400"
                  selectedId={originId}
                  stations={sortedStations}
                  closedNodeIds={closedNodeIds}
                  onSelect={onSelectOrigin}
                />

                <StationSelector
                  label="Destination"
                  accentClass="bg-purple-400"
                  selectedId={destinationId}
                  stations={sortedStations}
                  closedNodeIds={closedNodeIds}
                  onSelect={onSelectDestination}
                />

                <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2">
                  <span className="flex items-center gap-2 text-xs font-medium text-slate-200">
                    <Bus className="h-3.5 w-3.5 text-rose-400" />
                    Allow Bus Bridges (Red Movilidad)
                  </span>
                  <input
                    type="checkbox"
                    checked={allowBusBridges}
                    onChange={onToggleBusBridges}
                    className="h-4 w-4 accent-cyan-400"
                  />
                </label>

                {/* Path Result Summary */}
                <div className="rounded-xl border border-slate-800/90 bg-slate-950/75 p-3">
                  {pathResult.status === 'OK' ? (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-lg font-bold text-white">
                            {formatDuration(pathResult.totalTimeSeconds)}
                          </p>
                          <p className="text-[11px] text-slate-400">
                            {pathResult.transfersCount}{' '}
                            {pathResult.transfersCount === 1 ? 'transfer' : 'transfers'} ·{' '}
                            {pathResult.pathNodes.length} stops ·{' '}
                            <span className="font-mono text-cyan-300">
                              {pathResult.computeTimeMs.toFixed(1)}ms
                            </span>
                          </p>
                        </div>
                        {pathResult.reroutedDueToChaos && (
                          <span className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[10px] font-bold uppercase text-amber-300">
                            Chaos Reroute
                          </span>
                        )}
                      </div>

                      {pathResult.usedBusBridge && pathResult.reroutedDueToChaos && (
                        <div className="flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1.5 text-[11px] font-medium text-rose-200">
                          <Bus className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                          Rerouted via Red Movilidad Bus Bridge due to outage
                        </div>
                      )}

                      {/* Step-by-step route badges */}
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {pathResult.steps.map((step, idx) =>
                          step.type === 'TRANSFER' ? (
                            <span
                              key={`tr-${idx}`}
                              className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-medium text-slate-300"
                            >
                              Transfer at {step.fromStation.name}
                            </span>
                          ) : (
                            <span
                              key={`leg-${idx}`}
                              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold text-white shadow-sm"
                              style={{ backgroundColor: step.color }}
                            >
                              {step.mode === 'BUS' ? (
                                <Bus className="h-3 w-3" />
                              ) : (
                                <TrainFront className="h-3 w-3" />
                              )}
                              {step.routeShortName}
                              <span className="font-normal opacity-85">
                                ({step.stopsCount})
                              </span>
                            </span>
                          )
                        )}
                      </div>
                    </div>
                  ) : pathResult.status === 'STATION_CLOSED' ? (
                    <div className="flex items-center gap-2 text-xs text-rose-300">
                      <ShieldAlert className="h-4 w-4 shrink-0" />
                      <span>
                        Origin or destination is closed. Restore it or choose another station.
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-xs text-amber-300">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>
                        No available route with current outages. Try enabling Bus Bridges or
                        restoring a station.
                      </span>
                    </div>
                  )}
                </div>
              </section>

              {/* 2. Simulation Controls */}
              <section className="space-y-3 rounded-xl border border-slate-800/90 bg-slate-900/55 p-3.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                    Simulation Controls
                  </h2>
                  <button
                    type="button"
                    onClick={onTogglePlaying}
                    className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      playing
                        ? 'bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30'
                        : 'bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                    }`}
                  >
                    {playing ? (
                      <>
                        <Pause className="h-3.5 w-3.5" /> Pause
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5" /> Play
                      </>
                    )}
                  </button>
                </div>

                {/* Speed */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-400">Speed</span>
                  <div className="flex gap-1">
                    {SPEED_OPTIONS.map((spd) => (
                      <button
                        key={spd}
                        type="button"
                        onClick={() => onSetSpeed(spd)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                          speedMultiplier === spd
                            ? 'bg-cyan-500 text-slate-950'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        {spd}x
                      </button>
                    ))}
                  </div>
                </div>

                {/* Traffic Density Slider */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400">Traffic Density</span>
                    <span className="font-semibold text-cyan-300">
                      {DENSITY_OPTIONS[densityIndex]?.label ?? 'Rush Hour'}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={1}
                    value={densityIndex >= 0 ? densityIndex : 1}
                    onChange={(e) => {
                      const next = DENSITY_OPTIONS[Number(e.target.value)];
                      if (next) onSetDensity(next.value);
                    }}
                    className="w-full accent-cyan-400"
                  />
                  <div className="flex justify-between text-[10px] text-slate-500">
                    <span>Low</span>
                    <span>Rush Hour</span>
                    <span>Extreme</span>
                  </div>
                </div>
              </section>

              {/* 3. Chaos Monkey Control Panel */}
              <section className="space-y-3 rounded-xl border border-rose-500/30 bg-rose-950/20 p-3.5">
                <div className="flex items-center justify-between">
                  <h2 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-rose-300">
                    <Flame className="h-3.5 w-3.5 text-rose-400" />
                    Chaos Monkey
                  </h2>
                  <span className="rounded-full bg-rose-500/20 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                    {closedStations.length} active
                  </span>
                </div>

                <button
                  type="button"
                  onClick={onTriggerRandomOutage}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-rose-600 to-amber-600 px-3 py-2.5 text-xs font-bold text-white shadow-lg shadow-rose-600/25 transition hover:from-rose-500 hover:to-amber-500 active:scale-[0.99]"
                >
                  <Zap className="h-4 w-4" />
                  Trigger Random Outage
                </button>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={onToggleAutoChaos}
                    className={`rounded-xl border px-2.5 py-2 text-[11px] font-semibold transition ${
                      autoChaos
                        ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                        : 'border-slate-700/70 bg-slate-900/70 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    Auto-Chaos: {autoChaos ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    onClick={onToggleChaosClickMode}
                    className={`rounded-xl border px-2.5 py-2 text-[11px] font-semibold transition ${
                      chaosClickMode
                        ? 'border-rose-400/70 bg-rose-500/25 text-rose-200'
                        : 'border-slate-700/70 bg-slate-900/70 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    Click-to-Kill: {chaosClickMode ? 'ON' : 'OFF'}
                  </button>
                </div>

                <p className="text-[10px] text-slate-400">
                  Tip: <kbd className="rounded bg-slate-800 px-1 py-0.5 text-slate-200">Shift</kbd>{' '}
                  + Click any station on the map to shut it down or restore it.
                </p>

                {/* Active Outages List */}
                {closedStations.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Active Outages
                      </span>
                      <button
                        type="button"
                        onClick={onResetAllOutages}
                        className="flex items-center gap-1 text-[11px] font-semibold text-emerald-300 hover:text-emerald-200"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Reset All
                      </button>
                    </div>
                    <div className="max-h-32 space-y-1 overflow-y-auto">
                      {closedStations.map((st) => (
                        <div
                          key={st.id}
                          className="flex items-center justify-between rounded-lg border border-rose-500/30 bg-slate-950/70 px-2.5 py-1.5 text-xs"
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-medium text-rose-200">{st.name}</span>
                            <span className="ml-1.5 text-[10px] text-slate-400">
                              ({st.routes[0]})
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => onRestoreStation(st.id)}
                            className="ml-2 shrink-0 rounded-md bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 transition hover:bg-emerald-500/35"
                          >
                            Restore
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Live Incident Feed */}
                {incidents.length > 0 && (
                  <div className="space-y-1 border-t border-slate-800/80 pt-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Incident Feed
                    </span>
                    <div className="max-h-28 space-y-1 overflow-y-auto pr-1">
                      {incidents.slice(0, 8).map((inc) => (
                        <div
                          key={inc.id}
                          className="flex items-center justify-between gap-2 text-[11px]"
                        >
                          <span
                            className={
                              inc.action === 'CLOSED' ? 'text-rose-300' : 'text-emerald-300'
                            }
                          >
                            {inc.action === 'CLOSED' ? 'OUTAGE' : 'RESTORED'}:{' '}
                            <strong className="font-medium text-slate-200">
                              {inc.stationName}
                            </strong>
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-slate-500">
                            {formatClock(inc.timestamp)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
