const crypto = require('crypto');
const { sql, poolPromise } = require('./db');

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

async function initializeAuth(pool) {
  await pool.request().query(`
    IF OBJECT_ID(N'dbo.users', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.users (
        id_user INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_users PRIMARY KEY,
        username VARCHAR(50) NOT NULL,
        [password] VARCHAR(255) NOT NULL,
        [role] VARCHAR(20) NOT NULL,
        id_karyawan INT NULL,
        CONSTRAINT UQ_users_username UNIQUE (username),
        CONSTRAINT CK_users_role CHECK ([role] IN ('HR', 'FINANCE', 'KARYAWAN')),
        CONSTRAINT FK_users_karyawan FOREIGN KEY (id_karyawan)
          REFERENCES dbo.karyawan(id_karyawan)
      );
    END;

    IF OBJECT_ID(N'dbo.user_sessions', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.user_sessions (
        id_session BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_user_sessions PRIMARY KEY,
        id_user INT NOT NULL,
        token_hash CHAR(64) NOT NULL,
        created_at DATETIME2(0) NOT NULL CONSTRAINT DF_user_sessions_created_at DEFAULT SYSUTCDATETIME(),
        expires_at DATETIME2(0) NOT NULL,
        revoked_at DATETIME2(0) NULL,
        CONSTRAINT FK_user_sessions_users FOREIGN KEY (id_user)
          REFERENCES dbo.users(id_user) ON DELETE CASCADE,
        CONSTRAINT UQ_user_sessions_token_hash UNIQUE (token_hash)
      );
    END;
  `);

  const demoUsers = [
    { username: 'admin_hr', password: 'hr123', role: 'HR', id_karyawan: null },
    { username: 'finance', password: 'fin123', role: 'FINANCE', id_karyawan: null },
    { username: 'andi', password: 'emp123', role: 'KARYAWAN', id_karyawan: 1 },
    { username: 'budi', password: 'emp123', role: 'KARYAWAN', id_karyawan: 2 },
    { username: 'angela', password: 'emp123', role: 'KARYAWAN', id_karyawan: 5 },
  ];

  for (const user of demoUsers) {
    const existing = await pool.request()
      .input('username', sql.VarChar(50), user.username)
      .query('SELECT 1 AS found FROM dbo.users WHERE username = @username;');
    if (existing.recordset.length) continue;

    const passwordHash = await hashPassword(user.password);
    await pool.request()
      .input('username', sql.VarChar(50), user.username)
      .input('password', sql.VarChar(255), passwordHash)
      .input('role', sql.VarChar(20), user.role)
      .input('id_karyawan', sql.Int, user.id_karyawan)
      .query(`
        INSERT INTO dbo.users (username, [password], [role], id_karyawan)
        VALUES (@username, @password, @role, @id_karyawan);
      `);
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
  const pool = await poolPromise;
  const result = await pool.request()
    .input('username', sql.VarChar(50), username)
    .query(`
      SELECT u.id_user, u.username, u.[password], u.[role], u.id_karyawan,
        k.nama_lengkap AS display_name
      FROM dbo.users AS u
      LEFT JOIN dbo.karyawan AS k ON k.id_karyawan = u.id_karyawan
      WHERE u.username = @username;
    `);
  const row = result.recordset[0];
  if (!row || !(await verifyPassword(password, row.password))) return null;
  return publicUser(row);
}

async function createSession(user) {
  const pool = await poolPromise;
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 60 * 60 * 1000);
  await pool.request()
    .input('id_user', sql.Int, user.id_user)
    .input('token_hash', sql.Char(64), tokenHash)
    .input('expires_at', sql.DateTime2, expiresAt)
    .query(`
      INSERT INTO dbo.user_sessions (id_user, token_hash, expires_at)
      VALUES (@id_user, @token_hash, @expires_at);
    `);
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
    const pool = await poolPromise;
    const result = await pool.request()
      .input('token_hash', sql.Char(64), tokenHash)
      .query(`
        SELECT s.id_session, u.id_user, u.username, u.[role], u.id_karyawan,
          k.nama_lengkap AS display_name
        FROM dbo.user_sessions AS s
        INNER JOIN dbo.users AS u ON u.id_user = s.id_user
        LEFT JOIN dbo.karyawan AS k ON k.id_karyawan = u.id_karyawan
        WHERE s.token_hash = @token_hash
          AND s.revoked_at IS NULL
          AND s.expires_at > SYSUTCDATETIME();
      `);
    const row = result.recordset[0];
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
  const pool = await poolPromise;
  await pool.request()
    .input('id_session', sql.BigInt, sessionId)
    .query(`
      UPDATE dbo.user_sessions
      SET revoked_at = SYSUTCDATETIME()
      WHERE id_session = @id_session AND revoked_at IS NULL;
    `);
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
