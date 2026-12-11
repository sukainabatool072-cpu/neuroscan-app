require('dotenv').config();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;
const COOKIE_NAME = 'neuroscan_token';

const SESSION_SECRET = process.env.SESSION_SECRET || (() => {
  console.warn('[NeuroScan AI] Warning: SESSION_SECRET not set in .env. Using ephemeral runtime secret.');
  return crypto.randomBytes(32).toString('hex');
})();

const MODEL_API_URL = (process.env.MODEL_API_URL || '').replace(/\/+$/, '');
const DATABASE_URL = process.env.DATABASE_URL || '';

// Storage layer: PostgreSQL if DATABASE_URL is set, otherwise in-memory fallback
let pool = null;
const memUsers = [];
const memCases = [];
let memUserSeq = 1;
let memCaseSeq = 1;
let dbReady = false;

if (DATABASE_URL) {
  pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: DATABASE_URL.includes('localhost') || DATABASE_URL.includes('127.0.0.1')
      ? false
      : { rejectUnauthorized: false }
  });
} else {
  console.warn('[NeuroScan AI] Warning: DATABASE_URL is empty. Using in-memory store (data will not persist across restarts).');
}

async function initDb() {
  if (!pool || dbReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      user_id TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cases (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      study_code TEXT NOT NULL,
      exam_probabilities JSONB NOT NULL,
      slice_any_probabilities JSONB NOT NULL,
      slice_disagreement TEXT,
      top_slice_index INTEGER DEFAULT 0,
      priority TEXT NOT NULL,
      review_status TEXT DEFAULT 'Awaiting Review',
      reviewer_notes TEXT DEFAULT '',
      original_png_base64 TEXT,
      heatmap_png_base64 TEXT,
      disclaimer TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  dbReady = true;
}

const dbReadyPromise = initDb().catch((err) => {
  console.error('[NeuroScan AI] Database initialization error:', err.message);
});

app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());
app.use(async (_req, _res, next) => {
  await dbReadyPromise;
  next();
});

// Serve logo.png from root folder if present
app.get('/logo.png', (req, res, next) => {
  const rootLogo = path.join(__dirname, 'logo.png');
  if (fs.existsSync(rootLogo)) return res.sendFile(rootLogo);
  return next();
});

app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 30, fileSize: 25 * 1024 * 1024 }
});

function setAuthCookie(res, user) {
  const token = jwt.sign(
    { id: user.id, email: user.email, userId: user.user_id },
    SESSION_SECRET,
    { expiresIn: '7d' }
  );
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
}

function requireAuth(req, res, next) {
  const token = req.cookies[COOKIE_NAME];
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    req.user = jwt.verify(token, SESSION_SECRET);
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

function computePriority(examProbs, sliceDisagreement) {
  const anyProb = Number(examProbs?.any ?? 0);
  const isHighDisagreement = typeof sliceDisagreement === 'string'
    ? sliceDisagreement.toLowerCase().includes('high')
    : Number(sliceDisagreement) >= 0.35;

  if (anyProb >= 0.7) return 'High';
  if (anyProb >= 0.4 || isHighDisagreement) return 'Medium';
  return 'Low';
}

// Auth Routes
app.post('/api/auth/signup', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const userId = String(req.body.userId || '').trim();
    const password = String(req.body.password || '');

    if (!email || !userId || password.length < 6) {
      return res.status(400).json({ error: 'Email, user ID, and password (min 6 chars) are required.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    let user;

    if (pool) {
      const existing = await pool.query(
        'SELECT id FROM users WHERE email = $1 OR user_id = $2',
        [email, userId]
      );
      if (existing.rows.length > 0) {
        return res.status(409).json({ error: 'Email or user ID is already registered.' });
      }
      const inserted = await pool.query(
        'INSERT INTO users (email, user_id, password_hash) VALUES ($1, $2, $3) RETURNING id, email, user_id',
        [email, userId, passwordHash]
      );
      user = inserted.rows[0];
    } else {
      if (memUsers.some((u) => u.email === email || u.user_id === userId)) {
        return res.status(409).json({ error: 'Email or user ID is already registered.' });
      }
      user = {
        id: memUserSeq++,
        email,
        user_id: userId,
        password_hash: passwordHash,
        created_at: new Date().toISOString()
      };
      memUsers.push(user);
    }

    setAuthCookie(res, user);
    return res.status(201).json({ user: { id: user.id, email: user.email, userId: user.user_id } });
  } catch (err) {
    console.error('Signup error:', err);
    return res.status(500).json({ error: 'Failed to create account.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const userId = String(req.body.userId || '').trim();
    const password = String(req.body.password || '');

    if ((!email && !userId) || !password) {
      return res.status(400).json({ error: 'Email/user ID and password are required.' });
    }

    let user;
    if (pool) {
      const result = await pool.query(
        'SELECT id, email, user_id, password_hash FROM users WHERE ($1 <> \'\' AND email = $1) OR ($2 <> \'\' AND user_id = $2) LIMIT 1',
        [email, userId]
      );
      user = result.rows[0];
    } else {
      user = memUsers.find((u) => (email && u.email === email) || (userId && u.user_id === userId));
    }

    if (!user) return res.status(401).json({ error: 'Invalid credentials.' });
    if (email && user.email !== email) return res.status(401).json({ error: 'Invalid credentials.' });
    if (userId && user.user_id !== userId) return res.status(401).json({ error: 'Invalid credentials.' });

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials.' });

    setAuthCookie(res, user);
    return res.json({ user: { id: user.id, email: user.email, userId: user.user_id } });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ error: 'Login failed.' });
  }
});

app.post('/api/auth/logout', (_req, res) => {
  res.clearCookie(COOKIE_NAME);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: { id: req.user.id, email: req.user.email, userId: req.user.userId } });
});

