const express = require('express');
const { pool } = require('../db');

const router = express.Router();
const TABLES = {
  departemen: 'departemen',
  jabatan: 'jabatan',
  karyawan: 'karyawan',
  komponen_gaji: 'komponen_gaji',
  tarif_gaji_jabatan: 'tarif_gaji_jabatan',
  struktur_gaji_karyawan: 'struktur_gaji_karyawan',
  periode_payroll: 'periode_payroll',
  detail_payroll: 'detail_payroll',
  vw_struktur_gaji_aktif: 'vw_struktur_gaji_aktif',
  vw_laporan_slip_gaji: 'vw_laporan_slip_gaji',
};

const RESOURCES = {
  departemen: TABLES.departemen,
  jabatan: TABLES.jabatan,
  karyawan: TABLES.karyawan,
  komponen_gaji: TABLES.komponen_gaji,
  tarif_gaji_jabatan: TABLES.tarif_gaji_jabatan,
};

class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function quoteIdentifier(identifier) {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function tableIdentifier(table) {
  if (!Object.values(TABLES).includes(table)) {
    throw new ApiError(400, 'Objek database tidak diizinkan.', 'INVALID_OBJECT');
  }
  return `${quoteIdentifier('public')}.${quoteIdentifier(table)}`;
}

function routineIdentifier(routine) {
  if (!['sp_assign_struktur_gaji', 'sp_hitung_payroll_bulanan'].includes(routine)) {
    throw new ApiError(400, 'Prosedur database tidak diizinkan.', 'INVALID_ROUTINE');
  }
  return `${quoteIdentifier('public')}.${quoteIdentifier(routine)}`;
}

async function getColumns(table) {
  const result = await pool.query(`
    SELECT
      columns.column_name AS name,
      columns.data_type AS "typeName",
      columns.character_maximum_length AS "maxLength",
      columns.numeric_precision AS precision,
      columns.numeric_scale AS scale,
      (columns.is_nullable = 'YES') AS "isNullable",
      (columns.is_identity = 'YES') AS "isIdentity",
      (columns.is_generated <> 'NEVER') AS "isComputed",
      (columns.column_default IS NOT NULL) AS "hasDefault",
      EXISTS (
        SELECT 1
        FROM information_schema.table_constraints AS constraints
        INNER JOIN information_schema.key_column_usage AS keys
          ON keys.constraint_catalog = constraints.constraint_catalog
          AND keys.constraint_schema = constraints.constraint_schema
          AND keys.constraint_name = constraints.constraint_name
          AND keys.table_schema = columns.table_schema
          AND keys.table_name = columns.table_name
        WHERE constraints.constraint_type = 'PRIMARY KEY'
          AND constraints.table_schema = columns.table_schema
          AND constraints.table_name = columns.table_name
          AND keys.column_name = columns.column_name
      ) AS "isPrimaryKey"
    FROM information_schema.columns AS columns
    WHERE columns.table_schema = $1 AND columns.table_name = $2
    ORDER BY columns.ordinal_position;
  `, ['public', table]);

  if (result.rows.length === 0) {
    throw new ApiError(404, `Tabel atau view public.${table} tidak ditemukan.`, 'OBJECT_NOT_FOUND');
  }
  return result.rows;
}

function findColumn(columns, candidates) {
  const normalized = new Map(columns.map((column) => [column.name.toLowerCase(), column]));
  for (const candidate of candidates) {
    const column = normalized.get(candidate.toLowerCase());
    if (column) return column;
  }
  return null;
}

function getPrimaryKey(columns, candidates = []) {
  const primaryKeys = columns.filter((column) => column.isPrimaryKey);
  if (primaryKeys.length === 1) return primaryKeys[0];
  if (primaryKeys.length > 1) {
    const knownKey = findColumn(primaryKeys, candidates);
    if (knownKey) return knownKey;
    throw new ApiError(501, 'Operasi ini belum mendukung primary key gabungan.', 'COMPOSITE_KEY');
  }
  const knownKey = findColumn(columns, candidates);
  if (knownKey) return knownKey;
  throw new ApiError(500, 'Primary key tabel tidak dapat dikenali.', 'PRIMARY_KEY_NOT_FOUND');
}

function normalizeValue(column, value) {
  if (value === null || value === undefined) return null;
  const typeName = column.typeName.toLowerCase();
  if (typeName === 'boolean' || typeName === 'bit') {
    if (value === true || value === 1 || (typeof value === 'string' && ['1', 'true'].includes(value.trim().toLowerCase()))) return true;
    if (value === false || value === 0 || (typeof value === 'string' && ['0', 'false'].includes(value.trim().toLowerCase()))) return false;
    throw new ApiError(400, `Nilai ${column.name} harus berupa boolean.`, 'INVALID_VALUE');
  }
  if (['date', 'timestamp without time zone', 'timestamp with time zone'].includes(typeName) && typeof value === 'string') {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new ApiError(400, `Format tanggal ${column.name} tidak valid.`, 'INVALID_VALUE');
    }
    return date;
  }
  return value;
}

function writableColumns(columns) {
  return columns.filter((column) =>
    !column.isIdentity &&
    !column.isComputed &&
    !['timestamp', 'rowversion'].includes(column.typeName.toLowerCase()),
  );
}

function validateBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'Body harus berupa objek JSON.', 'INVALID_BODY');
  }
}

