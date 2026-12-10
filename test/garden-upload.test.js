const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { createGardenUploadApp, MAX_FILE_SIZE_BYTES } = require('../src/gardenUploadApp');

process.env.NODE_ENV = 'test';

function sendUpload(port, route, headers, bodyBuffer) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: route, method: 'POST', headers },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
      }
    );
    req.on('error', reject);
    if (bodyBuffer) req.write(bodyBuffer);
    req.end();
  });
}

function getReq(port, route, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: route, method: 'GET', headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'garden-upload-'));
  const { app, photos } = createGardenUploadApp({ storageDir: tmpDir });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  console.log('--- Weather-Aware Gardening Tool: Safe File Upload Test Suite ---\n');
  let passed = 0;

  try {
    // 1. Valid PNG upload with non-user-controlled filename
    const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
    const res1 = await sendUpload(
      port,
      '/api/garden/plots/plot-tomato-north/photos',
      {
        'x-gardener-id': 'gardener-1',
        'x-filename': '../../etc/passwd.png',
        'content-type': 'image/png',
        'content-length': validPng.length
      },
      validPng
    );
    assert.strictEqual(res1.status, 201);
    const saved = photos.get(res1.body.data.photoId);
    assert.ok(!saved.storedFilename.includes('passwd'), 'Filename must not be user-controlled');
    assert.ok(fs.existsSync(path.join(tmpDir, saved.storedFilename)));
    console.log('✔ Passed: Valid PNG stored with UUID filename outside web root');
    passed++;

    // 2. Access check on download (cross-gardener blocked 403; owner allowed 200 with nosniff)
    const dlForbidden = await getReq(port, `/api/garden/plots/plot-tomato-north/photos/${saved.photoId}`, {
      'x-gardener-id': 'gardener-2'
    });
    assert.strictEqual(dlForbidden.status, 403);
    const dlOk = await getReq(port, `/api/garden/plots/plot-tomato-north/photos/${saved.photoId}`, {
      'x-gardener-id': 'gardener-1'
    });
    assert.strictEqual(dlOk.status, 200);
    assert.strictEqual(dlOk.headers['x-content-type-options'], 'nosniff');
    console.log('✔ Passed: Access check blocks non-owner (403) and serves owner with nosniff (200)');
    passed++;

    // 3. Disguised payload rejected by magic-byte signature check (415)
    const fakePng = Buffer.from('<svg onload=alert(1)>');
    const res3 = await sendUpload(
      port,
      '/api/garden/plots/plot-tomato-north/photos',
      { 'x-gardener-id': 'gardener-1', 'content-type': 'image/png', 'content-length': fakePng.length },
      fakePng
    );
    assert.strictEqual(res3.status, 415);
    assert.strictEqual(res3.body.error.code, 'INVALID_FILE_SIGNATURE');
    console.log('✔ Passed: Disguised SVG/HTML payload rejected by magic-byte check (415)');
    passed++;

    // 4. Oversized file rejected cleanly (413)
    const oversized = Buffer.alloc(MAX_FILE_SIZE_BYTES + 100, 0xff);
    const res4 = await sendUpload(
      port,
      '/api/garden/plots/plot-tomato-north/photos',
      { 'x-gardener-id': 'gardener-1', 'content-type': 'image/jpeg', 'content-length': oversized.length },
      oversized
    );
    assert.strictEqual(res4.status, 413);
    assert.strictEqual(res4.body.error.code, 'FILE_TOO_LARGE');
    console.log('✔ Passed: Oversized file rejected with 413 FILE_TOO_LARGE');
    passed++;

    console.log(`\nAll ${passed} garden file upload tests passed successfully!`);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('Garden upload test failed:', err);
  process.exit(1);
});
