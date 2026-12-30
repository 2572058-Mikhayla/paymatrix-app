const express = require('express');
const { sql, poolPromise } = require('../db');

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
  return `[${identifier.replace(/]/g, ']]')}]`;
}

function tableIdentifier(table) {
  if (!Object.values(TABLES).includes(table)) {
    throw new ApiError(400, 'Objek database tidak diizinkan.', 'INVALID_OBJECT');
  }
  return `[dbo].${quoteIdentifier(table)}`;
}

async function getColumns(table) {
  const pool = await poolPromise;
  const result = await pool
    .request()
    .input('objectName', sql.NVarChar(128), table)
    .query(`
      SELECT
        c.name AS name,
        t.name AS typeName,
        c.max_length AS maxLength,
        c.precision AS precision,
        c.scale AS scale,
        c.is_nullable AS isNullable,
        c.is_identity AS isIdentity,
        c.is_computed AS isComputed,
        CONVERT(bit, CASE WHEN c.default_object_id = 0 THEN 0 ELSE 1 END) AS hasDefault,
        CONVERT(bit, CASE WHEN pk.column_id IS NULL THEN 0 ELSE 1 END) AS isPrimaryKey
      FROM sys.objects AS o
      INNER JOIN sys.schemas AS s ON s.schema_id = o.schema_id
      INNER JOIN sys.columns AS c ON c.object_id = o.object_id
      INNER JOIN sys.types AS t ON t.user_type_id = c.user_type_id
      LEFT JOIN (
        SELECT ic.object_id, ic.column_id
        FROM sys.indexes AS i
        INNER JOIN sys.index_columns AS ic
          ON ic.object_id = i.object_id AND ic.index_id = i.index_id
        WHERE i.is_primary_key = 1
      ) AS pk ON pk.object_id = c.object_id AND pk.column_id = c.column_id
      WHERE s.name = N'dbo' AND o.name = @objectName
        AND o.type IN (N'U', N'V')
      ORDER BY c.column_id;
    `);

  if (result.recordset.length === 0) {
    throw new ApiError(404, `Tabel atau view dbo.${table} tidak ditemukan.`, 'OBJECT_NOT_FOUND');
  }
  return result.recordset;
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

function sqlType(column) {
  const name = column.typeName.toLowerCase();
  const length = column.maxLength === -1
    ? sql.MAX
    : name.startsWith('n')
      ? Math.max(1, Math.floor(column.maxLength / 2))
      : Math.max(1, column.maxLength);

  switch (name) {
    case 'bigint': return sql.BigInt;
    case 'int': return sql.Int;
    case 'smallint': return sql.SmallInt;
    case 'tinyint': return sql.TinyInt;
    case 'bit': return sql.Bit;
    case 'decimal':
    case 'numeric': return sql.Decimal(column.precision, column.scale);
    case 'money': return sql.Money;
    case 'smallmoney': return sql.SmallMoney;
    case 'float': return sql.Float;
    case 'real': return sql.Real;
    case 'date': return sql.Date;
    case 'datetime': return sql.DateTime;
    case 'datetime2': return sql.DateTime2(column.scale);
    case 'smalldatetime': return sql.SmallDateTime;
    case 'time': return sql.Time(column.scale);
    case 'uniqueidentifier': return sql.UniqueIdentifier;
    case 'char': return sql.Char(length);
    case 'nchar': return sql.NChar(length);
    case 'varchar': return sql.VarChar(length);
    case 'nvarchar': return sql.NVarChar(length);
    case 'text': return sql.Text;
    case 'ntext': return sql.NText;
    case 'binary': return sql.Binary(length);
    case 'varbinary': return sql.VarBinary(length);
    case 'image': return sql.Image;
    default: return sql.NVarChar(sql.MAX);
  }
}

function sqlTypeDeclaration(column) {
  const name = column.typeName.toLowerCase();
  const length = column.maxLength === -1
    ? 'MAX'
    : name.startsWith('n')
      ? Math.max(1, Math.floor(column.maxLength / 2))
      : Math.max(1, column.maxLength);
  if (['bigint', 'int', 'smallint', 'tinyint', 'bit', 'money', 'smallmoney', 'float', 'real', 'date', 'datetime', 'smalldatetime', 'uniqueidentifier'].includes(name)) {
    return name;
  }
  if (name === 'decimal' || name === 'numeric') return `${name}(${column.precision}, ${column.scale})`;
  if (name === 'datetime2' || name === 'time') return `${name}(${column.scale})`;
  if (['char', 'nchar', 'varchar', 'nvarchar', 'binary', 'varbinary'].includes(name)) {
    return `${name}(${length})`;
  }
  throw new ApiError(500, 'Tipe primary key tidak didukung untuk operasi database ini.', 'UNSUPPORTED_KEY_TYPE');
}

function normalizeValue(column, value) {
  if (value === null || value === undefined) return null;
  const typeName = column.typeName.toLowerCase();
  if (typeName === 'bit') {
    if (value === true || value === 1 || (typeof value === 'string' && ['1', 'true'].includes(value.trim().toLowerCase()))) return true;
    if (value === false || value === 0 || (typeof value === 'string' && ['0', 'false'].includes(value.trim().toLowerCase()))) return false;
    throw new ApiError(400, `Nilai ${column.name} harus berupa boolean.`, 'INVALID_VALUE');
  }
  if (['date', 'datetime', 'datetime2', 'smalldatetime'].includes(typeName) && typeof value === 'string') {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new ApiError(400, `Format tanggal ${column.name} tidak valid.`, 'INVALID_VALUE');
    }
    return date;
  }
  return value;
}