async function insertRecord(table, columns, values) {
  const writable = writableColumns(columns);
  const entries = Object.entries(values).filter(([, value]) => value !== undefined);
  const primaryKey = getPrimaryKey(columns, getIdCandidates(table));
  const allowed = new Set(writable.map((column) => column.name));
  const unknown = entries.map(([name]) => name).filter((name) => !allowed.has(name));
  if (unknown.length) {
    throw new ApiError(400, `Kolom tidak dapat ditulis: ${unknown.join(', ')}.`, 'INVALID_COLUMNS');
  }

  const names = entries.map(([name]) => quoteIdentifier(name));
  const parameters = entries.map(([name], index) => {
    const column = columns.find((item) => item.name === name);
    values[name] = normalizeValue(column, values[name]);
    return `$${index + 1}`;
  });
  const query = entries.length === 0
    ? `INSERT INTO ${tableIdentifier(table)} DEFAULT VALUES RETURNING *`
    : `INSERT INTO ${tableIdentifier(table)} (${names.join(', ')}) VALUES (${parameters.join(', ')}) RETURNING *`;
  const result = await pool.query(query, entries.map(([name]) => values[name]));
  return result.rows[0];
}

function pickBodyValue(body, aliases) {
  for (const alias of aliases) {
    if (Object.prototype.hasOwnProperty.call(body, alias)) return body[alias];
  }
  return undefined;
}

