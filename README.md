# Santiago Flow — Transit & Chaos Simulator

Interactive dark-mode **Next.js + React + TypeScript + MapLibre GL** simulator for **Metro de Santiago** and **Red Movilidad** trunk bus corridors, featuring real-time vehicle & commuter simulation, Dijkstra shortest-path routing, and **Chaos Monkey** outage rerouting.

## Quick Start

```bash
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## GTFS Data Pipeline

`public/data/santiago-network.json` is pre-generated and committed so the app runs out-of-the-box without external downloads.

To rebuild from official DTPM GTFS archives:
1. Extract the DTPM GTFS files (`routes.txt`, `trips.txt`, `stop_times.txt`, `stops.txt`, `shapes.txt`) into `raw-gtfs/` (excluded by `.gitignore`).
2. Run:
   ```bash
   npm run build:gtfs
   ```
If `raw-gtfs/` is absent, `build:gtfs` generates the synthetic Santiago core Metro + Bus 506 fallback graph.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Next.js development server |
| `npm run build` | Production Next.js build |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Run `tsc --noEmit` |
| `npm test` | Run Vitest unit tests |
| `npm run build:gtfs` | Rebuild `public/data/santiago-network.json` |

## Deployment (Vercel & GitHub Actions)

### GitHub Actions CI (`.github/workflows/ci.yml`)
Runs automatically on every push and pull request to `main`: `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`.

### Vercel Deployment
`vercel.json` is pre-configured for Next.js. Choose either deployment mode:

1. **Native Vercel GitHub Integration (Recommended, zero secrets):**
   - Import `dbonomelli/santiago-flow` in the [Vercel Dashboard](https://vercel.com/new).
   - Keep defaults (Framework: Next.js, Node.js 22.x). Every PR gets a Preview URL and merges to `main` deploy to Production automatically.
2. **GitHub Actions CLI Deploy (`.github/workflows/vercel-deploy.yml`):**
   - Link the repo locally once with `npx vercel link` to obtain `.vercel/project.json` (`orgId` and `projectId`).
   - Add three repository secrets in GitHub (**Settings → Secrets and variables → Actions**):
     - `VERCEL_TOKEN` (from [Vercel Account Tokens](https://vercel.com/account/tokens))
     - `VERCEL_ORG_ID`
     - `VERCEL_PROJECT_ID`
   - Until all three secrets are set, the workflow exits cleanly without failing PR checks.
