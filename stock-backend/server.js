// server.js
import 'dotenv/config'; // load .env into process.env
import express from "express";
import cors from "cors";
import fetch from "node-fetch"; // node-fetch v3 (ESM)
import process from "process";
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// Determine the directory of this server file so asset paths are correct regardless of CWD.
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// Use 5555 by default to avoid conflicts with system services (macOS may reserve 5000)
const PORT = process.env.PORT ? Number(process.env.PORT) : 5555;
const API_KEY = process.env.ALPHA_VANTAGE_KEY; // must be provided via env (.env for local dev)

app.use(cors()); // allow all origins

// Simple in-memory cache to reduce rate-limit issues (very small, for dev only)
const cache = new Map(); // key -> { ts, data }
const CACHE_TTL_MS = 60 * 1000; // 60s
// Directory to persist last-successful live responses per ticker so the server can serve
// cached live data after upstream failures or restarts.
const PERSIST_DIR = path.join(__dirname, 'cache');
try { fs.mkdirSync(PERSIST_DIR, { recursive: true }); } catch (e) { /* ignore */ }

const liveCacheFile = (sym) => path.join(PERSIST_DIR, `${sym.toUpperCase()}.json`);
const saveLiveCache = async (sym, data) => {
  try {
    await fs.promises.writeFile(liveCacheFile(sym), JSON.stringify({ ts: Date.now(), data }), 'utf8');
  } catch (e) {
    console.warn('Failed to persist live cache for', sym, e && e.message);
  }
};
const loadLiveCache = async (sym) => {
  try {
    const txt = await fs.promises.readFile(liveCacheFile(sym), 'utf8');
    const parsed = JSON.parse(txt);
    return parsed && parsed.data ? parsed.data : null;
  } catch (e) {
    return null;
  }
};

// Helper: load sample CSV for a ticker if present under ./data/sample-<TICKER>.csv
const loadSampleCSV = async (sym) => {
  try {
    const file = path.join(__dirname, 'data', `sample-${sym.toUpperCase()}.csv`);
    const txt = await fs.promises.readFile(file, 'utf8');
    // CSV format: date,open,high,low,close,volume
    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length <= 1) return null; // no data
    const rows = lines.slice(1).map(line => {
      const [date, open, high, low, close, volume] = line.split(',').map(s => s.trim());
      return {
        date,
        close: parseFloat(close),
        open: parseFloat(open),
        high: parseFloat(high),
        low: parseFloat(low),
        volume: parseInt(volume, 10)
      };
    });
    // CSV likely in chronological order (oldest-first); ensure oldest-first
    return rows;
  } catch (e) {
    return null;
  }
};

// Background retry state to avoid parallel retry storms
const retryState = new Map(); // sym -> { attempts, nextDelayMs }
const scheduleRefetch = (sym) => {
  if (retryState.has(sym)) return; // already scheduled
  retryState.set(sym, { attempts: 0, nextDelayMs: 30 * 1000 });
  const attempt = async () => {
    const state = retryState.get(sym);
    if (!state) return;
    try {
      console.log(`🔁 Background retry: fetching live data for ${sym} (attempt ${state.attempts + 1})`);
  const currentKey = process.env.ALPHA_VANTAGE_KEY || API_KEY;
  const url = `https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=${sym}&apikey=${currentKey}&outputsize=compact`;
      const r = await fetch(url);
      if (!r.ok) throw new Error('Bad status ' + r.status);
      const d = await r.json();
      if (d['Time Series (Daily)']) {
        const entries = Object.entries(d['Time Series (Daily)']).slice(0, 100).reverse();
        const parsed = entries.map(([date, values]) => ({ date, close: parseFloat(values['4. close']), open: parseFloat(values['1. open']), high: parseFloat(values['2. high']), low: parseFloat(values['3. low']), volume: parseInt(values['5. volume'], 10) }));
        await saveLiveCache(sym, parsed);
        console.log(`✅ Background retry: saved live cache for ${sym}`);
        retryState.delete(sym);
        return;
      }
      // Upstream still not returning time series
      state.attempts += 1;
      state.nextDelayMs = Math.min(state.nextDelayMs * 2, 15 * 60 * 1000); // cap at 15m
      setTimeout(attempt, state.nextDelayMs);
    } catch (err) {
      const state = retryState.get(sym);
      if (!state) return;
      state.attempts += 1;
      state.nextDelayMs = Math.min(state.nextDelayMs * 2, 15 * 60 * 1000);
      console.warn(`Background retry for ${sym} failed:`, err && err.message);
      setTimeout(attempt, state.nextDelayMs);
    }
  };
  // kick off first attempt shortly
  setTimeout(attempt, 1000);
};

