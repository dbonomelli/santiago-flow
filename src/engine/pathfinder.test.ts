import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findShortestPath } from './pathfinder';
import type { SantiagoNetwork } from '../types/transit';

const networkPath = path.resolve(process.cwd(), 'public/data/santiago-network.json');
const network: SantiagoNetwork = JSON.parse(fs.readFileSync(networkPath, 'utf8'));

describe('Santiago Flow Dijkstra Pathfinder', () => {
  it('computes direct shortest path along Línea 1 (Estación Central -> Tobalaba)', () => {
    const result = findShortestPath(network, 'L1:EC', 'L1:TOB');

    expect(result.status).toBe('OK');
    expect(result.transfersCount).toBe(0);
    expect(result.reroutedDueToChaos).toBe(false);
    expect(result.usedBusBridge).toBe(false);
    expect(result.pathNodes[0].id).toBe('L1:EC');
    expect(result.pathNodes[result.pathNodes.length - 1].id).toBe('L1:TOB');
    expect(result.pathNodes.every((n) => n.routes.includes('L1'))).toBe(true);
    expect(result.totalTimeSeconds).toBe(11 * 105);
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0].routeShortName).toBe('L1');
  });

  it('computes multi-line transfer routing (Estación Central -> Parque Bustamante)', () => {
    const result = findShortestPath(network, 'L1:EC', 'L5:PB');

    expect(result.status).toBe('OK');
    expect(result.transfersCount).toBe(1);
    expect(result.reroutedDueToChaos).toBe(false);
    expect(result.pathNodes.some((n) => n.id === 'L1:BAQ')).toBe(true);
    expect(result.pathNodes.some((n) => n.id === 'L5:BAQ')).toBe(true);
    expect(result.steps.some((s) => s.type === 'TRANSFER')).toBe(true);
  });

  it('routes across all 6 Metro lines including L3, L4, and L6', () => {
    const l6ToL4 = findShortestPath(network, 'L6:CER', 'L4:PE');

    expect(l6ToL4.status).toBe('OK');
    expect(l6ToL4.transfersCount).toBeGreaterThanOrEqual(2);
    expect(l6ToL4.pathNodes[0].id).toBe('L6:CER');
    expect(l6ToL4.pathNodes[l6ToL4.pathNodes.length - 1].id).toBe('L4:PE');
  });

  it('reroutes via Bus 506 bridge or L2/L5 loop when Universidad de Chile (L1:UCH) is closed', () => {
    const closedNodeIds = new Set(['L1:UCH']);
    const withBus = findShortestPath(network, 'L1:EC', 'L1:TOB', {
      closedNodeIds,
      allowBusBridges: true,
    });

    expect(withBus.status).toBe('OK');
    expect(withBus.reroutedDueToChaos).toBe(true);
    expect(withBus.pathNodes.some((n) => n.id === 'L1:UCH')).toBe(false);
    expect(withBus.computeTimeMs).toBeLessThan(50);

    // Without bus bridges, must still reroute via Metro L2/L5 loop
    const metroOnly = findShortestPath(network, 'L1:EC', 'L1:TOB', {
      closedNodeIds,
      allowBusBridges: false,
    });

    expect(metroOnly.status).toBe('OK');
    expect(metroOnly.reroutedDueToChaos).toBe(true);
    expect(metroOnly.usedBusBridge).toBe(false);
    expect(metroOnly.pathNodes.some((n) => n.id === 'L1:UCH')).toBe(false);
    expect(metroOnly.pathNodes.some((n) => n.routes.includes('L5'))).toBe(true);
  });

  it('uses Bus 506 bridge when Metro L1 and L5 parallel segments are disrupted', () => {
    // Close La Moneda (L1) and Santa Ana (L2 + L5) and San Pablo (L5) so Bus 506 is the bridge
    const closedNodeIds = new Set(['L1:LM', 'L2:SA', 'L5:SA', 'L5:SP']);
    const withBus = findShortestPath(network, 'L1:EC', 'L1:BAQ', {
      closedNodeIds,
      allowBusBridges: true,
    });

    expect(withBus.status).toBe('OK');
    expect(withBus.reroutedDueToChaos).toBe(true);
    expect(withBus.usedBusBridge).toBe(true);
    expect(withBus.pathNodes.some((n) => n.mode === 'BUS')).toBe(true);

    const withoutBus = findShortestPath(network, 'L1:EC', 'L1:BAQ', {
      closedNodeIds,
      allowBusBridges: false,
    });

    expect(withoutBus.status).toBe('NO_ROUTE');
  });

  it('reroutes around Baquedano (L1:BAQ) outage for Estación Central -> Parque Bustamante', () => {
    const closedNodeIds = new Set(['L1:BAQ']);
    const result = findShortestPath(network, 'L1:EC', 'L5:PB', {
      closedNodeIds,
      allowBusBridges: true,
    });

    expect(result.status).toBe('OK');
    expect(result.reroutedDueToChaos).toBe(true);
    expect(result.pathNodes.some((n) => n.id === 'L1:BAQ')).toBe(false);
    expect(result.pathNodes.some((n) => n.id === 'L5:PB')).toBe(true);
    expect(result.computeTimeMs).toBeLessThan(50);
  });

  it('returns STATION_CLOSED when origin or destination is closed', () => {
    const closedOrigin = findShortestPath(network, 'L1:EC', 'L1:TOB', {
      closedNodeIds: new Set(['L1:EC']),
    });
    expect(closedOrigin.status).toBe('STATION_CLOSED');

    const closedDest = findShortestPath(network, 'L1:EC', 'L1:TOB', {
      closedNodeIds: new Set(['L1:TOB']),
    });
    expect(closedDest.status).toBe('STATION_CLOSED');
  });

  it('returns INVALID_STATION for unknown station IDs', () => {
    const result = findShortestPath(network, 'L9:UNKNOWN', 'L1:TOB');
    expect(result.status).toBe('INVALID_STATION');
  });
});
