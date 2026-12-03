const assert = require('assert');
const dns = require('dns');
const http = require('http');
const net = require('net');
const { createRecipeApp } = require('../src/recipeApp');

process.env.NODE_ENV = 'test';

function makeRawRequest(port, options, body = null) {
  return new Promise((resolve, reject) => {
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
          let json = null;
          try {
            json = data ? JSON.parse(data) : null;
          } catch {
            json = data;
          }
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: json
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

async function runNetworkingTests() {
  console.log('--- Recipe Planning App: Networking & HTTP Debugging Test Suite ---\n');
  let passed = 0;

  // Test 1: DNS Resolution
  {
    const resolved = await dns.promises.lookup('localhost');
    assert.ok(resolved.address === '127.0.0.1' || resolved.address === '::1');
    console.log(`✔ Passed: DNS lookup resolves localhost -> ${resolved.address}`);
    passed++;
  }

  // Test 2: Reproduced TCP Connection Failure (ECONNREFUSED)
  {
    const closedPort = await getClosedPort();
    let capturedErr = null;
    try {
      await makeRawRequest(closedPort, { path: '/api/substitutions', method: 'GET' });
    } catch (err) {
      capturedErr = err;
    }
    assert.ok(capturedErr, 'Expected TCP connection error against closed port');
    assert.strictEqual(capturedErr.code, 'ECONNREFUSED');
    console.log('✔ Passed (Failure Reproduction): Closed port triggers ECONNREFUSED during TCP handshake');
    passed++;
  }

  // Test 3: Reproduced CORS Preflight Failure (when CORS middleware is omitted)
  {
    const { app } = createRecipeApp({ corsEnabled: false });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const res = await makeRawRequest(server.address().port, {
        path: '/api/grocery-lists/list-101/substitute',
        method: 'OPTIONS',
        headers: {
          Origin: 'http://localhost:5173',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'authorization, content-type'
        }
      });
      // Express 5 default route OPTIONS handler responds 200 with Allow: POST,
      // but omits Access-Control-Allow-Origin / Allow-Headers, causing browser CORS failure
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.headers['access-control-allow-origin'], undefined);
      assert.strictEqual(res.headers['access-control-allow-headers'], undefined);
      console.log('✔ Passed (Failure Reproduction): Missing CORS middleware returns 200 Allow: POST without Access-Control-Allow-Origin (browser blocks POST)');
      passed++;
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  // Tests 4-7: Fixed CORS & Full Request Path with Edge Cases
  {
    const { app } = createRecipeApp({ corsEnabled: true });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      // Test 4: Valid CORS Preflight for authenticated grocery list substitution
      {
        const res = await makeRawRequest(port, {
          path: '/api/grocery-lists/list-101/substitute',
          method: 'OPTIONS',
          headers: {
            Origin: 'http://localhost:5173',
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'authorization, content-type'
          }
        });
        assert.strictEqual(res.statusCode, 204);
        assert.strictEqual(res.headers['access-control-allow-origin'], 'http://localhost:5173');
        assert.strictEqual(res.headers['vary'], 'Origin');
        assert.ok(res.headers['access-control-allow-headers'].includes('Authorization'));
        console.log('✔ Passed: Preflight OPTIONS returns 204 with Access-Control-Allow-Origin and Vary: Origin');
        passed++;
      }

      // Test 5: End-to-End Browser Request Path (Login + Substitution + Substitutions Catalog)
      {
        const loginRes = await makeRawRequest(
          port,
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
        assert.strictEqual(loginRes.statusCode, 200);
        assert.strictEqual(loginRes.headers['access-control-allow-origin'], 'http://localhost:5173');
        const token = loginRes.body.data.token;

        const subRes = await makeRawRequest(
          port,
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
        assert.strictEqual(subRes.statusCode, 201);
        assert.strictEqual(subRes.headers['access-control-allow-origin'], 'http://localhost:5173');
        assert.strictEqual(subRes.headers['vary'], 'Origin');

        const catalogRes = await makeRawRequest(port, {
          path: '/api/substitutions?ingredient=buttermilk',
          method: 'GET',
          headers: { Origin: 'http://localhost:5173' }
        });
        assert.strictEqual(catalogRes.statusCode, 200);
        assert.strictEqual(catalogRes.body.count, 1);
        console.log('✔ Passed: End-to-end authenticated substitution and catalog filter succeed with CORS headers');
        passed++;
      }

      // Test 6: Edge Case 1 - Untrusted Origin blocked cleanly on Preflight & omitted on GET
      {
        const preflightRes = await makeRawRequest(port, {
          path: '/api/grocery-lists/list-101/substitute',
          method: 'OPTIONS',
          headers: {
            Origin: 'https://evil-scraper.example',
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'authorization, content-type'
          }
        });
        assert.strictEqual(preflightRes.statusCode, 403);
        assert.strictEqual(preflightRes.body.error.code, 'CORS_ORIGIN_NOT_ALLOWED');
        assert.strictEqual(preflightRes.headers['access-control-allow-origin'], undefined);

        const getRes = await makeRawRequest(port, {
          path: '/api/substitutions',
          method: 'GET',
          headers: { Origin: 'https://evil-scraper.example' }
        });
        assert.strictEqual(getRes.headers['access-control-allow-origin'], undefined);
        assert.strictEqual(getRes.headers['vary'], 'Origin');
        console.log('✔ Passed (Edge Case): Untrusted origin blocked on preflight (403) and omitted from Allow-Origin');
        passed++;
      }

      // Test 7: Edge Case 2 - Allowed origin sending disallowed custom preflight header
      {
        const res = await makeRawRequest(port, {
          path: '/api/grocery-lists/list-101/substitute',
          method: 'OPTIONS',
          headers: {
            Origin: 'http://localhost:5173',
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'authorization, x-debug-bypass'
          }
        });
        assert.strictEqual(res.statusCode, 403);
        assert.strictEqual(res.body.error.code, 'CORS_HEADER_NOT_ALLOWED');
        console.log('✔ Passed (Edge Case): Disallowed custom preflight header rejected with 403 CORS_HEADER_NOT_ALLOWED');
        passed++;
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  console.log(`\nAll ${passed} networking & HTTP debugging tests passed successfully!`);
}

runNetworkingTests().catch((err) => {
  console.error('Networking test failed:', err);
  process.exit(1);
});