// Analyze Route
app.post('/api/analyze', requireAuth, upload.array('files', 30), async (req, res) => {
  try {
    const studyCode = String(req.body.studyCode || '').trim();
    const files = req.files || [];

    if (!studyCode) {
      return res.status(400).json({ error: 'Study code is required.' });
    }
    if (files.length === 0) {
      return res.status(400).json({ error: 'Please upload at least one PNG or DICOM (.dcm) slice.' });
    }
    if (!MODEL_API_URL) {
      return res.status(503).json({ error: 'MODEL_API_URL is not configured in .env.' });
    }

    const formData = new FormData();
    for (const file of files) {
      const blob = new Blob([file.buffer], { type: file.mimetype || 'application/octet-stream' });
      formData.append('files', blob, file.originalname);
    }

    const response = await fetch(`${MODEL_API_URL}/predict`, {
      method: 'POST',
      body: formData,
      signal: AbortSignal.timeout(120000)
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      return res.status(502).json({ error: `Model API error (${response.status}): ${errText || response.statusText}` });
    }

    const prediction = await response.json();
    const examProbs = prediction.exam_probabilities || {};
    const sliceAnyProbs = Array.isArray(prediction.slice_any_probabilities) ? prediction.slice_any_probabilities : [];
    const sliceDisagreement = prediction.slice_disagreement != null ? String(prediction.slice_disagreement) : 'Low';
    const topSliceIndex = Number.isInteger(prediction.top_slice_index) ? prediction.top_slice_index : 0;
    const priority = computePriority(examProbs, prediction.slice_disagreement);
    const originalPng = prediction.original_png_base64 || '';
    const heatmapPng = prediction.heatmap_png_base64 || '';
    const disclaimer = prediction.disclaimer || 'Research prototype. Not for medical diagnosis.';

    let savedCase;
    if (pool) {
      const inserted = await pool.query(
        `INSERT INTO cases (
          user_id, study_code, exam_probabilities, slice_any_probabilities,
          slice_disagreement, top_slice_index, priority, review_status,
          reviewer_notes, original_png_base64, heatmap_png_base64, disclaimer
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        RETURNING *`,
        [
          req.user.userId,
          studyCode,
          JSON.stringify(examProbs),
          JSON.stringify(sliceAnyProbs),
          sliceDisagreement,
          topSliceIndex,
          priority,
          'Awaiting Review',
          '',
          originalPng,
          heatmapPng,
          disclaimer
        ]
      );
      savedCase = inserted.rows[0];
    } else {
      savedCase = {
        id: memCaseSeq++,
        user_id: req.user.userId,
        study_code: studyCode,
        exam_probabilities: examProbs,
        slice_any_probabilities: sliceAnyProbs,
        slice_disagreement: sliceDisagreement,
        top_slice_index: topSliceIndex,
        priority,
        review_status: 'Awaiting Review',
        reviewer_notes: '',
        original_png_base64: originalPng,
        heatmap_png_base64: heatmapPng,
        disclaimer,
        created_at: new Date().toISOString()
      };
      memCases.unshift(savedCase);
    }

    return res.status(201).json({ case: savedCase });
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return res.status(504).json({ error: 'Model API request timed out after 120 seconds.' });
    }
    console.error('Analyze error:', err);
    return res.status(500).json({ error: 'Failed to analyze study.' });
  }
});

