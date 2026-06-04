# Flowchat Deployment Guide

This app has two separate deploy targets:

```text
flowchat-v1-win95/
├── client/   -> Netlify frontend
├── server/   -> Render backend
├── netlify.toml
└── DEPLOYMENT.md
```

The frontend is a static Vite/React app. The backend is a long-running Node/Express/Socket.IO server.

## Important Free-Tier Notes

- Render free web services can sleep after inactivity. The first load after sleep may be slow.
- Rooms are stored in server memory. If Render sleeps/restarts, active rooms disappear.
- For a real production version, add persistent storage such as Redis/Postgres.

## Local Files

Keep these for local development only:

```text
client/.env
```

The committed examples are:

```text
client/.env.example
server/.env.example
```

## 1. Push To GitHub

1. Create a GitHub repo.
2. Push the whole `flowchat-v1-win95` folder.
3. Do not commit real `.env` files. `.gitignore` excludes them.

## 2. Deploy Backend On Render

1. Go to Render.
2. Click `New` -> `Web Service`.
3. Connect your GitHub repo.
4. Use these settings:

```text
Name: flowchat-server
Root Directory: server
Runtime: Node
Build Command: npm install
Start Command: npm start
Plan: Free
```

5. Click deploy.
6. Render will give you a backend URL like:

```text
https://flowchat-server.onrender.com
```

7. Test the backend URL in your browser:

```text
https://flowchat-server.onrender.com/health
```

You should see:

```json
{"ok":true}
```

## 3. Deploy Frontend On Netlify

1. Go to Netlify.
2. Click `Add new site` -> `Import an existing project`.
3. Connect the same GitHub repo.
4. Netlify should read `netlify.toml` automatically.

If Netlify asks for build settings manually, use:

```text
Base directory: client
Build command: npm run build
Publish directory: client/dist
```

5. Add this environment variable in Netlify:

```text
VITE_SERVER_URL=https://YOUR-RENDER-BACKEND.onrender.com
```

Example:

```text
VITE_SERVER_URL=https://flowchat-server.onrender.com
```

6. Deploy the site.
7. Netlify will give you a frontend URL like:

```text
https://flowchat.netlify.app
```

## 4. Allow Netlify To Connect To Render

Now go back to Render and set the frontend URL as an allowed origin.

1. Open your Render backend service.
2. Go to `Environment`.
3. Add:

```text
CLIENT_ORIGIN=https://YOUR-NETLIFY-SITE.netlify.app
```

Example:

```text
CLIENT_ORIGIN=https://flowchat.netlify.app
```

If you later add a custom domain, include both URLs separated by commas:

```text
CLIENT_ORIGIN=https://flowchat.netlify.app,https://www.yourdomain.com
```

4. Redeploy the Render backend.

## 5. Final Test

1. Open the Netlify frontend URL.
2. The top/status UI should show the backend as connected.
3. Create a room.
4. Open the room code in another browser/incognito window.
5. Confirm both users can join, take turns, request more time, and export an image.

## Troubleshooting

### Frontend shows backend offline

Check Netlify environment variables:

```text
VITE_SERVER_URL=https://YOUR-RENDER-BACKEND.onrender.com
```

Then redeploy the Netlify site.

### Render logs show CORS errors

Make sure Render has:

```text
CLIENT_ORIGIN=https://YOUR-NETLIFY-SITE.netlify.app
```

Then redeploy the Render backend.

### The first connection is slow

That is normal on Render Free. The service may be waking up.

### Rooms disappear

That is expected on the current free demo architecture. Rooms are in memory and disappear when the server restarts or sleeps.
