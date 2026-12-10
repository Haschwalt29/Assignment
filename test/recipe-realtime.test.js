const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const { createRecipeRealtimeServer, decodeWsFrames } = require('../src/recipeRealtime');
const { generateJwt } = require('../src/recipeAuthUtils');

process.env.NODE_ENV = 'test';

function encodeClientWsFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  const mask = crypto.randomBytes(4);
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = 0x80 | len;
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ mask[i % 4];
  }
  return Buffer.concat([header, mask, masked]);
}

function connectWs(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
        ...headers
      }
    });

    const queue = [];
    let waiter = null;
    let rxBuf = Buffer.alloc(0);

    req.on('upgrade', (res, socket) => {
      socket.on('data', (chunk) => {
        rxBuf = Buffer.concat([rxBuf, chunk]);
        const { messages, remaining } = decodeWsFrames(rxBuf);
        rxBuf = remaining;
        for (const m of messages) {
          if (m.type === 'text') {
            const parsed = JSON.parse(m.data);
            if (waiter) {
              const fn = waiter;
              waiter = null;
              fn(parsed);
            } else {
              queue.push(parsed);
            }
          }
        }
      });

      resolve({
        statusCode: res.statusCode,
        sendJson(obj) {
          socket.write(encodeClientWsFrame(JSON.stringify(obj)));
        },
        nextMessage() {
          if (queue.length > 0) return Promise.resolve(queue.shift());
          return new Promise((r) => {
            waiter = r;
          });
        },
        close() {
          socket.destroy();
        }
      });
    });

    req.on('response', (res) => {
      resolve({ statusCode: res.statusCode, rejected: true });
    });

    req.on('error', reject);
    req.end();
  });
}

async function runRealtimeTests() {
  const { server } = createRecipeRealtimeServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  console.log('--- Recipe Planning App: WebSockets & Realtime Events Test Suite ---\n');
  let passed = 0;

  const aliceToken = generateJwt({ id: 'usr-member-1', role: 'member', email: 'alice@homecook.com' }, 3600);
  const bobToken = generateJwt({ id: 'usr-member-2', role: 'member', email: 'bob@homecook.com' }, 3600);
  const chefToken = generateJwt({ id: 'usr-chef-1', role: 'chef', email: 'chef.gordon@kitchen.org' }, 3600);

  try {
    // 1. Authorization: Unauthenticated WebSocket upgrade rejected (401)
    {
      const res = await connectWs(port, '/ws/grocery-lists/list-101');
      assert.strictEqual(res.rejected, true);
      assert.strictEqual(res.statusCode, 401);
      console.log('✔ Passed: Unauthenticated WebSocket upgrade rejected (401)');
      passed++;
    }

    // 2. Authorization: Non-owner member (Bob) rejected from Alice's list (403)
    {
      const res = await connectWs(port, '/ws/grocery-lists/list-101', {
        Authorization: `Bearer ${bobToken}`
      });
      assert.strictEqual(res.rejected, true);
      assert.strictEqual(res.statusCode, 403);
      console.log('✔ Passed: Non-owner WebSocket upgrade rejected (403 Forbidden)');
      passed++;
    }

    // 3. Realtime broadcast between Alice (owner) and Chef Gordon
    const aliceWs = await connectWs(port, '/ws/grocery-lists/list-101', {
      Authorization: `Bearer ${aliceToken}`
    });
    const chefWs = await connectWs(port, '/ws/grocery-lists/list-101', {
      Authorization: `Bearer ${chefToken}`
    });

    const aliceSnap = await aliceWs.nextMessage();
    const chefSnap = await chefWs.nextMessage();
    assert.strictEqual(aliceSnap.event, 'grocery.snapshot');
    assert.strictEqual(aliceSnap.version, 1);
    assert.strictEqual(chefSnap.version, 1);

    aliceWs.sendJson({
      event: 'grocery.substitution_applied',
      eventId: 'evt-1001',
      baseVersion: 1,
      originalIngredient: 'Heavy cream',
      substituteIngredient: 'Coconut cream',
      quantity: '250ml'
    });

    const ack = await aliceWs.nextMessage();
    const broadcast = await chefWs.nextMessage();
    assert.strictEqual(ack.event, 'grocery.ack');
    assert.strictEqual(ack.version, 2);
    assert.strictEqual(ack.duplicate, false);
    assert.strictEqual(broadcast.event, 'grocery.substitution_applied');
    assert.strictEqual(broadcast.substituteIngredient, 'Coconut cream');
    console.log('✔ Passed: Authorized substitution broadcasts in real time to connected subscribers');
    passed++;

    // 4. Edge Case 1: Duplicate eventId returns idempotent ack without re-mutating
    aliceWs.sendJson({
      event: 'grocery.substitution_applied',
      eventId: 'evt-1001',
      baseVersion: 1,
      originalIngredient: 'Heavy cream',
      substituteIngredient: 'Coconut cream',
      quantity: '250ml'
    });
    const dupAck = await aliceWs.nextMessage();
    assert.strictEqual(dupAck.event, 'grocery.ack');
    assert.strictEqual(dupAck.duplicate, true);
    assert.strictEqual(dupAck.version, 2);
    console.log('✔ Passed (Edge Case): Duplicate eventId handled idempotently (duplicate: true)');
    passed++;

    // 5. Edge Case 2: Stale baseVersion rejected with STALE_VERSION
    aliceWs.sendJson({
      event: 'grocery.substitution_applied',
      eventId: 'evt-1002',
      baseVersion: 1, // Stale: current version is 2
      originalIngredient: 'Arborio rice',
      substituteIngredient: 'Cauliflower rice',
      quantity: '2 cups'
    });
    const staleErr = await aliceWs.nextMessage();
    assert.strictEqual(staleErr.event, 'grocery.error');
    assert.strictEqual(staleErr.code, 'STALE_VERSION');
    assert.strictEqual(staleErr.currentVersion, 2);
    console.log('✔ Passed (Edge Case): Stale baseVersion rejected with STALE_VERSION');
    passed++;

    // 6. Reconnect with ?lastVersion=1 replays missed events
    aliceWs.close();
    chefWs.close();
    const reconnectedWs = await connectWs(port, '/ws/grocery-lists/list-101?lastVersion=1', {
      Authorization: `Bearer ${aliceToken}`
    });
    const replaySnap = await reconnectedWs.nextMessage();
    assert.strictEqual(replaySnap.event, 'grocery.snapshot');
    assert.strictEqual(replaySnap.version, 2);
    assert.strictEqual(replaySnap.missedEvents.length, 1);
    assert.strictEqual(replaySnap.missedEvents[0].eventId, 'evt-1001');
    reconnectedWs.close();
    console.log('✔ Passed: Reconnect with ?lastVersion=1 replays missed substitution events');
    passed++;

    console.log(`\nAll ${passed} WebSocket & realtime event tests passed successfully!`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

runRealtimeTests().catch((err) => {
  console.error('Realtime test failed:', err);
  process.exit(1);
});
