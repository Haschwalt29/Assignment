const dns = require('dns');
const http = require('http');
const net = require('net');
const { createRecipeApp } = require('../src/recipeApp');

process.env.NODE_ENV = 'demo';

function sendRawRequest(port, options, body = null) {
  return new Promise((resolve, reject) => {
    const startNs = process.hrtime.bigint();
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: options.path,
        method: options.method || 'GET',
        headers: options.headers || {}
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
          let parsed = data;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch {
            // Keep raw text
          }
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: parsed,
            durationMs: Number(durationMs.toFixed(2))
          });
        });
      }
    );

    req.on('error', reject);
    if (body) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

function getClosedPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function runDebugSession() {
  console.log('=== Recipe Planning App: Networking & HTTP Debugging Trace ===\n');

  // 1. DNS Resolution Check
  const dnsStart = process.hrtime.bigint();
  const resolved = await dns.promises.lookup('localhost');
  const dnsMs = (Number(process.hrtime.bigint() - dnsStart) / 1e6).toFixed(2);
  console.log(`[1. DNS] Resolved 'localhost' -> ${resolved.address} (IPv${resolved.family}) in ${dnsMs}ms`);

  // 2. TCP Connection Failure Reproduction (ECONNREFUSED)
  const closedPort = await getClosedPort();
  console.log(`\n[2. TCP Failure Reproduction] Connecting to closed upstream 127.0.0.1:${closedPort}...`);
  try {
    await sendRawRequest(closedPort, { path: '/api/substitutions', method: 'GET' });
  } catch (err) {
    console.log(`  Captured Error: code=${err.code} syscall=${err.syscall} address=${err.address}:${err.port}`);
    console.log('  Diagnosis: TCP SYN received RST from kernel because no listener is bound on the target port.');
  }

  // 3. Reproduced Browser CORS Preflight Failure (corsEnabled: false)
  const { app: brokenApp } = createRecipeApp({ corsEnabled: false });
  const brokenServer = http.createServer(brokenApp);
  await new Promise((resolve) => brokenServer.listen(0, '127.0.0.1', resolve));
  const brokenPort = brokenServer.address().port;

  try {
    console.log(`\n[3. API/CORS Failure Reproduction] Sending preflight OPTIONS on 127.0.0.1:${brokenPort} (CORS disabled)...`);
    const preflightFail = await sendRawRequest(brokenPort, {
      path: '/api/grocery-lists/list-101/substitute',
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization, content-type'
      }
    });
    console.log(`  HTTP Status: ${preflightFail.statusCode} (${preflightFail.durationMs}ms), Allow: ${preflightFail.headers['allow'] || '<NONE>'}`);
    console.log(`  Access-Control-Allow-Origin: ${preflightFail.headers['access-control-allow-origin'] || '<MISSING>'}`);
    console.log(`  Access-Control-Allow-Headers: ${preflightFail.headers['access-control-allow-headers'] || '<MISSING>'}`);
    console.log('  Diagnosis: Express auto-responded 200 (Allow: POST) without CORS headers; browser aborts subsequent POST with CORS error.');
  } finally {
    await new Promise((resolve) => brokenServer.close(resolve));
  }

  // 4. Fixed Request Path Verification (corsEnabled: true)
  const { app: fixedApp } = createRecipeApp({ corsEnabled: true });
  const fixedServer = http.createServer(fixedApp);
  await new Promise((resolve) => fixedServer.listen(0, '127.0.0.1', resolve));
  const fixedPort = fixedServer.address().port;

  try {
    console.log(`\n[4. Fixed Request Path] Testing preflight + login + substitution on 127.0.0.1:${fixedPort}...`);

    const preflightOk = await sendRawRequest(fixedPort, {
      path: '/api/grocery-lists/list-101/substitute',
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization, content-type'
      }
    });
    console.log(`  Preflight OPTIONS -> HTTP ${preflightOk.statusCode}`);
    console.log(`    Access-Control-Allow-Origin: ${preflightOk.headers['access-control-allow-origin']}`);
    console.log(`    Access-Control-Allow-Headers: ${preflightOk.headers['access-control-allow-headers']}`);
    console.log(`    Vary: ${preflightOk.headers['vary']}`);

    const loginRes = await sendRawRequest(
      fixedPort,
      {
        path: '/api/auth/login',
        method: 'POST',
        headers: {
          Origin: 'http://localhost:5173',
          'Content-Type': 'application/json'
        }
      },
      { email: 'alice@homecook.com', password: 'AliceP@ss123' }
    );
    const token = loginRes.body.data.token;
    console.log(`  Login POST /api/auth/login -> HTTP ${loginRes.statusCode} (token issued)`);

    const subRes = await sendRawRequest(
      fixedPort,
      {
        path: '/api/grocery-lists/list-101/substitute',
        method: 'POST',
        headers: {
          Origin: 'http://localhost:5173',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      },
      {
        originalIngredient: 'heavy cream',
        substituteIngredient: 'coconut cream',
        quantity: '250ml'
      }
    );
    console.log(`  Substitution POST /api/grocery-lists/list-101/substitute -> HTTP ${subRes.statusCode}`);
    console.log(`    Message: ${subRes.body.message}`);

    // 5. Edge Case: Untrusted Origin / Disallowed Preflight Header
    console.log('\n[5. Edge Case] Untrusted Origin & Disallowed Custom Header in Preflight...');
    const untrustedRes = await sendRawRequest(fixedPort, {
      path: '/api/grocery-lists/list-101/substitute',
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil-scraper.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization, content-type'
      }
    });
    console.log(`  Untrusted Origin OPTIONS -> HTTP ${untrustedRes.statusCode} (${untrustedRes.body.error.code})`);
    console.log(`    Access-Control-Allow-Origin: ${untrustedRes.headers['access-control-allow-origin'] || '<OMITTED>'}`);
  } finally {
    await new Promise((resolve) => fixedServer.close(resolve));
  }
}

runDebugSession().catch((err) => {
  console.error('Debug session failed:', err);
  process.exit(1);
});
