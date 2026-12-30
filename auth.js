const crypto = require('crypto');
const { pool } = require('./db');

const SESSION_TTL_HOURS = 8;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function scrypt(password, salt, length, options) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, length, options, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64, SCRYPT_OPTIONS);
  return `scrypt$${SCRYPT_OPTIONS.N}$${SCRYPT_OPTIONS.r}$${SCRYPT_OPTIONS.p}$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function verifyPassword(password, encoded) {
  const parts = String(encoded || '').split('$');
  if (
    parts.length !== 6 ||
    parts[0] !== 'scrypt' ||
    Number(parts[1]) !== SCRYPT_OPTIONS.N ||
    Number(parts[2]) !== SCRYPT_OPTIONS.r ||
    Number(parts[3]) !== SCRYPT_OPTIONS.p ||
    !/^[a-f0-9]{32}$/i.test(parts[4]) ||
    !/^[a-f0-9]{128}$/i.test(parts[5])
  ) return false;

  const salt = Buffer.from(parts[4], 'hex');
  const expected = Buffer.from(parts[5], 'hex');
  const actual = await scrypt(password, salt, expected.length, SCRYPT_OPTIONS);
  return crypto.timingSafeEqual(actual, expected);
}

async function initializeAuth(dbPool = pool) {
  await dbPool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id_user SERIAL PRIMARY KEY,
      username VARCHAR(50) NOT NULL UNIQUE,
      password VARCHAR(255) NOT NULL,
      role VARCHAR(20) NOT NULL CHECK (role IN ('HR', 'FINANCE', 'KARYAWAN')),
      id_karyawan INT NULL
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id_session BIGSERIAL PRIMARY KEY,
      id_user INT NOT NULL REFERENCES users(id_user) ON DELETE CASCADE,
      token_hash CHAR(64) NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ NULL
    );
  `);

  const demoUsers = [
    { username: 'admin_hr', password: 'hr123', role: 'HR', id_karyawan: null },
    { username: 'finance', password: 'fin123', role: 'FINANCE', id_karyawan: null },
    { username: 'andi', password: 'emp123', role: 'KARYAWAN', id_karyawan: 1 },
    { username: 'budi', password: 'emp123', role: 'KARYAWAN', id_karyawan: 2 },
    { username: 'angela', password: 'emp123', role: 'KARYAWAN', id_karyawan: 5 },
  ];

  for (const user of demoUsers) {
    const existing = await dbPool.query('SELECT 1 FROM users WHERE username = $1;', [user.username]);
    if (existing.rows.length) continue;

    const passwordHash = await hashPassword(user.password);
    await dbPool.query(
      'INSERT INTO users (username, password, role, id_karyawan) VALUES ($1, $2, $3, $4);',
      [user.username, passwordHash, user.role, user.id_karyawan],
    );
  }
}

function publicUser(row) {
  return {
    id_user: row.id_user,
    username: row.username,
    display_name: row.display_name || row.username,
    role: row.role,
    id_karyawan: row.id_karyawan,
  };
}

async function verifyCredentials(username, password) {
  const result = await pool.query(
    `SELECT id_user, username, password, role, id_karyawan, username AS display_name
     FROM users WHERE username = $1;`,
    [username],
  );
  const row = result.rows[0];
  if (!row || !(await verifyPassword(password, row.password))) return null;
  return publicUser(row);
}

async function createSession(user) {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 60 * 60 * 1000);
  await pool.query(
    'INSERT INTO user_sessions (id_user, token_hash, expires_at) VALUES ($1, $2, $3);',
    [user.id_user, tokenHash, expiresAt],
  );
  return { token, expiresAt };
}

function requestToken(req) {
  const authorization = req.get('authorization') || '';
  const bearer = /^Bearer\s+([A-Za-z0-9_-]+)$/i.exec(authorization);
  if (bearer) return bearer[1];

  const cookies = (req.headers.cookie || '').split(';');
  for (const cookie of cookies) {
    const [name, ...valueParts] = cookie.trim().split('=');
    if (name !== 'paymatrix_session') continue;
    try {
      return decodeURIComponent(valueParts.join('='));
    } catch {
      return null;
    }
  }
  return null;
}

async function authenticate(req, res, next) {
  const token = requestToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Silakan login untuk melanjutkan.', code: 'UNAUTHENTICATED' });
  }

  try {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const result = await pool.query(
      `SELECT s.id_session, u.id_user, u.username, u.role, u.id_karyawan, u.username AS display_name
       FROM user_sessions AS s
       INNER JOIN users AS u ON u.id_user = s.id_user
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW();`,
      [tokenHash],
    );
    const row = result.rows[0];
    if (!row) {
      return res.status(401).json({ error: 'Sesi tidak valid atau telah berakhir. Silakan login kembali.', code: 'UNAUTHENTICATED' });
    }
    req.user = publicUser(row);
    req.authSessionId = row.id_session;
    next();
  } catch (error) {
    next(error);
  }
}

function authorizeApiRequest(req, res, next) {
  if (req.user.role === 'HR') {
    if (req.method === 'POST' && /^\/payroll\/approve\/[^/]+\/?$/.test(req.path)) {
      return res.status(403).json({ error: 'Persetujuan payroll hanya dapat dilakukan oleh Finance / Approver.', code: 'FORBIDDEN' });
    }
    if (req.method === 'POST' && /^\/payroll\/apply-thr\/?$/.test(req.path)) {
      return res.status(403).json({ error: 'Penerapan THR hanya dapat dilakukan oleh Finance / Approver.', code: 'FORBIDDEN' });
    }
    return next();
  }

  if (req.user.role === 'FINANCE') {
    const allowedRead =
      req.method === 'GET' &&
      (/^\/periode(?:\/schema)?\/?$/.test(req.path) || /^\/payroll\/detail\/[^/]+\/?$/.test(req.path));
    const allowedApprove =
      req.method === 'POST' && /^\/payroll\/approve\/[^/]+\/?$/.test(req.path);
    const allowedThrApplication =
      req.method === 'POST' && /^\/payroll\/apply-thr\/?$/.test(req.path);
    if (allowedRead || allowedApprove || allowedThrApplication) return next();
  }

  if (req.user.role === 'KARYAWAN' && req.method === 'GET') {
    const match = /^\/slip-gaji\/([^/]+)\/?$/.exec(req.path);
    if (match) {
      let requestedEmployeeId;
      try {
        requestedEmployeeId = decodeURIComponent(match[1]);
      } catch {
        return res.status(403).json({ error: 'Peran Anda tidak memiliki akses ke fitur ini.', code: 'FORBIDDEN' });
      }
      if (String(req.user.id_karyawan) === requestedEmployeeId) return next();
    }
  }

  return res.status(403).json({ error: 'Peran Anda tidak memiliki akses ke fitur ini.', code: 'FORBIDDEN' });
}

async function revokeSession(sessionId) {
  await pool.query(
    'UPDATE user_sessions SET revoked_at = NOW() WHERE id_session = $1 AND revoked_at IS NULL;',
    [sessionId],
  );
}

module.exports = {
  SESSION_TTL_HOURS,
  initializeAuth,
  verifyCredentials,
  createSession,
  authenticate,
  authorizeApiRequest,
  revokeSession,
};