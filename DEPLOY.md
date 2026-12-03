# Deploying Kshri Flow to Production

**Kshri Flow** is a full-stack TypeScript automation & bidirectional Model Context Protocol (MCP) platform powered by Express, React 19, Vite, WebSockets/SSE, Firebase Auth + Firestore, and `@modelcontextprotocol/sdk`.

This guide walks through configuring secrets, deploying as a single container on **Google Cloud Run**, or deploying with a split **Render (Backend API) + Vercel (Frontend SPA)** architecture.

---

## 1. Environment Variables Reference

Configure these environment variables in your hosting provider's Secrets / Environment panel (never commit real secrets to Git):

| Variable | Required | Description |
| :--- | :---: | :--- |
| `GEMINI_API_KEY` | **Yes** | Google Gemini API key used server-side by `AI Agent`, `LLM Chain`, and `Vector Store RAG` nodes. |
| `ENCRYPTION_MASTER_KEY` | **Yes** | 32-byte hex key (`openssl rand -hex 32`) used for AES-256-GCM encryption of all user credentials & OAuth tokens in the Credential Vault. |
| `APP_BASE_URL` | **Yes** | Public HTTPS origin of your deployed Kshri Flow instance (e.g., `https://app.kshriflow.com`). Used for OAuth redirect URIs, webhooks, and MCP configs. |
| `GOOGLE_CLIENT_ID` | Recommended | Google Cloud OAuth 2.0 Web Client ID for one-click Gmail, Google Forms, Sheets, Drive, and Calendar connections with automatic `refresh_token` rotation. |
| `GOOGLE_CLIENT_SECRET` | Recommended | Google Cloud OAuth 2.0 Web Client Secret paired with `GOOGLE_CLIENT_ID`. |
| `DATABASE_URL` | Optional | PostgreSQL or MongoDB connection string for multi-instance shared persistence (set alongside `STORAGE_DRIVER=postgres` or `STORAGE_DRIVER=mongodb`). Defaults to atomic file persistence (`STORAGE_DRIVER=file`) + Firestore sync. |
| `STORAGE_DRIVER` | Optional | `file` (default), `postgres`, or `mongodb`. |
| `STRIPE_WEBHOOK_SECRET` | Optional | Stripe signing secret (`whsec_...`) to verify `POST /api/billing/webhook/stripe` subscription events. |
| `RAZORPAY_WEBHOOK_SECRET` | Optional | Razorpay webhook secret to verify `POST /api/billing/webhook/razorpay` subscription events. |
| `NODE_ENV` | **Yes** | Set to `production` so Express serves the optimized Vite `dist/` bundle directly. |
| `PORT` | Auto | Listening port (defaults to `3000`; Cloud Run injects `8080` automatically). |

> **Generate a strong AES-256-GCM master key:**
> ```bash
> openssl rand -hex 32
> ```

---

## 2. Google Cloud OAuth 2.0 Setup (Gmail, Forms, Sheets, Drive, Calendar)

