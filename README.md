# FlowChat V1 — Win95 style MVP

What this build does:
- Room code == roomId (6 chars) for ALL rooms
- 2 debaters max (host + guest); observers unlimited if enabled
- 10s countdown after guest joins; guest goes first
- Turn timer default 3 minutes; keeps running even if someone disconnects
- Tree-only flowchart: +child button only; automatic layout (no dragging nodes)
- Nodes are **text boxes**: if you create a node on your turn, you can type into it; it locks after your turn ends
- No reactions
- No spectator chat
- Browse list has a search bar
- Full-screen-ish canvas area with pan + zoom (mouse drag; wheel zoom; touch pinch)

## Install requirements
- Node.js 18+ (recommended 20+)
- npm

## Run (macOS)
Open two terminal tabs.

### Backend
```bash
cd server
npm install
npm run dev
```
Server: http://localhost:3001

### Frontend
```bash
cd client
npm install
npm run dev
```
Client: usually http://localhost:5173

## Optional: set backend URL for the client
Create `client/.env`:
```
VITE_SERVER_URL=http://localhost:3001
```

## Deploy Online

See [DEPLOYMENT.md](./DEPLOYMENT.md) for the free Netlify + Render deployment guide.
