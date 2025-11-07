# Stock Backend

This is the backend proxy that fetches stock time series data from Alpha Vantage.

## Local development

1. Copy `.env.example` to `.env` and add your API key:

   ```bash
   cp .env.example .env
   # edit .env and set ALPHA_VANTAGE_KEY=your_real_key
   ```

2. Install dependencies and start the server:

   ```bash
   cd /Users/sahilnambiar/Projects/stock_database/stock-backend
   npm install
   node server.js
   ```

The server listens on the port defined by `PORT` in `.env` (defaults to 5555).

## Production / Hosting

Do NOT commit `.env` to your repository. Instead, configure the environment variable `ALPHA_VANTAGE_KEY` using your host's secret or environment variable system (Vercel, Heroku, Render, Docker, Kubernetes, etc.).

Examples:

- Heroku:
  ```bash
  heroku config:set ALPHA_VANTAGE_KEY=your_real_key -a your-app-name
  ```

- Docker:
  ```bash
  docker run -e ALPHA_VANTAGE_KEY=your_real_key -p 5555:5555 your-image
  ```

The backend reads `process.env.ALPHA_VANTAGE_KEY` so no code changes are required for hosting.
