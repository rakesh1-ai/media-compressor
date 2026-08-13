const express = require('express');
const multer = require('multer');
const ffmpegPath = require('ffmpeg-static');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const app = express();
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');

// Vercel's deployed filesystem is read-only except /tmp.
// Locally we keep the original folders; on Vercel we use /tmp.
const IS_VERCEL = Boolean(process.env.VERCEL);
const DATA_ROOT = IS_VERCEL
  ? path.join(os.tmpdir(), 'compresspro-ai')
  : ROOT;

const UPLOADS = path.join(DATA_ROOT, 'uploads');
const OUTPUTS = path.join(DATA_ROOT, 'outputs');
const HISTORY_FILE = path.join(DATA_ROOT, 'history.json');

for (const dir of [UPLOADS, OUTPUTS]) {
  fs.mkdirSync(dir, { recursive: true });
}
if (!fs.existsSync(HISTORY_FILE)) {
  fs.writeFileSync(HISTORY_FILE, '[]', 'utf8');
}

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(PUBLIC));

const allowed = new Set([
  'video/mp4', 'video/webm', 'video/quicktime', 'video/x-msvideo', 'video/x-matroska',
  'audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/webm',
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/tiff', 'image/avif'
]);

// Vercel Functions reject request bodies above 4.5 MB.
// Keep the hosted version below that platform limit.
// Local server can still accept files up to 1 GB.
const MAX_UPLOAD = IS_VERCEL
  ? 4 * 1024 * 1024
  : 1024 * 1024 * 1024;

const upload = multer({
  dest: UPLOADS,
  limits: {
    fileSize: MAX_UPLOAD,
    files: 1,
    fields: 4,
    fieldSize: 1024 * 1024,
    fieldNestingDepth: 1
  },
  fileFilter: (_req, file, cb) => {
    if (allowed.has(file.mimetype)) return cb(null, true);
    cb(new Error('Unsupported file type.'));
  }
});

