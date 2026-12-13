'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ControlHUD from '@/components/ControlHUD';
import { findShortestPath } from '@/engine/pathfinder';
import type { SimulationStats } from '@/engine/simulator';
import type {
  ChaosIncident,
  PathResult,
  SantiagoNetwork,
  TrafficDensity,
} from '@/types/transit';

const TransitMap = dynamic(() => import('@/components/TransitMap'), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-slate-950 text-sm text-slate-400">
      Initializing Santiago WebGL Transit Canvas...
    </div>
  ),
});

const HIGH_IMPACT_CANDIDATES = [
  'L1:BAQ',
  'L1:LH',
  'L1:UCH',
  'L2:SA',
  'L5:SA',
  'L1:LM',
  'L5:PA',
  'L5:BAQ',
  'L1:SL',
  'L1:UC',
];

const EMPTY_PATH: PathResult = {
  status: 'INVALID_STATION',
  pathNodes: [],
  pathEdges: [],
  totalTimeSeconds: 0,
  transfersCount: 0,
  reroutedDueToChaos: false,
  usedBusBridge: false,
  steps: [],
  computeTimeMs: 0,
};

export default function SimulatorShell() {
  const [network, setNetwork] = useState<SantiagoNetwork | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [originId, setOriginId] = useState<string>('L1:EC');
  const [destinationId, setDestinationId] = useState<string>('L1:TOB');
  const [allowBusBridges, setAllowBusBridges] = useState<boolean>(true);
  const [playing, setPlaying] = useState<boolean>(true);
  const [speedMultiplier, setSpeedMultiplier] = useState<number>(1);
  const [density, setDensity] = useState<TrafficDensity>('RUSH_HOUR');

  const [closedNodeIds, setClosedNodeIds] = useState<Set<string>>(() => new Set());
  const [autoChaos, setAutoChaos] = useState<boolean>(false);
  const [chaosClickMode, setChaosClickMode] = useState<boolean>(false);
  const [incidents, setIncidents] = useState<ChaosIncident[]>([]);
  const [stats, setStats] = useState<SimulationStats>({
    activeVehicles: 0,
    activeCommuters: 0,
    reroutedCommuters: 0,
    avgNetworkLoad: 0,
  });

  const healTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    let cancelled = false;

    async function loadNetwork() {
      try {
        const response = await fetch('/data/santiago-network.json');
        if (!response.ok) {
          throw new Error(`Failed to fetch network JSON (HTTP ${response.status})`);
        }
        const data: SantiagoNetwork = await response.json();
        if (cancelled) return;

        setNetwork(data);

        const nodeIds = Object.keys(data.nodes);
        if (!data.nodes['L1:EC'] && nodeIds.length >= 2) {
          setOriginId(nodeIds[0]);
          setDestinationId(nodeIds[Math.min(10, nodeIds.length - 1)]);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load transit network');
        }
      }
    }

    loadNetwork();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const timers = healTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const recordIncident = useCallback(
    (
      stationId: string,
      action: ChaosIncident['action'],
      source: ChaosIncident['source'],
      net: SantiagoNetwork | null
    ) => {
      const stationName = net?.nodes[stationId]?.name ?? stationId;
      const entry: ChaosIncident = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
        stationId,
        stationName,
        action,
        source,
      };
      setIncidents((prev) => [entry, ...prev].slice(0, 30));
    },
    []
  );

  const restoreStation = useCallback(
    (stationId: string, source: ChaosIncident['source'] = 'MANUAL') => {
      const existingTimer = healTimersRef.current.get(stationId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        healTimersRef.current.delete(stationId);
      }

      setClosedNodeIds((prev) => {
        if (!prev.has(stationId)) return prev;
        const next = new Set(prev);
        next.delete(stationId);
        return next;
      });
      recordIncident(stationId, 'RESTORED', source, network);
    },
    [network, recordIncident]
  );

  const toggleStationClosure = useCallback(
    (stationId: string) => {
      if (closedNodeIds.has(stationId)) {
        restoreStation(stationId, 'MANUAL');
        return;
      }

      setClosedNodeIds((prev) => {
        const next = new Set(prev);
        next.add(stationId);
        return next;
      });
      recordIncident(stationId, 'CLOSED', 'MANUAL', network);
    },
    [closedNodeIds, network, recordIncident, restoreStation]
  );

  const triggerRandomOutage = useCallback(
    (source: ChaosIncident['source'] = 'RANDOM', autoHealMs?: number) => {
      if (!network) return;

      // Prefer high-impact hubs/trunk stations that aren't already closed or origin/destination
      const preferred = HIGH_IMPACT_CANDIDATES.filter(
        (id) =>
          Boolean(network.nodes[id]) &&
          !closedNodeIds.has(id) &&
          id !== originId &&
          id !== destinationId
      );

      const fallbackPool = Object.values(network.nodes)
        .filter(
          (n) =>
            n.mode === 'METRO' &&
            !closedNodeIds.has(n.id) &&
            n.id !== originId &&
            n.id !== destinationId
        )
        .map((n) => n.id);

      const pool = preferred.length > 0 ? preferred : fallbackPool;
      if (pool.length === 0) return;

      const chosenId = pool[Math.floor(Math.random() * pool.length)];

      setClosedNodeIds((prev) => {
        const next = new Set(prev);
        next.add(chosenId);
        return next;
      });
      recordIncident(chosenId, 'CLOSED', source, network);

      if (autoHealMs && autoHealMs > 0) {
        const existing = healTimersRef.current.get(chosenId);
        if (existing) clearTimeout(existing);
        const timer = setTimeout(() => {
          healTimersRef.current.delete(chosenId);
          setClosedNodeIds((prev) => {
            if (!prev.has(chosenId)) return prev;
            const next = new Set(prev);
            next.delete(chosenId);
            return next;
          });
          recordIncident(chosenId, 'RESTORED', 'AUTO_CHAOS', network);
        }, autoHealMs);
        healTimersRef.current.set(chosenId, timer);
      }
    },
    [closedNodeIds, destinationId, network, originId, recordIncident]
  );

  // Auto-Chaos: inject random station failure every 15s and heal after 45s
  useEffect(() => {
    if (!autoChaos || !network) return;
    const interval = setInterval(() => {
      triggerRandomOutage('AUTO_CHAOS', 45_000);
    }, 15_000);
    return () => clearInterval(interval);
  }, [autoChaos, network, triggerRandomOutage]);

  const handleResetAllOutages = useCallback(() => {
    for (const timer of healTimersRef.current.values()) {
      clearTimeout(timer);
    }
    healTimersRef.current.clear();
    setClosedNodeIds(new Set());
    if (network) {
      setIncidents((prev) => [
        {
          id: `${Date.now()}-reset`,
          timestamp: Date.now(),
          stationId: 'ALL',
          stationName: 'All Stations',
          action: 'RESTORED',
          source: 'MANUAL',
        },
        ...prev,
      ]);
    }
  }, [network]);

  const handleSwapStations = useCallback(() => {
    setOriginId(destinationId);
    setDestinationId(originId);
  }, [destinationId, originId]);

  const pathResult = useMemo(() => {
    if (!network) return EMPTY_PATH;
    return findShortestPath(network, originId, destinationId, {
      closedNodeIds,
      allowBusBridges,
    });
  }, [network, originId, destinationId, closedNodeIds, allowBusBridges]);

  if (loadError) {
    return (
      <main className="flex h-screen w-screen items-center justify-center bg-slate-950 p-6 text-slate-200">
        <div className="max-w-md rounded-2xl border border-rose-500/40 bg-slate-900 p-6 text-center shadow-2xl">
          <h1 className="text-lg font-bold text-rose-300">Failed to load Santiago Network</h1>
          <p className="mt-2 text-sm text-slate-400">{loadError}</p>
        </div>
      </main>
    );
  }

  if (!network) {
    return (
      <main className="flex h-screen w-screen items-center justify-center bg-slate-950 text-slate-300">
        <div className="flex items-center gap-3 rounded-2xl border border-slate-800 bg-slate-900/80 px-5 py-3.5 text-sm shadow-2xl">
          <span className="h-2.5 w-2.5 animate-ping rounded-full bg-slate-200" />
          Loading Santiago Flow transit graph...
        </div>
      </main>
    );
  }

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-slate-950">
      <TransitMap
        network={network}
        originId={originId}
        destinationId={destinationId}
        closedNodeIds={closedNodeIds}
        allowBusBridges={allowBusBridges}
        pathResult={pathResult}
        playing={playing}
        speedMultiplier={speedMultiplier}
        density={density}
        chaosClickMode={chaosClickMode}
        onSelectOrigin={setOriginId}
        onSelectDestination={setDestinationId}
        onToggleStationClosure={toggleStationClosure}
        onStatsUpdate={setStats}
      />

      <ControlHUD
        network={network}
        originId={originId}
        destinationId={destinationId}
        allowBusBridges={allowBusBridges}
        pathResult={pathResult}
        playing={playing}
        speedMultiplier={speedMultiplier}
        density={density}
        closedNodeIds={closedNodeIds}
        autoChaos={autoChaos}
        chaosClickMode={chaosClickMode}
        incidents={incidents}
        stats={stats}
        onSelectOrigin={setOriginId}
        onSelectDestination={setDestinationId}
        onSwapStations={handleSwapStations}
        onToggleBusBridges={() => setAllowBusBridges((v) => !v)}
        onTogglePlaying={() => setPlaying((v) => !v)}
        onSetSpeed={setSpeedMultiplier}
        onSetDensity={setDensity}
        onTriggerRandomOutage={() => triggerRandomOutage('RANDOM')}
        onToggleAutoChaos={() => setAutoChaos((v) => !v)}
        onToggleChaosClickMode={() => setChaosClickMode((v) => !v)}
        onRestoreStation={(id) => restoreStation(id, 'MANUAL')}
        onResetAllOutages={handleResetAllOutages}
      />
    </main>
  );
}