function bindColumn(request, parameter, column, value) {
  request.input(parameter, sqlType(column), normalizeValue(column, value));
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

  const pool = await poolPromise;
  const request = pool.request();
  if (table === TABLES.karyawan && !primaryKey.isIdentity) {
    throw new ApiError(500, 'Kolom id_karyawan harus berupa identity untuk membuat karyawan.', 'SCHEMA_MISMATCH');
  }
  const insertedKey = table === TABLES.karyawan
    ? ''
    : `OUTPUT INSERTED.${quoteIdentifier(primaryKey.name)} INTO @inserted ([recordId])`;
  const selectInserted = `
    SELECT target.*
    FROM ${tableIdentifier(table)} AS target
    INNER JOIN @inserted AS inserted
      ON target.${quoteIdentifier(primaryKey.name)} = inserted.[recordId];
  `;
  const names = entries.map(([name]) => quoteIdentifier(name));
  const parameters = entries.map(([name], index) => {
    const column = columns.find((item) => item.name === name);
    bindColumn(request, `value${index}`, column, values[name]);
    return `@value${index}`;
  });
  const insertStatement = entries.length === 0
    ? `INSERT INTO ${tableIdentifier(table)} ${insertedKey} DEFAULT VALUES;`
    : `INSERT INTO ${tableIdentifier(table)} (${names.join(', ')}) ${insertedKey} VALUES (${parameters.join(', ')});`;
  let query;
  if (table === TABLES.karyawan) {
    const identityType = sqlTypeDeclaration(primaryKey);
    query = `
      DECLARE @insertedId ${identityType};
      ${insertStatement}
      SELECT @insertedId = CONVERT(${identityType}, SCOPE_IDENTITY());
      SELECT *
      FROM ${tableIdentifier(table)}
      WHERE ${quoteIdentifier(primaryKey.name)} = @insertedId;
    `;
  } else {
    query = `
      DECLARE @inserted TABLE ([recordId] ${sqlTypeDeclaration(primaryKey)});
      ${insertStatement}
      ${selectInserted}
    `;
  }
  const result = await request.query(query);
  return result.recordset[0];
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
    const request = (await poolPromise).request();
    let activeFilter = '';
    if (resource === 'karyawan') {
      const statusColumn = findColumn(columns, ['status_karyawan']);
      const activeColumn = findColumn(columns, ['status_aktif', 'is_active', 'is_aktif', 'aktif']);
      if (statusColumn) {
        bindColumn(request, 'inactiveStatus', statusColumn, 'NONAKTIF');
        activeFilter = `WHERE (${quoteIdentifier(statusColumn.name)} IS NULL OR UPPER(${quoteIdentifier(statusColumn.name)}) <> UPPER(@inactiveStatus))`;
      } else if (activeColumn) {
        request.input('active', sql.Bit, true);
        activeFilter = `WHERE ${quoteIdentifier(activeColumn.name)} = @active`;
      } else {
        throw new ApiError(500, 'Kolom status karyawan tidak ditemukan untuk memfilter data nonaktif.', 'SCHEMA_MISMATCH');
      }
    }
    const result = await request.query(
      `SELECT TOP (500) * FROM ${tableIdentifier(table)} ${activeFilter} ORDER BY ${quoteIdentifier(primaryKey.name)} DESC;`,
    );
    res.json({ data: result.recordset });
  }));

  router.get(`/${resource}/:id`, asyncRoute(async (req, res) => {
    const columns = await getColumns(table);
    const primaryKey = getPrimaryKey(columns, getIdCandidates(table));
    const request = (await poolPromise).request();
    bindColumn(request, 'id', primaryKey, req.params.id);
    const result = await request.query(
      `SELECT * FROM ${tableIdentifier(table)} WHERE ${quoteIdentifier(primaryKey.name)} = @id;`,
    );
    if (!result.recordset[0]) throw new ApiError(404, 'Data tidak ditemukan.', 'RECORD_NOT_FOUND');
    res.json({ data: result.recordset[0] });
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

    const request = (await poolPromise).request();
    const assignments = entries.map(([name, value], index) => {
      const column = columns.find((item) => item.name === name);
      bindColumn(request, `value${index}`, column, value);
      return `${quoteIdentifier(name)} = @value${index}`;
    });
    bindColumn(request, 'id', primaryKey, req.params.id);
    const updateStatement = `UPDATE ${tableIdentifier(table)} SET ${assignments.join(', ')} WHERE ${quoteIdentifier(primaryKey.name)} = @id;`;
    const result = await request.query(
      table === TABLES.karyawan
        ? `${updateStatement} SELECT * FROM ${tableIdentifier(table)} WHERE ${quoteIdentifier(primaryKey.name)} = @id;`
        : `
          DECLARE @updated TABLE ([recordId] ${sqlTypeDeclaration(primaryKey)});
          UPDATE ${tableIdentifier(table)}
          SET ${assignments.join(', ')}
          OUTPUT INSERTED.${quoteIdentifier(primaryKey.name)} INTO @updated ([recordId])
          WHERE ${quoteIdentifier(primaryKey.name)} = @id;
          SELECT target.*
          FROM ${tableIdentifier(table)} AS target
          INNER JOIN @updated AS updated
            ON target.${quoteIdentifier(primaryKey.name)} = updated.[recordId];
        `,
    );
    if (!result.recordset[0]) throw new ApiError(404, 'Data tidak ditemukan.', 'RECORD_NOT_FOUND');
    res.json({ data: result.recordset[0], message: 'Data berhasil diperbarui.' });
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
      const request = (await poolPromise).request();
      bindColumn(request, 'id', primaryKey, req.params.id);
      bindColumn(request, 'inactiveStatus', statusColumn, 'NONAKTIF');
      bindColumn(request, 'inactiveFlag', activeColumn, 0);
      const result = await request.query(`
        UPDATE ${tableIdentifier(table)}
        SET ${quoteIdentifier(statusColumn.name)} = @inactiveStatus,
            ${quoteIdentifier(activeColumn.name)} = @inactiveFlag
        WHERE ${quoteIdentifier(primaryKey.name)} = @id;
        SELECT *
        FROM ${tableIdentifier(table)}
        WHERE ${quoteIdentifier(primaryKey.name)} = @id;
      `);
      if (!result.recordset[0]) throw new ApiError(404, 'Data tidak ditemukan.', 'RECORD_NOT_FOUND');
      return res.json({
        data: result.recordset[0],
        message: 'Data karyawan berhasil dihapus (dinonaktifkan).',
      });
    }
    const activeColumn = findColumn(columns, ['is_active', 'is_aktif', 'status_aktif', 'aktif']);
    const canSoftDelete = activeColumn && activeColumn.typeName.toLowerCase() === 'bit';
    const request = (await poolPromise).request();
    bindColumn(request, 'id', primaryKey, req.params.id);
    let query;
    if (canSoftDelete) {
      request.input('active', sql.Bit, false);
      query = `
        DECLARE @updated TABLE ([recordId] ${sqlTypeDeclaration(primaryKey)});
        UPDATE ${tableIdentifier(table)}
        SET ${quoteIdentifier(activeColumn.name)} = @active
        OUTPUT INSERTED.${quoteIdentifier(primaryKey.name)} INTO @updated ([recordId])
        WHERE ${quoteIdentifier(primaryKey.name)} = @id;
        SELECT target.*
        FROM ${tableIdentifier(table)} AS target
        INNER JOIN @updated AS updated
          ON target.${quoteIdentifier(primaryKey.name)} = updated.[recordId];
      `;
    } else {
      query = `
        IF OBJECT_ID('tempdb..#deletedRecord') IS NOT NULL DROP TABLE #deletedRecord;
        SET XACT_ABORT ON;
        BEGIN TRY
          BEGIN TRANSACTION;
          SELECT * INTO #deletedRecord
          FROM ${tableIdentifier(table)} WITH (UPDLOCK, HOLDLOCK)
          WHERE ${quoteIdentifier(primaryKey.name)} = @id;
          DELETE FROM ${tableIdentifier(table)}
          WHERE ${quoteIdentifier(primaryKey.name)} = @id;
          COMMIT TRANSACTION;
          SELECT * FROM #deletedRecord;
          DROP TABLE #deletedRecord;
          SET XACT_ABORT OFF;
        END TRY
        BEGIN CATCH
          IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
          IF OBJECT_ID('tempdb..#deletedRecord') IS NOT NULL DROP TABLE #deletedRecord;
          SET XACT_ABORT OFF;
          THROW;
        END CATCH;
      `;
    }
    const result = await request.query(query);
    if (!result.recordset[0]) throw new ApiError(404, 'Data tidak ditemukan.', 'RECORD_NOT_FOUND');
    res.json({
      data: result.recordset[0],
      message: canSoftDelete ? 'Data berhasil dinonaktifkan.' : 'Data berhasil dihapus.',
    });
  }));
}