function readHistory() {
  try {
    return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function writeHistory(items) {
  fs.writeFileSync(
    HISTORY_FILE,
    JSON.stringify(items.slice(0, 100), null, 2),
    'utf8'
  );
}

function safeName(name) {
  return path.basename(name).replace(/[^a-zA-Z0-9._-]/g, '_');
}

function makeId() {
  return crypto.randomUUID();
}

function size(n) {
  if (!Number.isFinite(n)) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 2 : 0)} ${units[i]}`;
}

function typeOf(mime) {
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('image/')) return 'image';
  return 'unknown';
}

function outputExt(kind, input) {
  if (kind === 'video') return '.mp4';
  if (kind === 'audio') return '.mp3';
  return path.extname(input).toLowerCase() === '.png' ? '.webp' : '.webp';
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      return reject(new Error('FFmpeg binary is unavailable.'));
    }

    const child = spawn(ffmpegPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    });

    let stderr = '';

    child.stderr.on('data', chunk => {
      stderr += chunk.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });

    child.on('error', reject);

    child.on('close', code => {
      if (code === 0) return resolve();
      const details = stderr
        .split('\n')
        .filter(Boolean)
        .slice(-5)
        .join(' ');
      reject(new Error(details || `FFmpeg exited with code ${code}.`));
    });
  });
}

async function compressImage(input, output, quality) {
  const sharp = require('sharp');
  await sharp(input, { failOn: 'none' })
    .rotate()
    .webp({ quality: Math.max(1, Math.min(100, quality)) })
    .toFile(output);
}

async function compressVideo(input, output, quality) {
  const crf = quality === 'high' ? 20 : quality === 'low' ? 32 : 28;

  await runFfmpeg([
    '-y',
    '-i', input,
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', String(crf),
    '-c:a', 'aac',
    '-b:a', '128k',
    '-movflags', '+faststart',
    output
  ]);
}

async function compressAudio(input, output, quality) {
  const bitrate = quality === 'high'
    ? '192k'
    : quality === 'low'
      ? '96k'
      : '128k';

  await runFfmpeg([
    '-y',
    '-i', input,
    '-vn',
    '-c:a', 'libmp3lame',
    '-b:a', bitrate,
    output
  ]);
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'CompressPro AI',
    ffmpeg: Boolean(ffmpegPath),
    environment: IS_VERCEL ? 'vercel' : 'local',
    maxUploadBytes: MAX_UPLOAD
  });
});

app.get('/api/history', (_req, res) => {
  res.json(readHistory());
});

app.get('/api/download/:id', (req, res) => {
  const item = readHistory().find(x => x.id === req.params.id);

  if (!item || !fs.existsSync(item.outputPath)) {
    return res.status(404).json({ error: 'File not found or expired.' });
  }

  res.download(item.outputPath, item.outputName);
});

app.post('/api/compress', upload.single('file'), async (req, res) => {
  const file = req.file;

  if (!file) {
    return res.status(400).json({
      error: 'Please select a supported media file.'
    });
  }

  const kind = typeOf(file.mimetype);
  const quality = ['low', 'medium', 'high'].includes(req.body.quality)
    ? req.body.quality
    : 'medium';

  const job = makeId();
  const inputPath = file.path;

  const baseName = path.parse(safeName(file.originalname)).name;
  const outputName = `${baseName}-${job.slice(0, 8)}${outputExt(kind, file.originalname)}`;
  const outputPath = path.join(OUTPUTS, outputName);

  try {
    if (kind === 'image') {
      const imageQuality =
        quality === 'high' ? 90 :
        quality === 'low' ? 55 : 75;

      await compressImage(inputPath, outputPath, imageQuality);
    } else if (kind === 'video') {
      await compressVideo(inputPath, outputPath, quality);
    } else if (kind === 'audio') {
      await compressAudio(inputPath, outputPath, quality);
    } else {
      throw new Error('Unsupported media type.');
    }

    const before = fs.statSync(inputPath).size;
    const after = fs.statSync(outputPath).size;

    const item = {
      id: job,
      originalName: file.originalname,
      outputName,
      outputPath,
      kind,
      quality,
      originalSize: before,
      compressedSize: after,
      originalSizeLabel: size(before),
      compressedSizeLabel: size(after),
      savedBytes: Math.max(0, before - after),
      savedPercent: before
        ? Math.max(0, ((before - after) / before) * 100)
        : 0,
      createdAt: new Date().toISOString()
    };

    const history = readHistory();
    history.unshift(item);
    writeHistory(history);

    return res.json({
      ...item,
      downloadUrl: `/api/download/${job}`
    });
  } catch (error) {
    if (fs.existsSync(outputPath)) {
      try { fs.unlinkSync(outputPath); } catch {}
    }

    console.error('Compression error:', error);

    return res.status(500).json({
      error: error.message || 'Compression failed.'
    });
  } finally {
    if (fs.existsSync(inputPath)) {
      try { fs.unlinkSync(inputPath); } catch {}
    }
  }
});

// Multer errors and other middleware errors.
app.use((err, _req, res, _next) => {
  console.error('Request error:', err);

  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      const limitText = IS_VERCEL ? '4 MB on the Vercel deployment' : '1 GB';
      return res.status(413).json({
        error: `File is larger than the ${limitText} upload limit.`
      });
    }

    const messages = {
      LIMIT_FILE_COUNT: 'Only one file can be uploaded at a time.',
      LIMIT_FIELD_COUNT: 'Too many form fields were submitted.',
      LIMIT_FIELD_VALUE: 'A form field is too large.',
      LIMIT_FIELD_KEY: 'A form field name is invalid or too large.',
      LIMIT_UNEXPECTED_FILE: 'Unexpected file field.'
    };

    return res.status(400).json({ error: messages[err.code] || err.message });
  }

  if (err?.message === 'Unsupported file type.') {
    const messages = {
      LIMIT_FILE_COUNT: 'Only one file can be uploaded at a time.',
      LIMIT_FIELD_COUNT: 'Too many form fields were submitted.',
      LIMIT_FIELD_VALUE: 'A form field is too large.',
      LIMIT_FIELD_KEY: 'A form field name is invalid or too large.',
      LIMIT_UNEXPECTED_FILE: 'Unexpected file field.'
    };

    return res.status(400).json({ error: messages[err.code] || err.message });
  }

  return res.status(500).json({
    error: 'Unexpected server error.'
  });
});

// SPA/static fallback.
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API route not found.' });
  }

  res.sendFile(path.join(PUBLIC, 'index.html'));
});

module.exports = app;