app.get("/api/stock/:ticker", async (req, res) => {
  // If there's no API key, allow requests only when the client explicitly asks for sample data.
  if (!API_KEY && !(req.query.sample === '1' || req.query.sample === 'true')) {
    // Fail fast with a clear message; do not expose any key value.
    return res.status(500).json({ error: "Server misconfigured: ALPHA_VANTAGE_KEY not set. To use live data set ALPHA_VANTAGE_KEY in .env, or request sample data with ?sample=1" });
  }
  const { ticker } = req.params;
  const days = req.query.days ? Number(req.query.days) : undefined;
  const start = req.query.start; // ISO date YYYY-MM-DD
  const end = req.query.end; // ISO date YYYY-MM-DD
  const cacheKey = `${ticker.toUpperCase()}::${days || ''}::${start || ''}::${end || ''}`;

  console.log(`📩 Received request for ticker: ${ticker} (days=${days})`);

  // If client explicitly requested sample data, serve it immediately and skip cached live data.
  if (req.query.sample === '1' || req.query.sample === 'true') {
    const sample = await loadSampleCSV(ticker);
    if (sample) {
      console.log(`🔬 Serving sample CSV for ${ticker} by explicit request`);
      res.set('X-Used-Sample', 'true');
      cache.set(cacheKey, { ts: Date.now(), data: sample });
      return res.json(sample);
    }
    // fall through to cache/upstream if no sample file
  }

  // Check cache (skip only when sample explicitly asked for)
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    console.log(`♻️  Returning cached data for ${cacheKey}`);
    return res.json(cached.data);
  }

  // If client requested a specific date range (or many days), ask Alpha Vantage for the full output
  // so we can filter accurately. Default Alpha Vantage response is 'compact' (~100 points).
  const needFullOutput = Boolean(start || end);
  const url = `https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=${ticker}&apikey=${API_KEY}${needFullOutput ? '&outputsize=full' : ''}`;
  console.log("🌍 Fetching:", url);



  try {
    const response = await fetch(url);
    console.log("✅ Fetch response status:", response.status);

    if (!response.ok) {
      console.error("❌ API returned bad status", response.status);
      return res.status(502).json({ error: `Bad response from upstream (${response.status})` });
    }

    const data = await response.json();

    // Alpha Vantage can return Note, Information or Error Message instead of the time series.
    if (data.Note || data.Information) {
      const note = data.Note || data.Information;
      console.warn("⚠️ Alpha Vantage usage note:", note);
      // Schedule background refetch attempts so the server can recover automatically when upstream recovers.
      scheduleRefetch(ticker);
      // If there's a previously saved live cache, prefer that (it's more realistic than sample data).
      const cachedLive = await loadLiveCache(ticker);
      if (cachedLive) {
        res.set('X-Used-Cached-Live', 'true');
        res.set('X-Upstream-Note', String(note).slice(0, 200));
        cache.set(cacheKey, { ts: Date.now(), data: cachedLive });
        return res.json(cachedLive);
      }
      // If client explicitly asked for sample data via ?sample=1, prefer that.
      if (req.query.sample === '1' || req.query.sample === 'true') {
        const sample = await loadSampleCSV(ticker);
        if (sample) {
          res.set('X-Used-Sample', 'true');
          res.set('X-Upstream-Note', String(note).slice(0, 200));
          cache.set(cacheKey, { ts: Date.now(), data: sample });
          return res.json(sample);
        }
      }
      // If sample CSV exists, fall back to it automatically so devs can continue working.
      const autoSample = await loadSampleCSV(ticker);
      if (autoSample) {
        res.set('X-Used-Sample', 'true');
        res.set('X-Upstream-Note', String(note).slice(0, 200));
        cache.set(cacheKey, { ts: Date.now(), data: autoSample });
        return res.json(autoSample);
      }
      return res.status(429).json({ error: "Rate limit or usage note from API", detail: note });
    }

    if (data["Error Message"]) {
      console.warn("❌ Alpha Vantage error message:", data["Error Message"]);
      return res.status(400).json({ error: "Invalid request to upstream API", detail: data["Error Message"] });
    }

    const series = data["Time Series (Daily)"];
    if (!series) {
      console.error("⚠️ Missing 'Time Series (Daily)' in data. Keys:", Object.keys(data));
      // If we have a sample CSV, fall back to it.
      const sample = await loadSampleCSV(ticker);
      if (sample) {
        res.set('X-Used-Sample', 'true');
        cache.set(cacheKey, { ts: Date.now(), data: sample });
        return res.json(sample);
      }
      return res.status(404).json({ error: "No time series data found for this ticker", rawKeys: Object.keys(data) });
    }

    // Object.entries(series) is most-recent-first. We'll support three modes:
    // 1) If start/end provided: filter entries by date range (inclusive) and return chronological order.
    // 2) Else if days provided: take most recent `days` entries.
    // 3) Else: default to 30 days.
    const allEntries = Object.entries(series); // [ [date, values], ... ] most-recent-first
    let entries = [];
    if (start || end) {
      // validate dates if both present
      if (start && end && start > end) {
        return res.status(400).json({ error: 'Invalid date range: start > end' });
      }
      entries = allEntries.filter(([date]) => {
        if (start && date < start) return false;
        if (end && date > end) return false;
        return true;
      }).reverse(); // make chronological (oldest-first)
    } else {
      const take = typeof days === 'number' && !Number.isNaN(days) ? days : 30;
      entries = allEntries.slice(0, take).reverse();
    }


    const parsed = entries.map(([date, values]) => ({
      date,
      close: parseFloat(values["4. close"]),
      open: parseFloat(values["1. open"]),
      high: parseFloat(values["2. high"]),
      low: parseFloat(values["3. low"]),
      volume: parseInt(values["5. volume"], 10),
    }));

    // cache result in-memory and persist as last-successful live dataset
    cache.set(cacheKey, { ts: Date.now(), data: parsed });
    saveLiveCache(ticker, parsed).catch(() => {});
    // Mark that this is live data
    res.set('X-Used-Live', 'true');

    console.log(`✅ Sending ${parsed.length} entries for ${ticker}`);
    // Expose the actual date range included in the payload via headers so clients can detect clamping.
    if (parsed.length > 0) {
      res.set('X-Data-Start', parsed[0].date);
      res.set('X-Data-End', parsed[parsed.length - 1].date);
    }
    res.json(parsed);

  } catch (err) {
    console.error("💥 Server error while fetching upstream:", err && err.message ? err.message : err);
    res.status(500).json({ error: "Internal server error", detail: err && err.message ? err.message : String(err) });
  }
});

