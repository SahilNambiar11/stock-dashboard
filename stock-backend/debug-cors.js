import http from 'http';

const options = {
  hostname: 'localhost',
  port: 5000,
  port: 5555,
  path: '/api/stock/AAPL',
  method: 'GET',
};

const req = http.request(options, (res) => {
  console.log(`STATUS: ${res.statusCode}`);
  console.log('HEADERS:');
  console.log(res.headers);
  let body = '';
  res.on('data', (chunk) => { body += chunk; });
  res.on('end', () => {
    console.log('BODY (first 500 chars):');
    console.log(body.slice(0, 500));
  });
});

req.on('error', (e) => {
  console.error(`problem with request: ${e.message}`);
});

req.end();
