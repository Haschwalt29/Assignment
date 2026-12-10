const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');

const MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB

const ALLOWED_TYPES = {
  'image/jpeg': { ext: '.jpg', match: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff },
  'image/png': { ext: '.png', match: (buf) => buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 },
  'image/webp': {
    ext: '.webp',
    match: (buf) =>
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
  }
};

function createGardenUploadApp(options = {}) {
  const app = express();
  const storageDir = options.storageDir || path.join(__dirname, '..', 'storage', 'garden-uploads');
  fs.mkdirSync(storageDir, { recursive: true });

  // In-memory garden plots & photo metadata
  const plots = new Map([
    ['plot-tomato-north', { id: 'plot-tomato-north', ownerId: 'gardener-1', crop: 'Tomatoes', forecastAlert: 'Frost risk tonight (2C)' }],
    ['plot-herb-patio', { id: 'plot-herb-patio', ownerId: 'gardener-2', crop: 'Basil', forecastAlert: 'High humidity (blight watch)' }]
  ]);
  const photos = new Map();

  // Access check middleware
  function requirePlotOwner(req, res, next) {
    const gardenerId = req.header('x-gardener-id');
    if (!gardenerId) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'x-gardener-id header required.' } });
    }
    const plot = plots.get(req.params.plotId);
    if (!plot) {
      return res.status(404).json({ success: false, error: { code: 'PLOT_NOT_FOUND', message: 'Garden plot not found.' } });
    }
    if (plot.ownerId !== gardenerId) {
      return res.status(403).json({ success: false, error: { code: 'FORBIDDEN_PLOT_ACCESS', message: 'You do not own this garden plot.' } });
    }
    req.plot = plot;
    req.gardenerId = gardenerId;
    next();
  }

  // Upload soil/leaf diagnostic photo for weather-aware recommendations
  app.post(
    '/api/garden/plots/:plotId/photos',
    requirePlotOwner,
    express.raw({ type: '*/*', limit: MAX_FILE_SIZE_BYTES }),
    (req, res, next) => {
      const contentType = (req.header('content-type') || '').split(';')[0].trim().toLowerCase();
      const typeSpec = ALLOWED_TYPES[contentType];
      if (!typeSpec) {
        return res.status(415).json({
          success: false,
          error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Only image/jpeg, image/png, and image/webp are allowed.' }
        });
      }

      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.length === 0) {
        return res.status(400).json({ success: false, error: { code: 'EMPTY_FILE', message: 'Uploaded file is empty.' } });
      }

      // Magic-byte signature check prevents disguised HTML/SVG/executables
      if (!typeSpec.match(buf)) {
        return res.status(415).json({
          success: false,
          error: { code: 'INVALID_FILE_SIGNATURE', message: 'File bytes do not match declared image type.' }
        });
      }

      // Non-user-controlled filename (ignores any client-supplied filename)
      const photoId = crypto.randomUUID();
      const storedFilename = `${photoId}${typeSpec.ext}`;
      const targetPath = path.join(storageDir, storedFilename);

      try {
        fs.writeFileSync(targetPath, buf, { flag: 'wx' });
      } catch (err) {
        try {
          if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
        } catch {}
        return next(err);
      }

      const record = {
        photoId,
        plotId: req.plot.id,
        ownerId: req.gardenerId,
        storedFilename,
        mimeType: contentType,
        sizeBytes: buf.length,
        forecastContext: req.plot.forecastAlert,
        uploadedAt: new Date().toISOString()
      };
      photos.set(photoId, record);

      return res.status(201).json({
        success: true,
        message: 'Diagnostic photo stored safely outside web root.',
        data: {
          photoId: record.photoId,
          plotId: record.plotId,
          sizeBytes: record.sizeBytes,
          forecastContext: record.forecastContext
        }
      });
    }
  );

  // Access-checked download route (never exposed via express.static)
  app.get('/api/garden/plots/:plotId/photos/:photoId', requirePlotOwner, (req, res) => {
    const record = photos.get(req.params.photoId);
    if (!record || record.plotId !== req.plot.id) {
      return res.status(404).json({ success: false, error: { code: 'PHOTO_NOT_FOUND', message: 'Photo not found.' } });
    }
    const filePath = path.join(storageDir, record.storedFilename);
    res.setHeader('Content-Type', record.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${record.storedFilename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(path.resolve(filePath));
  });

  // Centralized error handler (catches 413 PayloadTooLargeError and storage failures)
  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large' || err.status === 413) {
      return res.status(413).json({
        success: false,
        error: { code: 'FILE_TOO_LARGE', message: `File exceeds ${MAX_FILE_SIZE_BYTES} bytes limit.` }
      });
    }
    return res.status(err.status || 500).json({
      success: false,
      error: { code: 'STORAGE_ERROR', message: err.message || 'Upload failed.' }
    });
  });

  return { app, storageDir, photos };
}

module.exports = { createGardenUploadApp, MAX_FILE_SIZE_BYTES };