function mapAliases(body, columns, mappings) {
  const values = {};
  for (const [bodyAliases, columnAliases] of mappings) {
    const value = pickBodyValue(body, bodyAliases);
    const column = findColumn(columns, columnAliases);
    if (value !== undefined && column) values[column.name] = value;
  }
  return values;
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function getIdCandidates(table) {
  const candidates = {
    departemen: ['id_departemen', 'id'],
    jabatan: ['id_jabatan', 'id'],
    karyawan: ['id_karyawan', 'id'],
    komponen_gaji: ['id_komponen_gaji', 'id_komponen', 'id'],
    tarif_gaji_jabatan: ['id_tarif', 'id_tarif_gaji_jabatan', 'id'],
    struktur_gaji_karyawan: ['id_struktur_gaji', 'id_struktur', 'id'],
    periode_payroll: ['id_periode', 'id'],
    detail_payroll: ['id_detail_payroll', 'id_detail', 'id'],
  };
  return candidates[table] || ['id'];
}

function exposeSchema(columns) {
  return columns.map((column) => ({
    name: column.name,
    type: column.typeName,
    maxLength: column.maxLength,
    precision: column.precision,
    scale: column.scale,
    nullable: column.isNullable,
    identity: column.isIdentity,
    computed: column.isComputed,
    hasDefault: column.hasDefault,
    primaryKey: column.isPrimaryKey,
    writable: writableColumns([column]).length === 1,
  }));
}

for (const [resource, table] of Object.entries(RESOURCES)) {
  router.get(`/${resource}/schema`, asyncRoute(async (req, res) => {
    const columns = await getColumns(table);
    res.json({ data: exposeSchema(columns) });
  }));

  router.get(`/${resource}`, asyncRoute(async (req, res) => {
    const columns = await getColumns(table);
    const primaryKey = getPrimaryKey(columns, getIdCandidates(table));
    let activeFilter = '';
    const values = [];
    if (resource === 'karyawan') {
      const statusColumn = findColumn(columns, ['status_karyawan']);
      const activeColumn = findColumn(columns, ['status_aktif', 'is_active', 'is_aktif', 'aktif']);
      if (statusColumn) {
        values.push('NONAKTIF');
        activeFilter = `WHERE (${quoteIdentifier(statusColumn.name)} IS NULL OR UPPER(${quoteIdentifier(statusColumn.name)}) <> UPPER($1))`;
      } else if (activeColumn) {
        values.push(true);
        activeFilter = `WHERE ${quoteIdentifier(activeColumn.name)} = $1`;
      } else {
        throw new ApiError(500, 'Kolom status karyawan tidak ditemukan untuk memfilter data nonaktif.', 'SCHEMA_MISMATCH');
      }
    }
    const result = await pool.query(
      `SELECT * FROM ${tableIdentifier(table)} ${activeFilter} ORDER BY ${quoteIdentifier(primaryKey.name)} DESC LIMIT 500`,
      values,
    );
    res.json({ data: result.rows });
  }));

  router.get(`/${resource}/:id`, asyncRoute(async (req, res) => {
    const columns = await getColumns(table);
    const primaryKey = getPrimaryKey(columns, getIdCandidates(table));
    const result = await pool.query(
      `SELECT * FROM ${tableIdentifier(table)} WHERE ${quoteIdentifier(primaryKey.name)} = $1`,
      [normalizeValue(primaryKey, req.params.id)],
    );
    if (!result.rows[0]) throw new ApiError(404, 'Data tidak ditemukan.', 'RECORD_NOT_FOUND');
    res.json({ data: result.rows[0] });
  }));

  router.post(`/${resource}`, asyncRoute(async (req, res) => {
    validateBody(req.body);
    const created = await insertRecord(table, await getColumns(table), req.body);
    res.status(201).json({ data: created, message: 'Data berhasil ditambahkan.' });
  }));

  router.put(`/${resource}/:id`, asyncRoute(async (req, res) => {
    validateBody(req.body);
    const columns = await getColumns(table);
    const primaryKey = getPrimaryKey(columns, getIdCandidates(table));
    const writable = writableColumns(columns).filter((column) => column.name !== primaryKey.name);
    const entries = Object.entries(req.body);
    const allowed = new Set(writable.map((column) => column.name));
    const unknown = entries.map(([name]) => name).filter((name) => !allowed.has(name));
    if (unknown.length) {
      throw new ApiError(400, `Kolom tidak dapat diubah: ${unknown.join(', ')}.`, 'INVALID_COLUMNS');
    }
    if (entries.length === 0) throw new ApiError(400, 'Tidak ada perubahan yang dikirim.', 'EMPTY_UPDATE');

    const values = entries.map(([name, value]) => {
      const column = columns.find((item) => item.name === name);
      return normalizeValue(column, value);
    });
    const assignments = entries.map(([name], index) =>
      `${quoteIdentifier(name)} = $${index + 1}`,
    );
    values.push(normalizeValue(primaryKey, req.params.id));
    const result = await pool.query(
      `UPDATE ${tableIdentifier(table)} SET ${assignments.join(', ')} WHERE ${quoteIdentifier(primaryKey.name)} = $${values.length} RETURNING *`,
      values,
    );
    if (!result.rows[0]) throw new ApiError(404, 'Data tidak ditemukan.', 'RECORD_NOT_FOUND');
    res.json({ data: result.rows[0], message: 'Data berhasil diperbarui.' });
  }));

  router.delete(`/${resource}/:id`, asyncRoute(async (req, res) => {
    const columns = await getColumns(table);
    const primaryKey = getPrimaryKey(columns, getIdCandidates(table));
    if (resource === 'karyawan') {
      const statusColumn = findColumn(columns, ['status_karyawan']);
      const activeColumn = findColumn(columns, ['status_aktif']);
      if (!statusColumn || !activeColumn) {
        throw new ApiError(500, 'Kolom status_karyawan atau status_aktif tidak ditemukan.', 'SCHEMA_MISMATCH');
      }
      const result = await pool.query(`
        UPDATE ${tableIdentifier(table)}
        SET ${quoteIdentifier(statusColumn.name)} = $1,
            ${quoteIdentifier(activeColumn.name)} = $2
        WHERE ${quoteIdentifier(primaryKey.name)} = $3
        RETURNING *
      `, ['NONAKTIF', false, normalizeValue(primaryKey, req.params.id)]);
      if (!result.rows[0]) throw new ApiError(404, 'Data tidak ditemukan.', 'RECORD_NOT_FOUND');
      return res.json({
        data: result.rows[0],
        message: 'Data karyawan berhasil dihapus (dinonaktifkan).',
      });
    }
    const activeColumn = findColumn(columns, ['is_active', 'is_aktif', 'status_aktif', 'aktif']);
    const canSoftDelete = activeColumn && ['boolean', 'bit'].includes(activeColumn.typeName.toLowerCase());
    let result;
    if (canSoftDelete) {
      result = await pool.query(`
        UPDATE ${tableIdentifier(table)}
        SET ${quoteIdentifier(activeColumn.name)} = $1
        WHERE ${quoteIdentifier(primaryKey.name)} = $2
        RETURNING *
      `, [false, normalizeValue(primaryKey, req.params.id)]);
    } else {
      result = await pool.query(
        `DELETE FROM ${tableIdentifier(table)} WHERE ${quoteIdentifier(primaryKey.name)} = $1 RETURNING *`,
        [normalizeValue(primaryKey, req.params.id)],
      );
    }
    if (!result.rows[0]) throw new ApiError(404, 'Data tidak ditemukan.', 'RECORD_NOT_FOUND');
    res.json({
      data: result.rows[0],
      message: canSoftDelete ? 'Data berhasil dinonaktifkan.' : 'Data berhasil dihapus.',
    });
  }));
}

router.get('/struktur-gaji/schema', asyncRoute(async (req, res) => {
  res.json({ data: exposeSchema(await getColumns(TABLES.struktur_gaji_karyawan)) });
}));

router.post('/struktur-gaji/assign-all', asyncRoute(async (req, res) => {
  const employees = await pool.query(`
    SELECT id_karyawan
    FROM ${tableIdentifier(TABLES.karyawan)}
    WHERE status_karyawan = $1
    ORDER BY id_karyawan
  `, ['AKTIF']);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const employee of employees.rows) {
      await client.query(`CALL ${routineIdentifier('sp_assign_struktur_gaji')}($1)`, [employee.id_karyawan]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  res.json({
    data: [{ karyawan_diproses: employees.rowCount }],
    message: 'Auto-assign struktur gaji untuk seluruh karyawan aktif selesai.',
  });
}));

router.get('/struktur-gaji/:id_karyawan', asyncRoute(async (req, res) => {
  const view = TABLES.vw_struktur_gaji_aktif;
  const columns = await getColumns(view);
  const employeeColumn = findColumn(columns, ['id_karyawan', 'employee_id', 'id_employee']);
  if (!employeeColumn) {
    throw new ApiError(500, 'View vw_struktur_gaji_aktif tidak memiliki kolom ID karyawan yang dikenali.', 'SCHEMA_MISMATCH');
  }
  const result = await pool.query(
    `SELECT * FROM ${tableIdentifier(view)} WHERE ${quoteIdentifier(employeeColumn.name)} = $1`,
    [normalizeValue(employeeColumn, req.params.id_karyawan)],
  );
  res.json({ data: result.rows });
}));

router.post('/struktur-gaji', asyncRoute(async (req, res) => {
  validateBody(req.body);
  const table = TABLES.struktur_gaji_karyawan;
  const columns = await getColumns(table);
  const employeeAliases = ['id_karyawan', 'employee_id', 'id_employee'];
  const componentAliases = ['id_komponen_gaji', 'id_komponen', 'component_id', 'id_component'];
  const amountAliases = ['nominal', 'nominal_gaji', 'jumlah', 'jumlah_gaji', 'nilai', 'nilai_komponen', 'amount'];
  const employeeColumn = findColumn(columns, employeeAliases);
  const componentColumn = findColumn(columns, componentAliases);
  const amountColumn = findColumn(columns, amountAliases);
  if (!employeeColumn || !componentColumn || !amountColumn) {
    throw new ApiError(
      500,
      'Kolom karyawan, komponen, atau nominal pada struktur_gaji_karyawan tidak sesuai dengan skema yang dikenali.',
      'SCHEMA_MISMATCH',
    );
  }
  const employeeId = pickBodyValue(req.body, employeeAliases);
  const componentId = pickBodyValue(req.body, componentAliases);
  const amount = pickBodyValue(req.body, amountAliases);
  if (employeeId === undefined || componentId === undefined || amount === undefined) {
    throw new ApiError(400, 'id_karyawan, id_komponen_gaji, dan nominal wajib diisi.', 'REQUIRED_FIELDS');
  }

  const values = {
    [employeeColumn.name]: employeeId,
    [componentColumn.name]: componentId,
    [amountColumn.name]: amount,
  };
  const effectiveColumn = findColumn(columns, [
    'tanggal_mulai',
    'tanggal_berlaku',
    'tanggal_efektif',
    'berlaku_mulai',
    'effective_from',
    'effectivefrom',
  ]);
  const effectiveValue = pickBodyValue(req.body, ['tanggal_mulai', 'tanggal_efektif', 'effectiveFrom', 'effective_from']);
  if (effectiveColumn && !effectiveColumn.isNullable && !effectiveColumn.hasDefault && !effectiveValue) {
    throw new ApiError(400, 'Tanggal efektif komponen wajib diisi.', 'EFFECTIVE_DATE_REQUIRED');
  }
  const optionalMappings = [
    [['tanggal_mulai', 'tanggal_efektif', 'effectiveFrom', 'effective_from'], ['tanggal_mulai', 'tanggal_berlaku', 'tanggal_efektif', 'berlaku_mulai', 'effective_from', 'effectivefrom']],
    [['tanggal_selesai', 'effectiveTo', 'effective_to'], ['tanggal_selesai', 'berlaku_sampai', 'effective_to', 'effectiveto']],
    [['keterangan', 'notes'], ['keterangan', 'catatan', 'notes']],
  ];
  Object.assign(values, mapAliases(req.body, columns, optionalMappings));
  const activeColumn = findColumn(columns, ['is_aktif', 'is_active', 'aktif']);
  if (activeColumn) values[activeColumn.name] = true;
  const created = await insertRecord(table, columns, values);
  res.status(201).json({ data: created, message: 'Komponen struktur gaji berhasil ditambahkan.' });
}));

router.post('/struktur-gaji/auto-assign/:id_karyawan', asyncRoute(async (req, res) => {
  const columns = await getColumns(TABLES.karyawan);
  const employeeKey = getPrimaryKey(columns, getIdCandidates(TABLES.karyawan));
  await pool.query(
    `CALL ${routineIdentifier('sp_assign_struktur_gaji')}($1)`,
    [normalizeValue(employeeKey, req.params.id_karyawan)],
  );
  res.json({ data: [], message: 'Struktur gaji berhasil dibuat dari matriks tarif.' });
}));

router.get('/periode/schema', asyncRoute(async (req, res) => {
  res.json({ data: exposeSchema(await getColumns(TABLES.periode_payroll)) });
}));

router.get('/periode', asyncRoute(async (req, res) => {
  const columns = await getColumns(TABLES.periode_payroll);
  const primaryKey = getPrimaryKey(columns, getIdCandidates(TABLES.periode_payroll));
  const result = await pool.query(
    `SELECT * FROM ${tableIdentifier(TABLES.periode_payroll)} ORDER BY ${quoteIdentifier(primaryKey.name)} DESC LIMIT 500`,
  );
  res.json({ data: result.rows });
}));

router.post('/periode', asyncRoute(async (req, res) => {
  validateBody(req.body);
  const columns = await getColumns(TABLES.periode_payroll);
  const year = Number(pickBodyValue(req.body, ['tahun', 'year']));
  const month = Number(pickBodyValue(req.body, ['bulan', 'month']));
  if (!Number.isInteger(year) || year < 2000 || year > 2200) {
    throw new ApiError(400, 'Tahun periode tidak valid.', 'INVALID_YEAR');
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new ApiError(400, 'Bulan periode harus antara 1 dan 12.', 'INVALID_MONTH');
  }

  const mappings = [
    [['kode_periode', 'code'], ['kode_periode', 'period_code', 'code']],
    [['tahun', 'year'], ['tahun', 'year']],
    [['bulan', 'month'], ['bulan', 'month']],
    [['tanggal_mulai', 'startDate', 'periodStart'], ['tanggal_mulai', 'tanggal_awal', 'period_start', 'start_date']],
    [['tanggal_selesai', 'endDate', 'periodEnd'], ['tanggal_selesai', 'tanggal_akhir', 'period_end', 'end_date']],
    [['tanggal_pembayaran', 'tanggal_bayar', 'paymentDate'], ['tanggal_pembayaran', 'tanggal_bayar', 'payment_date']],
    [['versi_aturan_pajak', 'taxRuleVersion', 'tax_rule_version'], ['versi_aturan_pajak', 'tax_rule_version', 'taxruleversion']],
  ];
  const values = mapAliases(req.body, columns, mappings);
  const codeColumn = findColumn(columns, ['kode_periode', 'period_code', 'code']);
  if (codeColumn && values[codeColumn.name] === undefined) {
    values[codeColumn.name] = `${year}-${String(month).padStart(2, '0')}`;
  }
  const taxVersionColumn = findColumn(columns, ['versi_aturan_pajak', 'tax_rule_version', 'taxruleversion']);
  if (taxVersionColumn && !taxVersionColumn.isNullable && !taxVersionColumn.hasDefault && !values[taxVersionColumn.name]) {
    throw new ApiError(400, 'Versi aturan pajak wajib dipilih untuk periode ini.', 'TAX_RULE_REQUIRED');
  }
  const statusColumn = findColumn(columns, ['status_payroll', 'status']);
  if (statusColumn) values[statusColumn.name] = 'DRAFT';
  const start = pickBodyValue(req.body, ['tanggal_mulai', 'startDate', 'periodStart']);
  const end = pickBodyValue(req.body, ['tanggal_selesai', 'endDate', 'periodEnd']);
  if (start && end && new Date(start) > new Date(end)) {
    throw new ApiError(400, 'Tanggal mulai periode harus sebelum atau sama dengan tanggal selesai.', 'INVALID_PERIOD_RANGE');
  }

  const created = await insertRecord(TABLES.periode_payroll, columns, values);
  res.status(201).json({ data: created, message: 'Periode payroll DRAFT berhasil dibuat.' });
}));

router.post('/payroll/apply-thr', asyncRoute(async (req, res) => {
  validateBody(req.body);
  const periodId = Number(req.body.id_periode);
  const thrType = typeof req.body.jenis_thr === 'string' ? req.body.jenis_thr.trim().toUpperCase() : '';
  if (!Number.isInteger(periodId) || periodId < 1) {
    throw new ApiError(400, 'id_periode harus berupa bilangan bulat positif.', 'INVALID_PERIOD_ID');
  }
  if (!['MUSLIM', 'NON_MUSLIM'].includes(thrType)) {
    throw new ApiError(400, 'jenis_thr harus MUSLIM atau NON_MUSLIM.', 'INVALID_THR_TYPE');
  }

  const [periodColumns, employeeColumns, structureColumns, componentColumns] = await Promise.all([
    getColumns(TABLES.periode_payroll),
    getColumns(TABLES.karyawan),
    getColumns(TABLES.struktur_gaji_karyawan),
    getColumns(TABLES.komponen_gaji),
  ]);
  const requireColumn = (columns, aliases, label) => {
    const column = findColumn(columns, aliases);
    if (!column) throw new ApiError(500, `Kolom ${label} tidak ditemukan.`, 'SCHEMA_MISMATCH');
    return column;
  };
  const periodKey = getPrimaryKey(periodColumns, getIdCandidates(TABLES.periode_payroll));
  const periodMonth = requireColumn(periodColumns, ['bulan', 'month'], 'bulan periode');
  const periodYear = requireColumn(periodColumns, ['tahun', 'year'], 'tahun periode');
  const periodStatus = requireColumn(periodColumns, ['status_payroll', 'status'], 'status periode');
  const employeeKey = getPrimaryKey(employeeColumns, getIdCandidates(TABLES.karyawan));
  const employeeReligion = requireColumn(employeeColumns, ['agama', 'religion'], 'agama karyawan');
  const employeeStatus = requireColumn(employeeColumns, ['status_karyawan', 'employment_status'], 'status karyawan');
  const employeeStartDate = requireColumn(employeeColumns, ['tanggal_masuk', 'tanggal_mulai_bekerja', 'start_date'], 'tanggal masuk karyawan');
  const employeeActive = findColumn(employeeColumns, ['status_aktif', 'is_active', 'is_aktif', 'aktif']);
  const structureEmployee = requireColumn(structureColumns, ['id_karyawan', 'employee_id'], 'id karyawan struktur gaji');
  const structureComponent = requireColumn(structureColumns, ['id_komponen', 'id_komponen_gaji', 'component_id'], 'id komponen struktur gaji');
  const structureAmount = requireColumn(structureColumns, ['nominal', 'amount'], 'nominal struktur gaji');
  const structureEffectiveDate = requireColumn(structureColumns, ['tanggal_efektif', 'tanggal_mulai', 'effective_from'], 'tanggal efektif struktur gaji');
  const structureActive = requireColumn(structureColumns, ['is_aktif', 'is_active', 'aktif'], 'status aktif struktur gaji');
  const structureKey = getPrimaryKey(structureColumns, getIdCandidates(TABLES.struktur_gaji_karyawan));
  const componentKey = requireColumn(componentColumns, ['id_komponen', 'id_komponen_gaji', 'id'], 'id komponen gaji');
  const componentCode = requireColumn(componentColumns, ['kode_komponen', 'code'], 'kode komponen gaji');
  const componentType = requireColumn(componentColumns, ['jenis_komponen', 'direction'], 'jenis komponen gaji');
  const componentNature = requireColumn(componentColumns, ['sifat_komponen', 'nature'], 'sifat komponen gaji');
  const componentTax = requireColumn(componentColumns, ['perlakuan_pajak', 'tax_treatment'], 'perlakuan pajak komponen');
  const componentBpjs = requireColumn(componentColumns, ['perlakuan_bpjs', 'bpjs_treatment'], 'perlakuan BPJS komponen');
  const structureTariff = findColumn(structureColumns, ['id_tarif', 'id_tarif_gaji_jabatan', 'tariff_id']);
  const code = thrType === 'MUSLIM' ? 'THR_MUSLIM' : 'THR_NON_MUSLIM';
  const client = await pool.connect();
  let payrollStatus;
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    const periodResult = await client.query(`
      SELECT
        ${quoteIdentifier(periodMonth.name)} AS "bulan",
        ${quoteIdentifier(periodYear.name)} AS "tahun",
        ${quoteIdentifier(periodStatus.name)} AS "status_payroll"
      FROM ${tableIdentifier(TABLES.periode_payroll)}
      WHERE ${quoteIdentifier(periodKey.name)} = $1
      FOR UPDATE
    `, [normalizeValue(periodKey, periodId)]);
    const period = periodResult.rows[0];
    if (!period) throw new ApiError(404, 'Periode payroll tidak ditemukan.', 'RECORD_NOT_FOUND');
    payrollStatus = String(period.status_payroll || '').trim().toUpperCase();
    if (!['DRAFT', 'CALCULATED'].includes(payrollStatus)) {
      throw new ApiError(409, 'THR hanya dapat diterapkan pada periode DRAFT atau CALCULATED.', 'INVALID_PERIOD_STATUS');
    }

    const year = Number(period.tahun);
    const month = Number(period.bulan);
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
      throw new ApiError(500, 'Bulan atau tahun periode payroll tidak valid.', 'INVALID_PERIOD');
    }
    const effectiveDate = `${year}-${String(month).padStart(2, '0')}-01`;
    const periodEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    const componentResult = await client.query(`
      SELECT *
      FROM ${tableIdentifier(TABLES.komponen_gaji)}
      WHERE ${quoteIdentifier(componentCode.name)} = $1
      FOR SHARE
    `, [code]);
    if (componentResult.rows.length !== 1) {
      throw new ApiError(409, `Komponen ${code} harus tersedia tepat satu kali pada master komponen gaji.`, 'THR_COMPONENT_NOT_CONFIGURED');
    }
    const component = componentResult.rows[0];
    const bpjsValue = component[componentBpjs.name];
    const bpjsExcluded = bpjsValue === false || bpjsValue === 0 ||
      (typeof bpjsValue === 'string' && ['0', 'false'].includes(bpjsValue.trim().toLowerCase()));
    if (
      String(component[componentType.name]).trim().toUpperCase() !== 'PENGHASILAN' ||
      String(component[componentNature.name]).trim().toUpperCase() !== 'TIDAK_TETAP' ||
      String(component[componentTax.name]).trim().toUpperCase() !== 'OBJEK_TIDAK_TERATUR' ||
      !bpjsExcluded
    ) {
      throw new ApiError(
        409,
        `Komponen ${code} harus berupa PENGHASILAN, TIDAK_TETAP, OBJEK_TIDAK_TERATUR, dan tidak dikenakan BPJS.`,
        'INVALID_THR_COMPONENT',
      );
    }

    const activeEmployeeFilter = employeeActive
      ? `AND employee.${quoteIdentifier(employeeActive.name)} = TRUE`
      : '';
    const religionFilter = thrType === 'MUSLIM'
      ? `UPPER(BTRIM(employee.${quoteIdentifier(employeeReligion.name)}::text)) = 'ISLAM'`
      : `employee.${quoteIdentifier(employeeReligion.name)} IS NOT NULL AND UPPER(BTRIM(employee.${quoteIdentifier(employeeReligion.name)}::text)) <> 'ISLAM'`;
    const rowsResult = await client.query(`
      SELECT
        employee.${quoteIdentifier(employeeKey.name)} AS "id_karyawan",
        employee.${quoteIdentifier(employeeStartDate.name)} AS "tanggal_masuk",
        COALESCE(SUM(
          CASE
            WHEN UPPER(BTRIM(salary_component.${quoteIdentifier(componentType.name)}::text)) = 'PENGHASILAN'
              AND (
                UPPER(BTRIM(salary_component.${quoteIdentifier(componentCode.name)}::text)) = 'GAPOK'
                OR UPPER(BTRIM(salary_component.${quoteIdentifier(componentNature.name)}::text)) = 'TETAP'
              )
            THEN structure.${quoteIdentifier(structureAmount.name)}
            ELSE 0
          END
        ), 0)::numeric(19, 4) AS "upah_bulanan"
      FROM ${tableIdentifier(TABLES.karyawan)} AS employee
      LEFT JOIN ${tableIdentifier(TABLES.struktur_gaji_karyawan)} AS structure
        ON structure.${quoteIdentifier(structureEmployee.name)} = employee.${quoteIdentifier(employeeKey.name)}
        AND structure.${quoteIdentifier(structureActive.name)} = TRUE
        AND structure.${quoteIdentifier(structureEffectiveDate.name)} <= $1::date
      LEFT JOIN ${tableIdentifier(TABLES.komponen_gaji)} AS salary_component
        ON salary_component.${quoteIdentifier(componentKey.name)} = structure.${quoteIdentifier(structureComponent.name)}
      WHERE ${religionFilter}
        AND UPPER(BTRIM(employee.${quoteIdentifier(employeeStatus.name)}::text)) = 'AKTIF'
        ${activeEmployeeFilter}
      GROUP BY employee.${quoteIdentifier(employeeKey.name)}, employee.${quoteIdentifier(employeeStartDate.name)}
    `, [periodEnd]);

    let updatedCount = 0;
    let insertedCount = 0;
    for (const employee of rowsResult.rows) {
      const tenureResult = await client.query(`
        SELECT (
          EXTRACT(YEAR FROM age($1::date, $2::date)) * 12
          + EXTRACT(MONTH FROM age($1::date, $2::date))
        )::int AS months
      `, [periodEnd, employee.tanggal_masuk]);
      const fullMonths = Math.max(0, Number(tenureResult.rows[0].months));
      if (fullMonths < 1) continue;
      const monthlyWage = String(employee.upah_bulanan);
      if (!Number.isFinite(Number(monthlyWage)) || Number(monthlyWage) <= 0) {
        throw new ApiError(409, `Karyawan ${employee.id_karyawan} tidak memiliki gaji pokok atau tunjangan tetap untuk dasar THR.`, 'THR_WAGE_NOT_CONFIGURED');
      }
      const amountResult = await client.query(
        'SELECT ROUND($1::numeric * LEAST($2::integer, 12) / 12, 2) AS amount',
        [monthlyWage, fullMonths],
      );
      const amount = amountResult.rows[0].amount;
      const existing = await client.query(`
        SELECT *
        FROM ${tableIdentifier(TABLES.struktur_gaji_karyawan)}
        WHERE ${quoteIdentifier(structureEmployee.name)} = $1
          AND ${quoteIdentifier(structureComponent.name)} = $2
          AND ${quoteIdentifier(structureEffectiveDate.name)} >= $3::date
          AND ${quoteIdentifier(structureEffectiveDate.name)} < ($3::date + INTERVAL '1 month')
        FOR UPDATE
      `, [employee.id_karyawan, component[componentKey.name], effectiveDate]);
      if (existing.rows.length > 1) {
        throw new ApiError(409, `Ditemukan baris THR ganda untuk karyawan ${employee.id_karyawan} pada periode ini.`, 'DUPLICATE_THR_ROWS');
      }
      if (existing.rows[0]) {
        const assignments = [
          `${quoteIdentifier(structureAmount.name)} = $1`,
          `${quoteIdentifier(structureEffectiveDate.name)} = $2`,
          `${quoteIdentifier(structureActive.name)} = TRUE`,
        ];
        if (structureTariff) assignments.push(`${quoteIdentifier(structureTariff.name)} = NULL`);
        await client.query(`
          UPDATE ${tableIdentifier(TABLES.struktur_gaji_karyawan)}
          SET ${assignments.join(', ')}
          WHERE ${quoteIdentifier(structureKey.name)} = $3
        `, [amount, effectiveDate, existing.rows[0][structureKey.name]]);
        updatedCount += 1;
      } else {
        const names = [
          quoteIdentifier(structureEmployee.name),
          quoteIdentifier(structureComponent.name),
          quoteIdentifier(structureAmount.name),
          quoteIdentifier(structureEffectiveDate.name),
          quoteIdentifier(structureActive.name),
        ];
        if (structureTariff) names.push(quoteIdentifier(structureTariff.name));
        const insertValues = [employee.id_karyawan, component[componentKey.name], amount, effectiveDate, true];
        const placeholders = insertValues.map((_, index) => `$${index + 1}`);
        if (structureTariff) placeholders.push('NULL');
        await client.query(`
          INSERT INTO ${tableIdentifier(TABLES.struktur_gaji_karyawan)} (${names.join(', ')})
          VALUES (${placeholders.join(', ')})
        `, insertValues);
        insertedCount += 1;
      }
    }

    if (payrollStatus === 'CALCULATED') {
      await client.query(`CALL ${routineIdentifier('sp_hitung_payroll_bulanan')}($1)`, [periodId]);
    }
    await client.query('COMMIT');
    const counts = {
      karyawan_diproses: rowsResult.rows.length,
      baris_ditambahkan: insertedCount,
      baris_diperbarui: updatedCount,
      payroll_dihitung_ulang: payrollStatus === 'CALCULATED',
    };
    const groupLabel = thrType === 'MUSLIM' ? 'Muslim' : 'Non-Muslim';
    const message = payrollStatus === 'CALCULATED'
      ? `THR ${groupLabel} diterapkan ke ${counts.karyawan_diproses} karyawan. Payroll dihitung ulang.`
      : `THR ${groupLabel} diterapkan ke ${counts.karyawan_diproses} karyawan. Jalankan kalkulasi payroll untuk memperbarui hasil periode DRAFT.`;
    res.json({ data: counts, message });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

router.post('/payroll/hitung/:id_periode', asyncRoute(async (req, res) => {
  const columns = await getColumns(TABLES.periode_payroll);
  const periodKey = getPrimaryKey(columns, getIdCandidates(TABLES.periode_payroll));
  const result = await pool.query(
    `CALL ${routineIdentifier('sp_hitung_payroll_bulanan')}($1)`,
    [normalizeValue(periodKey, req.params.id_periode)],
  );
  res.json({ data: result.rows, message: 'Proses kalkulasi payroll selesai.' });
}));

router.get('/payroll/detail/:id_periode', asyncRoute(async (req, res) => {
  const [detailColumns, employeeColumns, departmentColumns, positionColumns] = await Promise.all([
    getColumns(TABLES.detail_payroll),
    getColumns(TABLES.karyawan),
    getColumns(TABLES.departemen),
    getColumns(TABLES.jabatan),
  ]);
  const periodColumn = findColumn(detailColumns, ['id_periode', 'id_payroll_period', 'payroll_period_id']);
  const detailEmployeeColumn = findColumn(detailColumns, ['id_karyawan', 'id_employee', 'employee_id']);
  const employeeKey = getPrimaryKey(employeeColumns, getIdCandidates(TABLES.karyawan));
  const employeeDepartmentColumn = findColumn(employeeColumns, ['id_departemen', 'department_id', 'id_department']);
  const departmentKey = getPrimaryKey(departmentColumns, getIdCandidates(TABLES.departemen));
  const employeePositionColumn = findColumn(employeeColumns, ['id_jabatan', 'position_id', 'id_position']);
  const positionKey = getPrimaryKey(positionColumns, getIdCandidates(TABLES.jabatan));
  const departmentName = findColumn(departmentColumns, ['nama_departemen', 'nama', 'name']);
  const positionName = findColumn(positionColumns, ['nama_jabatan', 'nama', 'name']);
  const employeeName = findColumn(employeeColumns, ['nama_karyawan', 'nama_lengkap', 'nama', 'full_name']);
  const employeeNumber = findColumn(employeeColumns, [
    'nomor_karyawan',
    'nomor_induk_karyawan',
    'no_induk_karyawan',
    'no_karyawan',
    'employee_number',
  ]);
  if (!periodColumn || !detailEmployeeColumn || !employeeDepartmentColumn || !employeePositionColumn) {
    throw new ApiError(500, 'Relasi detail payroll ke periode, karyawan, departemen, atau jabatan tidak dikenali.', 'SCHEMA_MISMATCH');
  }

  const select = ['payroll.*'];
  if (employeeName) select.push(`employee.${quoteIdentifier(employeeName.name)} AS "nama_karyawan"`);
  if (employeeNumber) select.push(`employee.${quoteIdentifier(employeeNumber.name)} AS "nomor_karyawan"`);
  if (departmentName) select.push(`department.${quoteIdentifier(departmentName.name)} AS "nama_departemen"`);
  if (positionName) select.push(`position.${quoteIdentifier(positionName.name)} AS "nama_jabatan"`);

  const periodKey = getPrimaryKey(await getColumns(TABLES.periode_payroll), getIdCandidates(TABLES.periode_payroll));
  const query = `
    SELECT ${select.join(', ')}
    FROM ${tableIdentifier(TABLES.detail_payroll)} AS payroll
    INNER JOIN ${tableIdentifier(TABLES.karyawan)} AS employee
      ON employee.${quoteIdentifier(employeeKey.name)} = payroll.${quoteIdentifier(detailEmployeeColumn.name)}
    LEFT JOIN ${tableIdentifier(TABLES.departemen)} AS department
      ON department.${quoteIdentifier(departmentKey.name)} = employee.${quoteIdentifier(employeeDepartmentColumn.name)}
    LEFT JOIN ${tableIdentifier(TABLES.jabatan)} AS position
      ON position.${quoteIdentifier(positionKey.name)} = employee.${quoteIdentifier(employeePositionColumn.name)}
    WHERE payroll.${quoteIdentifier(periodColumn.name)} = $1
  `;
  const result = await pool.query(query, [normalizeValue(periodKey, req.params.id_periode)]);
  res.json({ data: result.rows });
}));

router.post('/payroll/approve/:id_periode', asyncRoute(async (req, res) => {
  const columns = await getColumns(TABLES.periode_payroll);
  const periodKey = getPrimaryKey(columns, getIdCandidates(TABLES.periode_payroll));
  const statusColumn = findColumn(columns, ['status_payroll', 'status']);
  if (!statusColumn) {
    throw new ApiError(500, 'Kolom status payroll tidak ditemukan pada periode_payroll.', 'SCHEMA_MISMATCH');
  }

  const id = normalizeValue(periodKey, req.params.id_periode);
  const result = await pool.query(`
    UPDATE ${tableIdentifier(TABLES.periode_payroll)}
    SET ${quoteIdentifier(statusColumn.name)} = 'APPROVED'
    WHERE ${quoteIdentifier(periodKey.name)} = $1
      AND UPPER(${quoteIdentifier(statusColumn.name)}::text) IN ('CALCULATED', 'REVIEWED')
    RETURNING *
  `, [id]);
  if (!result.rows[0]) {
    const current = await pool.query(
      `SELECT ${quoteIdentifier(statusColumn.name)} AS "status" FROM ${tableIdentifier(TABLES.periode_payroll)} WHERE ${quoteIdentifier(periodKey.name)} = $1`,
      [id],
    );
    if (!current.rows[0]) throw new ApiError(404, 'Periode payroll tidak ditemukan.', 'RECORD_NOT_FOUND');
    const status = String(current.rows[0].status).toUpperCase();
    throw new ApiError(409, `Periode berstatus ${status} tidak dapat disetujui. Hitung dan review payroll terlebih dahulu.`, 'INVALID_TRANSITION');
  }
  res.json({
    data: result.rows[0],
    message: 'Payroll disetujui. Trigger database akan menerbitkan slip gaji jika konfigurasinya tersedia.',
  });
}));

router.get('/slip-gaji/:id_karyawan', asyncRoute(async (req, res) => {
  const view = TABLES.vw_laporan_slip_gaji;
  const columns = await getColumns(view);
  const employeeColumn = findColumn(columns, ['id_karyawan', 'employee_id', 'id_employee']);
  let employeeValue = req.params.id_karyawan;
  let filterColumn = employeeColumn;
  if (!filterColumn) {
    const viewNumberColumn = findColumn(columns, [
      'nomor_induk_karyawan',
      'nomor_karyawan',
      'no_karyawan',
      'employee_number',
    ]);
    const employeeColumns = await getColumns(TABLES.karyawan);
    const employeeKey = getPrimaryKey(employeeColumns, getIdCandidates(TABLES.karyawan));
    const employeeNumberColumn = findColumn(employeeColumns, [
      'nomor_induk_karyawan',
      'nomor_karyawan',
      'no_induk_karyawan',
      'no_karyawan',
      'employee_number',
    ]);
    if (!viewNumberColumn || !employeeNumberColumn) {
      throw new ApiError(500, 'View slip tidak dapat dipetakan ke nomor karyawan.', 'SCHEMA_MISMATCH');
    }
    const employee = await pool.query(`
      SELECT ${quoteIdentifier(employeeNumberColumn.name)} AS "employeeNumber"
      FROM ${tableIdentifier(TABLES.karyawan)}
      WHERE ${quoteIdentifier(employeeKey.name)} = $1
    `, [normalizeValue(employeeKey, req.params.id_karyawan)]);
    if (!employee.rows[0]) throw new ApiError(404, 'Karyawan tidak ditemukan.', 'RECORD_NOT_FOUND');
    filterColumn = viewNumberColumn;
    employeeValue = employee.rows[0].employeeNumber;
  }
  const result = await pool.query(
    `SELECT * FROM ${tableIdentifier(view)} WHERE ${quoteIdentifier(filterColumn.name)} = $1`,
    [employeeValue],
  );
  res.json({ data: result.rows });
}));

router.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  let status = error.status || 500;
  if (['23505', '23503', '40001', '40P01'].includes(error.code)) status = 409;
  else if (['23502', '22P02', '22007', '22008', '22003', '22001'].includes(error.code)) status = 400;

  const message = error.status
    ? error.message
    : status < 500 && error.message
      ? error.message
      : 'Terjadi kesalahan saat memproses permintaan.';
  if (status >= 500) {
    console.error(`[api] ${req.method} ${req.path} ${error.code || 'ERROR'}`);
  }
  res.status(status).json({
    error: message,
    code: error.code || 'REQUEST_FAILED',
  });
});

module.exports = router;
