require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const express = require('express');
const cors = require('cors');
const path = require('path');
const { poolPromise } = require('./db');
const apiRouter = require('./routes/api');
const {
  SESSION_TTL_HOURS,
  initializeAuth,
  verifyCredentials,
  createSession,
  authenticate,
  authorizeApiRequest,
  revokeSession,
} = require('./auth');

const app = express();
const loginAttempts = new Map();
const EMPLOYEE_STATUSES = new Set([
  'AKTIF',
  'CUTI',
  'CUTI_DILUAR_TANGGUNGAN',
  'RESIGN',
  'NONAKTIF',
]);

app.use(cors({
  origin: ['http://localhost:3000', 'http://127.0.0.1:3000'],
}));
app.use(express.json({ limit: '1mb' }));
app.disable('x-powered-by');

function loginRateLimit(req, res, next) {
  const now = Date.now();
  const key = req.ip || 'unknown';
  for (const [ip, attempt] of loginAttempts) {
    if (attempt.resetAt <= now) loginAttempts.delete(ip);
  }
  const attempt = loginAttempts.get(key);
  if (attempt && attempt.count >= 10 && attempt.resetAt > now) {
    res.set('Retry-After', String(Math.ceil((attempt.resetAt - now) / 1000)));
    return res.status(429).json({ error: 'Terlalu banyak percobaan login. Coba kembali beberapa menit lagi.', code: 'RATE_LIMITED' });
  }
  next();
}

function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `paymatrix_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_HOURS * 60 * 60}${secure}`,
  );
}

function clearSessionCookie(res) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `paymatrix_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`);
}

function validateEmployeeFields(req, res, next) {
  if (!['POST', 'PUT'].includes(req.method)) return next();
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return next();

  const fields = new Map(Object.keys(body).map((name) => [name.toLowerCase(), name]));
  const statusKey = fields.get('status_karyawan');
  const agamaKey = fields.get('agama');

  if (req.method === 'POST' && (!statusKey || !agamaKey)) {
    return res.status(400).json({
      error: 'Agama dan status karyawan wajib diisi.',
      code: 'INVALID_EMPLOYEE',
    });
  }

  if (statusKey) {
    const status = typeof body[statusKey] === 'string' ? body[statusKey].trim().toUpperCase() : '';
    if (!EMPLOYEE_STATUSES.has(status)) {
      return res.status(400).json({
        error: 'Status karyawan harus AKTIF, CUTI, CUTI_DILUAR_TANGGUNGAN, RESIGN, atau NONAKTIF.',
        code: 'INVALID_EMPLOYEE_STATUS',
      });
    }
    body[statusKey] = status;
  }

  if (agamaKey) {
    const agama = typeof body[agamaKey] === 'string' ? body[agamaKey].trim() : '';
    if (!agama || agama.length > 20) {
      return res.status(400).json({
        error: 'Agama wajib berupa teks dengan panjang maksimal 20 karakter.',
        code: 'INVALID_EMPLOYEE_RELIGION',
      });
    }
    body[agamaKey] = agama;
  }

  next();
}

app.post('/api/login', loginRateLimit, async (req, res, next) => {
  const { username, password } = req.body || {};
  if (
    typeof username !== 'string' ||
    !username.trim() ||
    username.trim().length > 50 ||
    typeof password !== 'string' ||
    !password ||
    password.length > 256
  ) {
    return res.status(400).json({ error: 'Masukkan username dan password yang valid.', code: 'INVALID_CREDENTIALS' });
  }

  try {
    const user = await verifyCredentials(username.trim(), password);
    if (!user) {
      const key = req.ip || 'unknown';
      const current = loginAttempts.get(key);
      loginAttempts.set(key, {
        count: current && current.resetAt > Date.now() ? current.count + 1 : 1,
        resetAt: current && current.resetAt > Date.now() ? current.resetAt : Date.now() + 15 * 60 * 1000,
      });
      return res.status(401).json({ error: 'Username atau password salah.', code: 'INVALID_CREDENTIALS' });
    }
    if (user.role === 'KARYAWAN' && !user.id_karyawan) {
      return res.status(403).json({ error: 'Akun karyawan belum terhubung ke data karyawan.', code: 'EMPLOYEE_NOT_LINKED' });
    }

    loginAttempts.delete(req.ip || 'unknown');
    const session = await createSession(user);
    setSessionCookie(res, session.token);
    res.json({
      user,
      token: session.token,
      expiresAt: session.expiresAt.toISOString(),
    });
  } catch (error) {
    next(error);
  }
});

app.use('/api', authenticate);
app.use('/api/karyawan', validateEmployeeFields);

app.get('/api/me', (req, res) => {
  res.json({ user: req.user });
});

app.post('/api/logout', async (req, res, next) => {
  try {
    await revokeSession(req.authSessionId);
    clearSessionCookie(res);
    res.json({ message: 'Anda telah logout.' });
  } catch (error) {
    next(error);
  }
});

app.use('/api', authorizeApiRequest, apiRouter);
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Endpoint API tidak ditemukan.', code: 'NOT_FOUND' });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Body JSON tidak valid.', code: 'INVALID_JSON' });
  }
  console.error(`[server] ${req.method} ${req.path} ${error.code || 'ERROR'}`);
  res.status(500).json({ error: 'Terjadi kesalahan pada server.', code: 'INTERNAL_ERROR' });
});

async function startServer() {
  const pool = await poolPromise;
  await pool.request().query('SELECT 1 AS database_connected;');
  await initializeAuth(pool);

  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT harus berupa angka antara 1 dan 65535.');
  }

  return new Promise((resolve, reject) => {
    const server = app.listen(port, '127.0.0.1', () => {
      console.info(`PayMatrix aktif di http://localhost:${port}`);
      resolve(server);
    });
    server.once('error', reject);
  });
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(`[startup] Gagal memulai PayMatrix: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { app, startServer };