router.get('/struktur-gaji/schema', asyncRoute(async (req, res) => {
  res.json({ data: exposeSchema(await getColumns(TABLES.struktur_gaji_karyawan)) });
}));

router.post('/struktur-gaji/assign-all', asyncRoute(async (req, res) => {
  const result = await (await poolPromise).request().query(`
    SET NOCOUNT ON;
    DECLARE @employeeId INT;
    DECLARE @fetchStatus INT;
    DECLARE @processedCount INT = 0;
    DECLARE active_employees CURSOR LOCAL FAST_FORWARD FOR
      SELECT id_karyawan
      FROM dbo.karyawan
      WHERE status_karyawan = 'AKTIF';

    BEGIN TRY
      OPEN active_employees;
      FETCH NEXT FROM active_employees INTO @employeeId;
      SET @fetchStatus = @@FETCH_STATUS;

      WHILE @fetchStatus = 0
      BEGIN
        EXEC dbo.sp_assign_struktur_gaji @p_id_karyawan = @employeeId;
        SET @processedCount = @processedCount + 1;
        FETCH NEXT FROM active_employees INTO @employeeId;
        SET @fetchStatus = @@FETCH_STATUS;
      END;

      CLOSE active_employees;
      DEALLOCATE active_employees;
    END TRY
    BEGIN CATCH
      IF CURSOR_STATUS('local', 'active_employees') >= 0 CLOSE active_employees;
      IF CURSOR_STATUS('local', 'active_employees') > -3 DEALLOCATE active_employees;
      THROW;
    END CATCH;

    SELECT @processedCount AS [karyawan_diproses];
  `);
  res.json({
    data: result.recordset || [],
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
  const request = (await poolPromise).request();
  bindColumn(request, 'employeeId', employeeColumn, req.params.id_karyawan);
  const result = await request.query(
    `SELECT * FROM ${tableIdentifier(view)} WHERE ${quoteIdentifier(employeeColumn.name)} = @employeeId;`,
  );
  res.json({ data: result.recordset });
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
  const request = (await poolPromise).request();
  bindColumn(request, 'employeeId', employeeKey, req.params.id_karyawan);
  const result = await request.query(
    'EXEC dbo.sp_assign_struktur_gaji @p_id_karyawan = @employeeId;',
  );
  res.json({ data: result.recordset || [], message: 'Struktur gaji berhasil dibuat dari matriks tarif.' });
}));

router.get('/periode/schema', asyncRoute(async (req, res) => {
  res.json({ data: exposeSchema(await getColumns(TABLES.periode_payroll)) });
}));

router.get('/periode', asyncRoute(async (req, res) => {
  const columns = await getColumns(TABLES.periode_payroll);
  const primaryKey = getPrimaryKey(columns, getIdCandidates(TABLES.periode_payroll));
  const result = await (await poolPromise)
    .request()
    .query(`SELECT TOP (500) * FROM ${tableIdentifier(TABLES.periode_payroll)} ORDER BY ${quoteIdentifier(primaryKey.name)} DESC;`);
  res.json({ data: result.recordset });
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
  const componentKey = requireColumn(componentColumns, ['id_komponen', 'id_komponen_gaji', 'id'], 'id komponen gaji');
  const componentCode = requireColumn(componentColumns, ['kode_komponen', 'code'], 'kode komponen gaji');
  const componentType = requireColumn(componentColumns, ['jenis_komponen', 'direction'], 'jenis komponen gaji');
  const componentNature = requireColumn(componentColumns, ['sifat_komponen', 'nature'], 'sifat komponen gaji');
  const componentTax = requireColumn(componentColumns, ['perlakuan_pajak', 'tax_treatment'], 'perlakuan pajak komponen');
  const componentBpjs = requireColumn(componentColumns, ['perlakuan_bpjs', 'bpjs_treatment'], 'perlakuan BPJS komponen');
  const structureTariff = findColumn(structureColumns, ['id_tarif', 'id_tarif_gaji_jabatan', 'tariff_id']);

  const code = thrType === 'MUSLIM' ? 'THR_MUSLIM' : 'THR_NON_MUSLIM';
  const pool = await poolPromise;
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  let payrollStatus;
  let transactionCompleted = false;
  try {
    const periodRequest = new sql.Request(transaction);
    bindColumn(periodRequest, 'periodId', periodKey, periodId);
    const periodResult = await periodRequest.query(`
      SELECT
        ${quoteIdentifier(periodMonth.name)} AS [bulan],
        ${quoteIdentifier(periodYear.name)} AS [tahun],
        ${quoteIdentifier(periodStatus.name)} AS [status_payroll]
      FROM ${tableIdentifier(TABLES.periode_payroll)} WITH (UPDLOCK, HOLDLOCK)
      WHERE ${quoteIdentifier(periodKey.name)} = @periodId;
    `);
    const period = periodResult.recordset[0];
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
    const periodEnd = new Date(Date.UTC(year, month, 0));
    const componentRequest = new sql.Request(transaction);
    bindColumn(componentRequest, 'componentCode', componentCode, code);
    const componentResult = await componentRequest.query(`
      SELECT *
      FROM ${tableIdentifier(TABLES.komponen_gaji)} WITH (UPDLOCK, HOLDLOCK)
      WHERE ${quoteIdentifier(componentCode.name)} = @componentCode;
    `);
    if (componentResult.recordset.length !== 1) {
      throw new ApiError(409, `Komponen ${code} harus tersedia tepat satu kali pada master komponen gaji.`, 'THR_COMPONENT_NOT_CONFIGURED');
    }
    const component = componentResult.recordset[0];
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

    const request = new sql.Request(transaction);
    bindColumn(request, 'periodId', periodKey, periodId);
    request.input('periodEnd', sql.Date, periodEnd);
    request.input('effectiveDate', sql.Date, new Date(`${effectiveDate}T00:00:00.000Z`));
    bindColumn(request, 'thrComponentId', componentKey, component[componentKey.name]);
    const statusFilter = `AND UPPER(LTRIM(RTRIM(employee.${quoteIdentifier(employeeStatus.name)}))) = 'AKTIF'`;
    const activeFilter = employeeActive
      ? `AND employee.${quoteIdentifier(employeeActive.name)} = 1`
      : '';
    const religionFilter = thrType === 'MUSLIM'
      ? `UPPER(LTRIM(RTRIM(employee.${quoteIdentifier(employeeReligion.name)}))) = 'ISLAM'`
      : `employee.${quoteIdentifier(employeeReligion.name)} IS NOT NULL AND UPPER(LTRIM(RTRIM(employee.${quoteIdentifier(employeeReligion.name)}))) <> 'ISLAM'`;
    const monthlyWageExpression = `
      CONVERT(DECIMAL(19, 4), ISNULL(SUM(CASE
        WHEN UPPER(LTRIM(RTRIM(salary_component.${quoteIdentifier(componentType.name)}))) = 'PENGHASILAN'
          AND (
            UPPER(LTRIM(RTRIM(salary_component.${quoteIdentifier(componentCode.name)}))) = 'GAPOK'
            OR UPPER(LTRIM(RTRIM(salary_component.${quoteIdentifier(componentNature.name)}))) = 'TETAP'
          )
        THEN structure.${quoteIdentifier(structureAmount.name)}
        ELSE CONVERT(DECIMAL(19, 4), 0)
      END), 0))`;
    const employeeActiveJoin = activeFilter;
    const tariffColumnList = structureTariff ? `, ${quoteIdentifier(structureTariff.name)}` : '';
    const tariffValueList = structureTariff ? ', NULL' : '';
    const tariffUpdate = structureTariff ? `, ${quoteIdentifier(structureTariff.name)} = NULL` : '';
    const processingResult = await request.query(`
      SET NOCOUNT ON;

      DECLARE @currentStatus VARCHAR(20);
      SELECT @currentStatus = ${quoteIdentifier(periodStatus.name)}
      FROM ${tableIdentifier(TABLES.periode_payroll)} WITH (UPDLOCK, HOLDLOCK)
      WHERE ${quoteIdentifier(periodKey.name)} = @periodId;
      IF @currentStatus IS NULL
        THROW 51000, 'Periode payroll tidak ditemukan.', 1;
      IF UPPER(LTRIM(RTRIM(@currentStatus))) NOT IN ('DRAFT', 'CALCULATED')
        THROW 51001, 'Periode payroll tidak lagi dapat menerima THR.', 1;

      DECLARE @thr_values TABLE (
        [id_karyawan] INT NOT NULL PRIMARY KEY,
        [upah_bulanan] DECIMAL(19, 4) NOT NULL,
        [masa_kerja_bulan] INT NOT NULL,
        [nominal_thr] DECIMAL(19, 2) NOT NULL
      );

      ;WITH eligible AS (
        SELECT
          employee.${quoteIdentifier(employeeKey.name)} AS [id_karyawan],
          employee.${quoteIdentifier(employeeStartDate.name)} AS [tanggal_masuk],
          ${monthlyWageExpression} AS [upah_bulanan]
        FROM ${tableIdentifier(TABLES.karyawan)} AS employee
        LEFT JOIN ${tableIdentifier(TABLES.struktur_gaji_karyawan)} AS structure
          ON structure.${quoteIdentifier(structureEmployee.name)} = employee.${quoteIdentifier(employeeKey.name)}
          AND structure.${quoteIdentifier(structureActive.name)} = 1
          AND structure.${quoteIdentifier(structureEffectiveDate.name)} <= @periodEnd
        LEFT JOIN ${tableIdentifier(TABLES.komponen_gaji)} AS salary_component
          ON salary_component.${quoteIdentifier(componentKey.name)} = structure.${quoteIdentifier(structureComponent.name)}
        WHERE ${religionFilter}
          ${statusFilter}
          ${employeeActiveJoin}
        GROUP BY employee.${quoteIdentifier(employeeKey.name)}, employee.${quoteIdentifier(employeeStartDate.name)}
      ),
      tenure AS (
        SELECT
          [id_karyawan],
          [upah_bulanan],
          DATEDIFF(MONTH, [tanggal_masuk], @periodEnd)
            - CASE
                WHEN DATEADD(MONTH, DATEDIFF(MONTH, [tanggal_masuk], @periodEnd), [tanggal_masuk]) > @periodEnd
                THEN 1 ELSE 0
              END AS [masa_kerja_bulan]
        FROM eligible
      )
      INSERT INTO @thr_values (
        [id_karyawan],
        [upah_bulanan],
        [masa_kerja_bulan],
        [nominal_thr]
      )
      SELECT
        [id_karyawan],
        [upah_bulanan],
        [masa_kerja_bulan],
        CONVERT(DECIMAL(19, 2), ROUND(
          [upah_bulanan] * CASE WHEN [masa_kerja_bulan] >= 12 THEN 1.0 ELSE [masa_kerja_bulan] / 12.0 END,
          2
        )) AS [nominal_thr]
      FROM tenure;

      IF EXISTS (
        SELECT 1 FROM @thr_values
        WHERE [masa_kerja_bulan] >= 1 AND [upah_bulanan] <= 0
      )
        THROW 51002, 'Ada karyawan aktif tanpa gaji pokok atau tunjangan tetap yang dapat dijadikan dasar THR.', 1;

      DELETE FROM @thr_values WHERE [masa_kerja_bulan] < 1;

      IF EXISTS (
        SELECT structure.${quoteIdentifier(structureEmployee.name)}
        FROM ${tableIdentifier(TABLES.struktur_gaji_karyawan)} AS structure WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN @thr_values AS thr
          ON thr.[id_karyawan] = structure.${quoteIdentifier(structureEmployee.name)}
        WHERE structure.${quoteIdentifier(structureComponent.name)} = @thrComponentId
          AND structure.${quoteIdentifier(structureEffectiveDate.name)} >= @effectiveDate
          AND structure.${quoteIdentifier(structureEffectiveDate.name)} < DATEADD(MONTH, 1, @effectiveDate)
        GROUP BY structure.${quoteIdentifier(structureEmployee.name)}
        HAVING COUNT(*) > 1
      )
        THROW 51003, 'Ditemukan baris THR ganda yang sudah ada. Periksa struktur gaji sebelum mencoba lagi.', 1;

      UPDATE structure WITH (UPDLOCK, HOLDLOCK)
      SET ${quoteIdentifier(structureAmount.name)} = thr.[nominal_thr],
          ${quoteIdentifier(structureActive.name)} = 1,
          ${quoteIdentifier(structureEffectiveDate.name)} = @effectiveDate${tariffUpdate}
      FROM ${tableIdentifier(TABLES.struktur_gaji_karyawan)} AS structure
      INNER JOIN @thr_values AS thr
        ON thr.[id_karyawan] = structure.${quoteIdentifier(structureEmployee.name)}
      WHERE structure.${quoteIdentifier(structureComponent.name)} = @thrComponentId
        AND structure.${quoteIdentifier(structureEffectiveDate.name)} >= @effectiveDate
        AND structure.${quoteIdentifier(structureEffectiveDate.name)} < DATEADD(MONTH, 1, @effectiveDate);
      DECLARE @updatedCount INT = @@ROWCOUNT;

      INSERT INTO ${tableIdentifier(TABLES.struktur_gaji_karyawan)} (
        ${quoteIdentifier(structureEmployee.name)},
        ${quoteIdentifier(structureComponent.name)},
        ${quoteIdentifier(structureAmount.name)},
        ${quoteIdentifier(structureEffectiveDate.name)},
        ${quoteIdentifier(structureActive.name)}${tariffColumnList}
      )
      SELECT
        thr.[id_karyawan],
        @thrComponentId,
        thr.[nominal_thr],
        @effectiveDate,
        1${tariffValueList}
      FROM @thr_values AS thr
      WHERE NOT EXISTS (
        SELECT 1
        FROM ${tableIdentifier(TABLES.struktur_gaji_karyawan)} AS existing WITH (UPDLOCK, HOLDLOCK)
        WHERE existing.${quoteIdentifier(structureEmployee.name)} = thr.[id_karyawan]
          AND existing.${quoteIdentifier(structureComponent.name)} = @thrComponentId
          AND existing.${quoteIdentifier(structureEffectiveDate.name)} >= @effectiveDate
          AND existing.${quoteIdentifier(structureEffectiveDate.name)} < DATEADD(MONTH, 1, @effectiveDate)
      );
      DECLARE @insertedCount INT = @@ROWCOUNT;
      DECLARE @eligibleCount INT;
      SELECT @eligibleCount = COUNT(*) FROM @thr_values;

      IF UPPER(LTRIM(RTRIM(@currentStatus))) = 'CALCULATED'
        EXEC dbo.sp_hitung_payroll_bulanan @p_id_periode = @periodId;

      SELECT @eligibleCount AS [karyawan_diproses],
        @insertedCount AS [baris_ditambahkan],
        @updatedCount AS [baris_diperbarui],
        CONVERT(BIT, CASE WHEN @currentStatus = 'CALCULATED' THEN 1 ELSE 0 END) AS [payroll_dihitung_ulang];
    `);
    await transaction.commit();
    transactionCompleted = true;

    const counts = processingResult.recordset[0] || {};
    const message = payrollStatus === 'CALCULATED'
      ? `THR ${thrType === 'MUSLIM' ? 'Muslim' : 'Non-Muslim'} diterapkan ke ${counts.karyawan_diproses || 0} karyawan. Payroll dihitung ulang.`
      : `THR ${thrType === 'MUSLIM' ? 'Muslim' : 'Non-Muslim'} diterapkan ke ${counts.karyawan_diproses || 0} karyawan. Jalankan kalkulasi payroll untuk memperbarui hasil periode DRAFT.`;
    res.json({ data: counts, message });
  } catch (error) {
    if (!transactionCompleted) await transaction.rollback();
    throw error;
  }
}));

router.post('/payroll/hitung/:id_periode', asyncRoute(async (req, res) => {
  const columns = await getColumns(TABLES.periode_payroll);
  const periodKey = getPrimaryKey(columns, getIdCandidates(TABLES.periode_payroll));
  const request = (await poolPromise).request();
  bindColumn(request, 'periodId', periodKey, req.params.id_periode);
  const result = await request.query(
    'EXEC dbo.sp_hitung_payroll_bulanan @p_id_periode = @periodId;',
  );
  res.json({ data: result.recordset || [], message: 'Proses kalkulasi payroll selesai.' });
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
  if (employeeName) select.push(`employee.${quoteIdentifier(employeeName.name)} AS [nama_karyawan]`);
  if (employeeNumber) select.push(`employee.${quoteIdentifier(employeeNumber.name)} AS [nomor_karyawan]`);
  if (departmentName) select.push(`department.${quoteIdentifier(departmentName.name)} AS [nama_departemen]`);
  if (positionName) select.push(`position.${quoteIdentifier(positionName.name)} AS [nama_jabatan]`);

  const periodKey = getPrimaryKey(await getColumns(TABLES.periode_payroll), getIdCandidates(TABLES.periode_payroll));
  const request = (await poolPromise).request();
  bindColumn(request, 'periodId', periodKey, req.params.id_periode);
  const query = `
    SELECT ${select.join(', ')}
    FROM ${tableIdentifier(TABLES.detail_payroll)} AS payroll
    INNER JOIN ${tableIdentifier(TABLES.karyawan)} AS employee
      ON employee.${quoteIdentifier(employeeKey.name)} = payroll.${quoteIdentifier(detailEmployeeColumn.name)}
    LEFT JOIN ${tableIdentifier(TABLES.departemen)} AS department
      ON department.${quoteIdentifier(departmentKey.name)} = employee.${quoteIdentifier(employeeDepartmentColumn.name)}
    LEFT JOIN ${tableIdentifier(TABLES.jabatan)} AS position
      ON position.${quoteIdentifier(positionKey.name)} = employee.${quoteIdentifier(employeePositionColumn.name)}
    WHERE payroll.${quoteIdentifier(periodColumn.name)} = @periodId;
  `;
  const result = await request.query(query);
  res.json({ data: result.recordset });
}));

router.post('/payroll/approve/:id_periode', asyncRoute(async (req, res) => {
  const columns = await getColumns(TABLES.periode_payroll);
  const periodKey = getPrimaryKey(columns, getIdCandidates(TABLES.periode_payroll));
  const statusColumn = findColumn(columns, ['status_payroll', 'status']);
  if (!statusColumn) {
    throw new ApiError(500, 'Kolom status payroll tidak ditemukan pada periode_payroll.', 'SCHEMA_MISMATCH');
  }

  const pool = await poolPromise;
  const checkRequest = pool.request();
  bindColumn(checkRequest, 'periodId', periodKey, req.params.id_periode);
  const current = await checkRequest.query(
    `SELECT ${quoteIdentifier(statusColumn.name)} AS [status] FROM ${tableIdentifier(TABLES.periode_payroll)} WHERE ${quoteIdentifier(periodKey.name)} = @periodId;`,
  );
  if (!current.recordset[0]) throw new ApiError(404, 'Periode payroll tidak ditemukan.', 'RECORD_NOT_FOUND');
  const status = String(current.recordset[0].status).toUpperCase();
  if (!['CALCULATED', 'REVIEWED'].includes(status)) {
    throw new ApiError(409, `Periode berstatus ${status} tidak dapat disetujui. Hitung dan review payroll terlebih dahulu.`, 'INVALID_TRANSITION');
  }

  const request = pool.request();
  bindColumn(request, 'periodId', periodKey, req.params.id_periode);
  const result = await request.query(`
    DECLARE @approved TABLE ([periodId] ${sqlTypeDeclaration(periodKey)});
    UPDATE ${tableIdentifier(TABLES.periode_payroll)}
    SET ${quoteIdentifier(statusColumn.name)} = 'APPROVED'
    OUTPUT INSERTED.${quoteIdentifier(periodKey.name)} INTO @approved ([periodId])
    WHERE ${quoteIdentifier(periodKey.name)} = @periodId
      AND ${quoteIdentifier(statusColumn.name)} IN ('CALCULATED', 'REVIEWED');
    SELECT period.*
    FROM ${tableIdentifier(TABLES.periode_payroll)} AS period
    INNER JOIN @approved AS approved ON approved.[periodId] = period.${quoteIdentifier(periodKey.name)};
  `);
  if (!result.recordset[0]) {
    throw new ApiError(409, 'Status periode berubah sebelum persetujuan. Muat ulang data lalu coba kembali.', 'CONCURRENT_UPDATE');
  }
  res.json({
    data: result.recordset[0],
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
    const employeeRequest = (await poolPromise).request();
    bindColumn(employeeRequest, 'employeeId', employeeKey, req.params.id_karyawan);
    const employee = await employeeRequest.query(`
      SELECT ${quoteIdentifier(employeeNumberColumn.name)} AS [employeeNumber]
      FROM ${tableIdentifier(TABLES.karyawan)}
      WHERE ${quoteIdentifier(employeeKey.name)} = @employeeId;
    `);
    if (!employee.recordset[0]) throw new ApiError(404, 'Karyawan tidak ditemukan.', 'RECORD_NOT_FOUND');
    filterColumn = viewNumberColumn;
    employeeValue = employee.recordset[0].employeeNumber;
  }
  const request = (await poolPromise).request();
  bindColumn(request, 'employeeId', filterColumn, employeeValue);
  const result = await request.query(
    `SELECT * FROM ${tableIdentifier(view)} WHERE ${quoteIdentifier(filterColumn.name)} = @employeeId;`,
  );
  res.json({ data: result.recordset });
}));

router.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const number = Number(error.number);
  let status = error.status || 500;
  if ([2601, 2627, 547].includes(number)) status = 409;
  else if (number === 515 || number === 245 || number === 241) status = 400;

  const message = error.status
    ? error.message
    : error.code === 'EREQUEST' && error.message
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
