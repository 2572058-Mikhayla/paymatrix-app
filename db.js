require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const sql = require('mssql/msnodesqlv8');

const config = {
  server: process.env.DB_SERVER || '(local)\\SQLEXPRESS',
  database: process.env.DB_DATABASE || 'db_paymatrix',
  driver: process.env.DB_DRIVER || 'ODBC Driver 18 for SQL Server',
  options: {
    trustedConnection: true,
    trustServerCertificate: true,
  },
};

const poolPromise = new sql.ConnectionPool(config).connect();

module.exports = { sql, poolPromise };
