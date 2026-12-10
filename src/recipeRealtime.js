const crypto = require('crypto');
const http = require('http');
const { URL } = require('url');
const { verifyJwt } = require('./recipeAuthUtils');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsFrame(payloadText) {
  const payload = Buffer.from(payloadText, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    throw new Error('Payload too large for demo frame');
  }
  return Buffer.concat([header, payload]);
}

function decodeWsFrames(buffer) {
  const messages = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const firstByte = buffer[offset];
    const secondByte = buffer[offset + 1];
    const opcode = firstByte & 0x0f;
    const masked = (secondByte & 0x80) !== 0;
    let payloadLen = secondByte & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      break;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) break;

    let payload = buffer.subarray(cursor + maskLen, cursor + maskLen + payloadLen);
    if (masked) {
      const maskKey = buffer.subarray(cursor, cursor + 4);
      const unmasked = Buffer.alloc(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        unmasked[i] = payload[i] ^ maskKey[i % 4];
      }
      payload = unmasked;
    }

    if (opcode === 0x8) {
      messages.push({ type: 'close' });
    } else if (opcode === 0x1) {
      messages.push({ type: 'text', data: payload.toString('utf8') });
    }

    offset = cursor + maskLen + payloadLen;
  }

  return { messages, remaining: buffer.subarray(offset) };
}

function createRecipeRealtimeServer() {
  const lists = new Map([
    [
      'list-101',
      {
        id: 'list-101',
        ownerId: 'usr-member-1',
        version: 1,
        items: [
          { name: 'Arborio rice', quantity: '2 cups', substituted: false },
          { name: 'Heavy cream', quantity: '250ml', substituted: false }
        ],
        eventLog: [],
        processedEventIds: new Set()
      }
    ]
  ]);

  const rooms = new Map(); // listId -> Set<socket>

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ service: 'recipe-realtime-ws', status: 'healthy' }));
  });

  function sendJson(socket, obj) {
    if (!socket.destroyed) {
      socket.write(encodeWsFrame(JSON.stringify(obj)));
    }
  }

  function broadcast(listId, obj, excludeSocket = null) {
    const clients = rooms.get(listId);
    if (!clients) return;
    for (const client of clients) {
      if (client !== excludeSocket && !client.destroyed) {
        sendJson(client, obj);
      }
    }
  }

  function rejectUpgrade(socket, statusCode, message) {
    socket.write(
      `HTTP/1.1 ${statusCode} ${message}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${message}`
    );
    socket.destroy();
  }

  server.on('upgrade', (req, socket) => {
    const parsedUrl = new URL(req.url, 'http://localhost');
    const match = parsedUrl.pathname.match(/^\/ws\/grocery-lists\/([a-zA-Z0-9_-]+)$/);
    if (!match) {
      return rejectUpgrade(socket, 404, 'Not Found');
    }

    const listId = match[1];
    const list = lists.get(listId);
    if (!list) {
      return rejectUpgrade(socket, 404, 'Grocery List Not Found');
    }

    // Extract JWT from Authorization header or query string
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const token = bearerToken || parsedUrl.searchParams.get('token');

    if (!token) {
      return rejectUpgrade(socket, 401, 'Unauthorized');
    }

    let user;
    try {
      user = verifyJwt(token);
    } catch {
      return rejectUpgrade(socket, 401, 'Unauthorized');
    }

    // Ownership or Chef role check
    const isOwner = user.id === list.ownerId;
    const isChef = user.role === 'chef';
    if (!isOwner && !isChef) {
      return rejectUpgrade(socket, 403, 'Forbidden');
    }

    const wsKey = req.headers['sec-websocket-key'];
    if (!wsKey) {
      return rejectUpgrade(socket, 400, 'Bad Request');
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(wsKey + WS_GUID)
      .digest('base64');

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey}`,
        '\r\n'
      ].join('\r\n')
    );

    if (!rooms.has(listId)) {
      rooms.set(listId, new Set());
    }
    rooms.get(listId).add(socket);

    // Reconnect support: replay missed events if ?lastVersion is provided
    const lastVersionParam = parsedUrl.searchParams.get('lastVersion');
    const lastVersion = lastVersionParam !== null ? Number(lastVersionParam) : 0;
    const missedEvents =
      Number.isInteger(lastVersion) && lastVersion > 0
        ? list.eventLog.filter((e) => e.version > lastVersion)
        : [];

    sendJson(socket, {
      event: 'grocery.snapshot',
      listId,
      version: list.version,
      items: list.items,
      missedEvents
    });

    let rxBuffer = Buffer.alloc(0);

    socket.on('data', (chunk) => {
      rxBuffer = Buffer.concat([rxBuffer, chunk]);
      const { messages, remaining } = decodeWsFrames(rxBuffer);
      rxBuffer = remaining;

      for (const msg of messages) {
        if (msg.type === 'close') {
          socket.end();
          return;
        }
        if (msg.type !== 'text') continue;

        let payload;
        try {
          payload = JSON.parse(msg.data);
        } catch {
          sendJson(socket, { event: 'grocery.error', code: 'INVALID_JSON', message: 'Malformed JSON payload.' });
          continue;
        }

        if (payload.event !== 'grocery.substitution_applied') {
          sendJson(socket, { event: 'grocery.error', code: 'UNKNOWN_EVENT', message: 'Unsupported event type.' });
          continue;
        }

        const { eventId, baseVersion, originalIngredient, substituteIngredient, quantity } = payload;

        // 1. Duplicate event check (idempotency via eventId)
        if (!eventId || typeof eventId !== 'string') {
          sendJson(socket, { event: 'grocery.error', code: 'MISSING_EVENT_ID', message: 'eventId is required.' });
          continue;
        }
        if (list.processedEventIds.has(eventId)) {
          sendJson(socket, {
            event: 'grocery.ack',
            eventId,
            listId,
            version: list.version,
            duplicate: true
          });
          continue;
        }

        // 2. Stale event check (optimistic concurrency via baseVersion)
        if (typeof baseVersion !== 'number' || baseVersion !== list.version) {
          sendJson(socket, {
            event: 'grocery.error',
            code: 'STALE_VERSION',
            message: `Stale baseVersion ${baseVersion}; current list version is ${list.version}.`,
            currentVersion: list.version
          });
          continue;
        }

        if (!originalIngredient || !substituteIngredient) {
          sendJson(socket, {
            event: 'grocery.error',
            code: 'VALIDATION_ERROR',
            message: 'originalIngredient and substituteIngredient are required.'
          });
          continue;
        }

        // Apply substitution and increment version
        list.version += 1;
        list.processedEventIds.add(eventId);
        list.items.push({
          name: substituteIngredient,
          quantity: quantity || '1 portion',
          substituted: true,
          original: originalIngredient
        });

        const appliedEvent = {
          event: 'grocery.substitution_applied',
          eventId,
          listId,
          version: list.version,
          originalIngredient,
          substituteIngredient,
          quantity: quantity || '1 portion',
          actorId: user.id,
          timestamp: new Date().toISOString()
        };
        list.eventLog.push(appliedEvent);

        sendJson(socket, {
          event: 'grocery.ack',
          eventId,
          listId,
          version: list.version,
          duplicate: false
        });
        broadcast(listId, appliedEvent, socket);
      }
    });

    socket.on('close', () => {
      const clients = rooms.get(listId);
      if (clients) clients.delete(socket);
    });
  });

  return { server, lists };
}

module.exports = {
  createRecipeRealtimeServer,
  encodeWsFrame,
  decodeWsFrames
};