// Save in-browser inference result
app.post('/api/analyze-result', requireAuth, async (req, res) => {
  try {
    const studyCode = String(req.body.study_code || '').trim();
    const prediction = req.body.result;

    if (!studyCode) {
      return res.status(400).json({ error: 'Study code is required.' });
    }
    if (!prediction || typeof prediction !== 'object') {
      return res.status(400).json({ error: 'Analysis result is required.' });
    }

    const examProbs = prediction.exam_probabilities || {};
    const sliceAnyProbs = Array.isArray(prediction.slice_any_probabilities) ? prediction.slice_any_probabilities : [];
    const sliceDisagreement = prediction.slice_disagreement != null ? String(prediction.slice_disagreement) : 'Low';
    const topSliceIndex = Number.isInteger(prediction.top_slice_index) ? prediction.top_slice_index : 0;
    const priority = computePriority(examProbs, prediction.slice_disagreement);
    const originalPng = prediction.original_png_base64 || '';
    const heatmapPng = prediction.heatmap_png_base64 || '';
    const disclaimer = prediction.disclaimer || 'Research prototype. Not for medical diagnosis.';

    let savedCase;
    if (pool) {
      const inserted = await pool.query(
        `INSERT INTO cases (
          user_id, study_code, exam_probabilities, slice_any_probabilities,
          slice_disagreement, top_slice_index, priority, review_status,
          reviewer_notes, original_png_base64, heatmap_png_base64, disclaimer
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        RETURNING *`,
        [
          req.user.userId,
          studyCode,
          JSON.stringify(examProbs),
          JSON.stringify(sliceAnyProbs),
          sliceDisagreement,
          topSliceIndex,
          priority,
          'Awaiting Review',
          '',
          originalPng,
          heatmapPng,
          disclaimer
        ]
      );
      savedCase = inserted.rows[0];
    } else {
      savedCase = {
        id: memCaseSeq++,
        user_id: req.user.userId,
        study_code: studyCode,
        exam_probabilities: examProbs,
        slice_any_probabilities: sliceAnyProbs,
        slice_disagreement: sliceDisagreement,
        top_slice_index: topSliceIndex,
        priority,
        review_status: 'Awaiting Review',
        reviewer_notes: '',
        original_png_base64: originalPng,
        heatmap_png_base64: heatmapPng,
        disclaimer,
        created_at: new Date().toISOString()
      };
      memCases.unshift(savedCase);
    }

    return res.status(201).json({ case: savedCase });
  } catch (err) {
    console.error('Analyze-result error:', err);
    return res.status(500).json({ error: 'Failed to save analysis result.' });
  }
});

// Dashboard stats
app.get('/api/dashboard', requireAuth, async (_req, res) => {
  try {
    let list;
    if (pool) {
      const result = await pool.query(
        `SELECT id, study_code, priority, review_status, slice_disagreement, created_at
         FROM cases ORDER BY created_at DESC`
      );
      list = result.rows;
    } else {
      list = memCases.map(({ original_png_base64, heatmap_png_base64, ...rest }) => rest);
    }

    const stats = {
      total: list.length,
      high: list.filter((c) => c.priority === 'High').length,
      medium: list.filter((c) => c.priority === 'Medium').length,
      low: list.filter((c) => c.priority === 'Low').length,
      awaiting: list.filter((c) => c.review_status === 'Awaiting Review' || c.review_status === 'Needs more review').length,
      reviewed: list.filter((c) => c.review_status === 'Agree' || c.review_status === 'Disagree').length
    };

    return res.json({ stats, recentCases: list.slice(0, 6) });
  } catch (err) {
    console.error('Dashboard error:', err);
    return res.status(500).json({ error: 'Failed to load dashboard.' });
  }
});

// Cases CRUD
app.get('/api/cases', requireAuth, async (_req, res) => {
  try {
    let list;
    if (pool) {
      const result = await pool.query(
        `SELECT id, user_id, study_code, exam_probabilities, slice_disagreement,
                priority, review_status, created_at
         FROM cases ORDER BY created_at DESC`
      );
      list = result.rows;
    } else {
      list = memCases.map(({ original_png_base64, heatmap_png_base64, ...rest }) => rest);
    }
    return res.json({ cases: list });
  } catch (err) {
    console.error('Cases list error:', err);
    return res.status(500).json({ error: 'Failed to load cases.' });
  }
});

app.get('/api/cases/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid case ID.' });

    let item;
    if (pool) {
      const result = await pool.query('SELECT * FROM cases WHERE id = $1', [id]);
      item = result.rows[0];
    } else {
      item = memCases.find((c) => c.id === id);
    }

    if (!item) return res.status(404).json({ error: 'Case not found.' });
    return res.json({ case: item });
  } catch (err) {
    console.error('Case detail error:', err);
    return res.status(500).json({ error: 'Failed to load case.' });
  }
});

app.patch('/api/cases/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid case ID.' });

    const allowed = ['Agree', 'Disagree', 'Needs more review', 'Awaiting Review'];
    const reviewStatus = String(req.body.review_status || '').trim();
    const reviewerNotes = String(req.body.reviewer_notes || '');

    if (!allowed.includes(reviewStatus)) {
      return res.status(400).json({ error: 'Invalid review status.' });
    }

    let updated;
    if (pool) {
      const result = await pool.query(
        'UPDATE cases SET review_status = $1, reviewer_notes = $2 WHERE id = $3 RETURNING *',
        [reviewStatus, reviewerNotes, id]
      );
      updated = result.rows[0];
    } else {
      const found = memCases.find((c) => c.id === id);
      if (found) {
        found.review_status = reviewStatus;
        found.reviewer_notes = reviewerNotes;
        updated = found;
      }
    }

    if (!updated) return res.status(404).json({ error: 'Case not found.' });
    return res.json({ case: updated });
  } catch (err) {
    console.error('Case update error:', err);
    return res.status(500).json({ error: 'Failed to update case.' });
  }
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`[NeuroScan AI] Server running on http://localhost:${PORT}`);
  });
}

module.exports = app;
