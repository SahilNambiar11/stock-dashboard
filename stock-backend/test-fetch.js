// test-fetch.js
import fetch from "node-fetch";
import process from "process";

const API_KEY = process.env.ALPHA_VANTAGE_KEY || "ZKLVK06Y38H7KFOI";

async function getStockData(ticker) {
  try {
    const url = `https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=${ticker}&apikey=${API_KEY}`;
    const response = await fetch(url);

    console.log("HTTP status:", response.status);

    const data = await response.json();
    console.log("Raw JSON keys:", Object.keys(data));

    if (data.Note) {
      console.warn("Alpha Vantage Note:", data.Note);
      return;
    }

    const timeSeries = data["Time Series (Daily)"];
    if (!timeSeries) {
      console.log("No time series data found. Full payload keys:", Object.keys(data));
      return;
    }

    const dates = Object.keys(timeSeries);
    console.log(`Total entries: ${dates.length}`);
    console.log(`Newest date: ${dates[0]}, Oldest date: ${dates[dates.length-1]}`);
    console.log("Sample data (first 5 entries):");
    dates.slice(0, 5).forEach(date => {
      console.log(date, timeSeries[date]);
    });

  } catch (err) {
    console.error("Fetch failed:", err && err.message ? err.message : err);
  }
}

// Replace "AAPL" with any ticker you want or pass via CLI args
const ticker = process.argv[2] || "AAPL";
getStockData(ticker);