app.listen(PORT, () => console.log(`🚀 Server running at http://localhost:${PORT}`));

// On startup: preload any persisted live caches into the in-memory cache (for default days=30 queries)
(async () => {
  try {
    const files = await fs.promises.readdir(PERSIST_DIR);
    const tickers = files.filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/i, ''));
    for (const t of tickers) {
      const data = await loadLiveCache(t);
      if (data && Array.isArray(data)) {
        const cacheKey = `${t.toUpperCase()}::30::::`;
        cache.set(cacheKey, { ts: Date.now(), data });
        console.log(`♻️  Preloaded persisted live cache for ${t}`);
      }
    }
    // If an API key is available, schedule background refetches for persisted tickers
    if (process.env.ALPHA_VANTAGE_KEY) {
      for (const t of tickers) {
        scheduleRefetch(t);
      }
    } else {
      console.log('No ALPHA_VANTAGE_KEY on startup; background refetches will wait until key is present');
    }
  } catch (e) {
    // ignore
  }
})();

// Endpoint to force an immediate live refresh for a ticker (admin/dev convenience)
app.post('/api/stock/:ticker/refresh', async (req, res) => {
  const { ticker } = req.params;
  const currentKey = process.env.ALPHA_VANTAGE_KEY || API_KEY;
  if (!currentKey) return res.status(400).json({ error: 'No ALPHA_VANTAGE_KEY configured; cannot refresh live data' });
  try {
    const url = `https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=${ticker}&apikey=${currentKey}&outputsize=compact`;
    const r = await fetch(url);
    if (!r.ok) return res.status(502).json({ error: `Bad upstream status ${r.status}` });
    const d = await r.json();
    if (d['Time Series (Daily)']) {
      const entries = Object.entries(d['Time Series (Daily)']).slice(0, 100).reverse();
      const parsed = entries.map(([date, values]) => ({ date, close: parseFloat(values['4. close']), open: parseFloat(values['1. open']), high: parseFloat(values['2. high']), low: parseFloat(values['3. low']), volume: parseInt(values['5. volume'], 10) }));
      await saveLiveCache(ticker, parsed);
      const cacheKey = `${ticker.toUpperCase()}::30::::`;
      cache.set(cacheKey, { ts: Date.now(), data: parsed });
      return res.json({ message: 'refreshed', entries: parsed.length });
    }
    return res.status(502).json({ error: 'Upstream did not return time series', keys: Object.keys(d) });
  } catch (err) {
    return res.status(500).json({ error: err && err.message ? err.message : String(err) });
  }
});