1. Open [Google Cloud Console → APIs & Services → Library](https://console.cloud.google.com/apis/library) and enable:
   - **Gmail API**
   - **Google Forms API**
   - **Google Sheets API**
   - **Google Drive API**
   - **Google Calendar API**
2. Configure the **OAuth Consent Screen** (External) and add scopes:
   - `https://www.googleapis.com/auth/gmail.send`
   - `https://www.googleapis.com/auth/gmail.readonly`
   - `https://www.googleapis.com/auth/forms.responses.readonly`
   - `https://www.googleapis.com/auth/forms.body.readonly`
   - `https://www.googleapis.com/auth/spreadsheets`
   - `https://www.googleapis.com/auth/drive.readonly`
   - `https://www.googleapis.com/auth/drive.file`
   - `https://www.googleapis.com/auth/calendar.events`
3. Create **OAuth 2.0 Client ID → Web application** and add your **Authorized Redirect URI**:
   ```text
   https://<YOUR_APP_BASE_URL>/api/oauth/google/callback
   ```
4. Copy the Client ID and Client Secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

---

## 3. Option A: Deploy to Google Cloud Run (Recommended — Single Full-Stack Service)

Cloud Run hosts both the Vite production frontend and the Node/Express + WebSocket + SSE + MCP server in one zero-ops HTTPS container.

### Step 1: Add a `Dockerfile` at the repository root

```dockerfile
FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server ./server
COPY --from=builder /app/src/shared ./src/shared
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/tsconfig.json ./tsconfig.json
EXPOSE 8080
CMD ["npx", "tsx", "server.ts"]
```

### Step 2: Store Secrets in Google Secret Manager

```bash
printf '%s' "$GEMINI_API_KEY" | gcloud secrets create kshri-gemini-key --data-file=-
openssl rand -hex 32 | gcloud secrets create kshri-encryption-key --data-file=-
printf '%s' "$GOOGLE_CLIENT_SECRET" | gcloud secrets create kshri-google-secret --data-file=-
```

### Step 3: Build & Deploy to Cloud Run

```bash
gcloud run deploy kshri-flow \
  --source . \
  --region asia-southeast1 \
  --allow-unauthenticated \
  --min-instances 1 \
  --timeout 300 \
  --session-affinity \
  --set-env-vars "NODE_ENV=production,APP_BASE_URL=https://kshri-flow-xxxxx.a.run.app,GOOGLE_CLIENT_ID=YOUR_CLIENT_ID,STORAGE_DRIVER=file" \
  --set-secrets "GEMINI_API_KEY=kshri-gemini-key:latest,ENCRYPTION_MASTER_KEY=kshri-encryption-key:latest,GOOGLE_CLIENT_SECRET=kshri-google-secret:latest"
```

> **Why `--min-instances 1` and `--timeout 300`?**
> - `--min-instances 1` keeps `node-cron` schedules and Google Forms background pollers continuously active without cold-start hibernation.
> - `--timeout 300` keeps SSE live execution streams and Streamable HTTP / SSE MCP server connections stable.
> - Configure Cloud Run's HTTP Startup/Readiness Probe to `GET /api/health`.

---

## 4. Option B: Split Deployment on Render (Backend) + Vercel (Frontend)

Use this topology if you want Vercel's global edge CDN for the React Studio UI paired with an always-on Render Web Service for the Express runner, WebSockets, Cron scheduler, and MCP server.

### Part 1: Deploy Backend on Render

1. Create a new **Web Service** in Render pointing to your repository:
   - **Runtime:** Node 22
   - **Build Command:** `npm ci && npm run build`
   - **Start Command:** `npx tsx server.ts`
   - **Health Check Path:** `/api/health`
2. Add a **Persistent Disk** mounted at `/opt/render/project/src/server/data` (or provision a **Render PostgreSQL** database and set `STORAGE_DRIVER=postgres` + `DATABASE_URL`).
3. Set Render Environment Variables:
   - `NODE_ENV=production`
   - `GEMINI_API_KEY`
   - `ENCRYPTION_MASTER_KEY`
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `APP_BASE_URL=https://api.kshriflow.com` (your Render service URL)
   - `DATABASE_URL` (optional PostgreSQL/MongoDB URI)
   - `STRIPE_WEBHOOK_SECRET` / `RAZORPAY_WEBHOOK_SECRET` (optional)

### Part 2: Deploy Frontend SPA on Vercel

1. Import the repository into Vercel:
   - **Framework Preset:** Vite
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
2. Add a `vercel.json` at the repo root to proxy `/api/*` and `/ws/*` seamlessly to your Render backend (avoiding cross-origin cookie/CORS issues):

```json
{
  "rewrites": [
    {
      "source": "/api/:path*",
      "destination": "https://<YOUR-RENDER-BACKEND>.onrender.com/api/:path*"
    },
    {
      "source": "/ws/:path*",
      "destination": "https://<YOUR-RENDER-BACKEND>.onrender.com/ws/:path*"
    },
    {
      "source": "/(.*)",
      "destination": "/index.html"
    }
  ]
}
```

3. Update `APP_BASE_URL` on Render to your public Vercel domain (`https://app.kshriflow.com`) and register `https://app.kshriflow.com/api/oauth/google/callback` in Google Cloud Console.

---

## 5. Production Security & Post-Deploy Verification Checklist

After deploying, run these quick checks against your live URL:

1. **Readiness Probe:**
   ```bash
   curl -s https://YOUR_DOMAIN/api/health | jq
   ```
   Expect `{ "status": "ok", "service": "kshri-flow", "activeCronJobs": ..., "activeWebhooks": ... }`.

2. **Webhook Rate Limiting:**
   Check that `RateLimit-Limit` and `RateLimit-Remaining` headers are returned on `POST /api/webhooks/:workflowId/:path` (60 req/min default per IP).

3. **SSRF Protection Verification:**
   Confirm `HTTP Request` nodes reject `http://169.254.169.254/latest/meta-data/` and `http://127.0.0.1:3000/api/health` with `SSRF Guard` errors.

4. **Bidirectional MCP Server Test (Claude Desktop / Cursor):**
   - Arm a workflow containing an **MCP Server Trigger** node.
   - Click **"Copy Claude Desktop / Cursor MCP Config"** in the Node Inspector.
   - Paste into `~/.cursor/mcp.json` or `claude_desktop_config.json` and verify `tools/list` and `tools/call` execute the workflow live.

5. **Firebase Security Rules:**
   Ensure `firestore.rules` is deployed (`firebase deploy --only firestore:rules`) so strict per-tenant `ownerId` isolation is enforced in production.
