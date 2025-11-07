import { useState, useEffect } from "react";
import { Line } from "react-chartjs-2";
import "chart.js/auto";
import './App.css';

function App() {
  const [ticker, setTicker] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [activeTab, setActiveTab] = useState("Returns");
  const [chartData, setChartData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState({
    price: "-",
    change7d: "-",
    volatility: "-",
    volume: "-"
  });
  const [latestData, setLatestData] = useState(null);
  const [riskSummary, setRiskSummary] = useState({
    maxDrawdown: '-',
    atr: '-',
    sharpe: '-',
    vol: '-'
  });
  const [useSample, setUseSample] = useState(false);
  const [dataSource, setDataSource] = useState(''); // '', 'live', 'cached', 'sample'
  const [sampleNote, setSampleNote] = useState("");
  

  const handleAnalyze = async () => {
    if (!ticker) return;
    setLoading(true);
    setChartData(null);
    // clear any previous error
    setError(null);
    try {
      // If user provided a date range, request that exact range from the backend.
      if (startDate && endDate) {
        const s = new Date(startDate);
        const e = new Date(endDate);
        if (isNaN(s) || isNaN(e) || s > e) {
          setError('Invalid date range: ensure start date is before or equal to end date');
          setLoading(false);
          return;
        }
      }

  const params = [];
      if (startDate) params.push(`start=${startDate}`);
      if (endDate) params.push(`end=${endDate}`);
      // if no explicit date range, default to days=30
      if (!startDate && !endDate) params.push(`days=30`);
  if (useSample) params.push(`sample=1`);
  const url = `http://localhost:5555/api/stock/${ticker}${params.length ? '?' + params.join('&') : ''}`;
      const response = await fetch(url);
      if (!response.ok) {
        // try to parse error json
        let errBody = null;
        try { errBody = await response.json(); } catch (e) { errBody = { message: 'unknown error' }; }
        const msg = errBody && errBody.error ? `${errBody.error}${errBody.detail ? ': ' + errBody.detail : ''}` : JSON.stringify(errBody);
        setError(msg);
        setLoading(false);
        return;
      }

      const actualStart = response.headers.get('x-data-start');
      const actualEnd = response.headers.get('x-data-end');
  const usedSample = response.headers.get('x-used-sample');
  const usedCachedLive = response.headers.get('x-used-cached-live');
  const usedLive = response.headers.get('x-used-live');
  const upstreamNote = response.headers.get('x-upstream-note');
      const data = await response.json();
  setSampleNote(upstreamNote || "");
  setLatestData(data);
  if (usedSample) setDataSource('sample');
  else if (usedCachedLive) setDataSource('cached');
  else if (usedLive) setDataSource('live');
  else setDataSource('live');
      if (!data || data.length === 0) {
        setChartData(null);
        setLoading(false);
        return;
      }

      // If server clamped the requested range, inform the user
      if ((startDate || endDate) && actualStart) {
        // If actualStart is later than requested start, notify user
        if (startDate && actualStart > startDate) {
          setError(`Data only available from ${actualStart} to ${actualEnd || actualStart}. Showing available range.`);
        }
      }

      // backend returns data already filtered/limited; use it directly
      const dates = data.map(d => d.date);
      const closes = data.map(d => d.close);
      const returns = closes.map((price, i) => i === 0 ? 0 : ((price - closes[i - 1]) / closes[i - 1]) * 100);

      const currentPrice = closes[closes.length - 1];
      const sevenDaysAgo = closes[Math.max(closes.length - 7, 0)];
      const change7d = sevenDaysAgo ? (((currentPrice - sevenDaysAgo) / sevenDaysAgo) * 100).toFixed(2) : "0.00";
      const volatility = returns.length > 0 ? (Math.sqrt(returns.reduce((acc, r) => acc + r ** 2, 0) / returns.length)).toFixed(2) : "0.00";
      const avgVolume = Math.round(data.reduce((sum, d) => sum + (d.volume || 0), 0) / data.length);

      setSummary({
        price: `$${Number(currentPrice).toFixed(2)}`,
        change7d: `${change7d}%`,
        volatility: `${volatility}%`,
        volume: avgVolume.toLocaleString()
      });

      setChartData({
        labels: dates,
        datasets: [
          {
            label: `${ticker.toUpperCase()} Returns (%)`,
            data: returns,
            borderColor: "rgb(75,192,192)",
            tension: 0.3,
          },
        ],
      });

      // store raw data for later metric calculations
      setLatestData(data);

    } catch (err) {
      console.error("Failed to fetch data:", err);
      setChartData(null);
    } finally {
      setLoading(false);
    }
  };

  // error state to show backend / fetch errors
  const [error, setError] = useState(null);

  const displayData = chartData || { labels: [], datasets: [] };

  // Helper functions for risk metrics
  const pct = (v) => (typeof v === 'number' ? `${(v * 100).toFixed(2)}%` : v);
  const computeMaxDrawdown = (data) => {
    if (!data || data.length === 0) return '-';
    let peak = -Infinity;
    let maxDd = 0;
    for (const d of data) {
      const price = d.close;
      if (price > peak) peak = price;
      const dd = (peak - price) / peak;
      if (dd > maxDd) maxDd = dd;
    }
    return `${(maxDd * 100).toFixed(2)}%`;
  };

  const computeATR = (data, period = 14) => {
    if (!data || data.length === 0) return '-';
    // data assumed chronological oldest-first
    const trs = [];
    for (let i = 0; i < data.length; i++) {
      const h = data[i].high;
      const l = data[i].low;
      const prevClose = i > 0 ? data[i - 1].close : data[i].close;
      const tr = Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose));
      trs.push(tr);
    }
    const window = Math.min(period, trs.length);
    if (window === 0) return '-';
    const slice = trs.slice(-window);
    const atr = slice.reduce((s, v) => s + v, 0) / slice.length;
    return `$${atr.toFixed(2)}`;
  };

  const computeSharpe = (data, riskFree = 0) => {
  if (!data || data.length < 2) return '-';

  // Calculate daily returns
  const returns = [];
  for (let i = 1; i < data.length; i++) {
    const dailyReturn = (data[i].close - data[i - 1].close) / data[i - 1].close;
    returns.push(dailyReturn);
  }

  // Mean daily return
  const meanReturn = returns.reduce((sum, r) => sum + r, 0) / returns.length;

  // Excess mean return (subtract daily risk-free rate)
  const dailyRiskFree = riskFree / 252; // riskFree assumed annual
  const excessReturn = meanReturn - dailyRiskFree;

  // Standard deviation of returns
  const mean = meanReturn;
  const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1);
  const sd = Math.sqrt(variance);

  if (sd === 0) return '-';

  // Annualize Sharpe Ratio
  const sharpe = (excessReturn / sd) * Math.sqrt(252);
  return sharpe.toFixed(2);
};





  const computeAnnualVol = (data) => {
    if (!data || data.length < 2) return '-';
    const returns = [];
    for (let i = 1; i < data.length; i++) returns.push((data[i].close - data[i - 1].close) / data[i - 1].close);
    const meanAbs = returns.reduce((s, r) => s + Math.abs(r), 0) / returns.length;
    let normReturns = returns;
    if (meanAbs > 0.1) normReturns = returns.map(r => r / 100);
    const mean = normReturns.reduce((s, r) => s + r, 0) / normReturns.length;
    const variance = normReturns.reduce((s, r) => s + (r - mean) ** 2, 0) / (normReturns.length);
    const sd = Math.sqrt(variance);
    const ann = sd * Math.sqrt(252) * 100; // percent
    return `${ann.toFixed(2)}%`;
  };

  // Recompute summaries when latestData or activeTab changes
  useEffect(() => {
    if (!latestData) return;
    // Returns / overview summary
    try {
      const closes = latestData.map(d => d.close);
      const currentPrice = closes[closes.length - 1];
      const sevenDaysAgo = closes[Math.max(closes.length - 7, 0)];
      const change7d = sevenDaysAgo ? (((currentPrice - sevenDaysAgo) / sevenDaysAgo) * 100).toFixed(2) : "0.00";
      const returns = closes.map((p, i) => i === 0 ? 0 : ((p - closes[i - 1]) / closes[i - 1]) * 100);
      const volatility = returns.length > 0 ? (Math.sqrt(returns.reduce((acc, r) => acc + r ** 2, 0) / returns.length)).toFixed(2) : "0.00";
      const avgVolume = Math.round(latestData.reduce((sum, d) => sum + (d.volume || 0), 0) / latestData.length);
      setSummary({
        price: `$${Number(currentPrice).toFixed(2)}`,
        change7d: `${change7d}%`,
        volatility: `${volatility}%`,
        volume: avgVolume.toLocaleString()
      });
    } catch (e) {
      // ignore
    }

    // Risk metrics
    try {
      // ensure chronological oldest-first
      const chron = [...latestData];
      const maxDd = computeMaxDrawdown(chron);
      const atr = computeATR(chron, 14);
      const sharpe = computeSharpe(chron, 0);
      const annVol = computeAnnualVol(chron);
      setRiskSummary({ maxDrawdown: maxDd, atr, sharpe, vol: annVol });
    } catch (e) {
      // ignore
    }
  }, [latestData, activeTab]);

  return (
    <div className="app-container">
      {/* Navbar */}
      <nav className="navbar">
        <div className="nav-left">
          <span>Dashboard</span>
          <span>Upload CSV</span>
          <span>My Stocks</span>
          <span>Settings</span>
        </div>
        <div className="nav-right"><span>Sahil</span></div>
      </nav>

      {/* Input */}
      <div className="input-group">
        <input
          type="text"
          placeholder="Enter ticker (e.g., AAPL)"
          value={ticker}
          onChange={(e) => setTicker(e.target.value.toUpperCase())}
        />
        <div className="date-inputs">
          <label>
            From
            <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </label>
          <label>
            To
            <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </label>
          <button className="clear-dates" onClick={() => { setStartDate(""); setEndDate(""); }}>Clear</button>
        </div>
        <label style={{ marginRight: 12, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={useSample} onChange={(e) => setUseSample(e.target.checked)} />
          Confirm
        </label>
        <button onClick={handleAnalyze} disabled={loading}>
          {loading ? "Loading..." : "Analyze"}
        </button>
      </div>

      {/* Tabs */}
      <div className="tabs-container">
        {["Returns", "Risk Metrics"].map(tab => (
          <button
            key={tab}
            className={activeTab === tab ? "active" : ""}
            onClick={() => setActiveTab(tab)}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* Summary Cards */}
      <div className="summary-cards">
        {activeTab === 'Risk Metrics' ? (
          <>
            <div className="summary-card"><h4>Max Drawdown</h4><p>{riskSummary.maxDrawdown}</p></div>
            <div className="summary-card"><h4>Average True Range (ATR)</h4><p>{riskSummary.atr}</p></div>
            <div className="summary-card"><h4>Sharpe Ratio</h4><p>{riskSummary.sharpe}</p></div>
            <div className="summary-card"><h4>Volatility (Ann.)</h4><p>{riskSummary.vol}</p></div>
          </>
        ) : (
          <>
            <div className="summary-card"><h4>Current Price</h4><p>{summary.price}</p></div>
            <div className="summary-card"><h4>Change % (7d)</h4><p>{summary.change7d}</p></div>
            <div className="summary-card"><h4>Volatility</h4><p>{summary.volatility}</p></div>
            <div className="summary-card"><h4>Avg Volume</h4><p>{summary.volume}</p></div>
          </>
        )}
      </div>

      {/* Chart */}
      <div className="chart-container">
        {error && <div className="error-box">Error: {error}</div>}
        {dataSource === 'sample' && (
          <div className="sample-banner" style={{ background: '#fff4e5', border: '1px solid #ffd499', padding: 8, marginBottom: 8 }}>
            Showing sample/demo data from the local CSV. {sampleNote ? `Note: ${sampleNote}` : ''}
          </div>
        )}
        {dataSource === 'cached' && (
          <div className="sample-banner" style={{ background: '#eef7ff', border: '1px solid #bfe0ff', padding: 8, marginBottom: 8 }}>
            Showing last-known live data cached locally (upstream unavailable). {sampleNote ? `Note: ${sampleNote}` : ''}
          </div>
        )}
        {chartData ? <Line data={displayData} /> : <p>Enter a ticker and click Analyze</p>}
      </div>
    </div>
  );
}

export default App;
