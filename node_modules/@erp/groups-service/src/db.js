const { Pool } = require('pg');

const databaseUrl = process.env.DATABASE_URL || '';

if (!databaseUrl) {
  throw new Error('DATABASE_URL es requerido para groups service');
}

const requiresSsl = /[?&]sslmode=require/i.test(databaseUrl) || /neon\.tech/i.test(databaseUrl);

const pool = new Pool({
  connectionString: databaseUrl,
  max: Number(process.env.DATABASE_POOL_MAX || 10),
  ssl: requiresSsl ? { rejectUnauthorized: false } : false
});

async function ensureSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS grupos (
      id BIGSERIAL PRIMARY KEY,
      nombre VARCHAR(120) NOT NULL,
      categoria VARCHAR(80) NOT NULL,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS usuarios_grupos (
      usuario_id BIGINT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      grupo_id BIGINT NOT NULL REFERENCES grupos(id) ON DELETE CASCADE,
      agregado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (usuario_id, grupo_id)
    );
  `);
}

function mapGroupRow(row) {
  return {
    id: Number(row.id),
    nombre: row.nombre,
    categoria: row.categoria,
    tickets: Number(row.tickets || 0)
  };
}

async function listGroups() {
  const result = await pool.query(`
    SELECT g.id, g.nombre, g.categoria, COUNT(t.id)::INT AS tickets
    FROM grupos g
    LEFT JOIN tickets t ON t.group_id = g.id
    GROUP BY g.id
    ORDER BY g.id ASC;
  `);

  return result.rows.map(mapGroupRow);
}

async function listGroupsByUser(userId) {
  const result = await pool.query(
    `
      SELECT g.id, g.nombre, g.categoria, COUNT(t.id)::INT AS tickets
      FROM grupos g
      INNER JOIN usuarios_grupos ug ON ug.grupo_id = g.id
      LEFT JOIN tickets t ON t.group_id = g.id
      WHERE ug.usuario_id = $1
      GROUP BY g.id
      ORDER BY g.id ASC;
    `,
    [userId]
  );

  return result.rows.map(mapGroupRow);
}

async function createGroup(payload) {
  const result = await pool.query(
    `
      INSERT INTO grupos (nombre, categoria)
      VALUES ($1, $2)
      RETURNING id, nombre, categoria;
    `,
    [payload.nombre, payload.categoria]
  );

  return mapGroupRow({ ...result.rows[0], tickets: 0 });
}

async function assignUserToGroup(userId, groupId) {
  await pool.query(
    `
      INSERT INTO usuarios_grupos (usuario_id, grupo_id)
      VALUES ($1, $2)
      ON CONFLICT (usuario_id, grupo_id) DO NOTHING;
    `,
    [userId, groupId]
  );
}

async function updateGroup(groupId, payload) {
  const result = await pool.query(
    `
      UPDATE grupos
      SET
        nombre = COALESCE($2, nombre),
        categoria = COALESCE($3, categoria),
        actualizado_en = NOW()
      WHERE id = $1
      RETURNING id, nombre, categoria;
    `,
    [groupId, payload.nombre || null, payload.categoria || null]
  );

  if (!result.rows[0]) return null;
  const ticketsCount = await pool.query('SELECT COUNT(*)::INT AS total FROM tickets WHERE group_id = $1;', [groupId]);
  return mapGroupRow({ ...result.rows[0], tickets: ticketsCount.rows[0].total });
}

async function listGroupUsers(groupId) {
  const result = await pool.query(
    `
      SELECT
        u.id,
        u.nombre_usuario AS username,
        u.correo AS email,
        u.es_superadmin AS "isSuperAdmin"
      FROM usuarios_grupos ug
      INNER JOIN usuarios u ON u.id = ug.usuario_id
      WHERE ug.grupo_id = $1
      ORDER BY u.id ASC;
    `,
    [groupId]
  );

  return result.rows.map((row) => ({
    id: Number(row.id),
    username: row.username,
    email: row.email,
    isSuperAdmin: Boolean(row.isSuperAdmin)
  }));
}

async function addUserToGroupByEmail(groupId, email) {
  const found = await pool.query(
    `
      SELECT id, nombre_usuario AS username, correo AS email, es_superadmin AS "isSuperAdmin"
      FROM usuarios
      WHERE correo = $1;
    `,
    [email]
  );

  const user = found.rows[0];
  if (!user) return null;

  await assignUserToGroup(Number(user.id), Number(groupId));

  return {
    id: Number(user.id),
    username: user.username,
    email: user.email,
    isSuperAdmin: Boolean(user.isSuperAdmin)
  };
}

async function listAvailableUsersForGroup(groupId) {
  const result = await pool.query(
    `
      SELECT u.id, u.nombre_usuario AS username, u.correo AS email, u.es_superadmin AS "isSuperAdmin"
      FROM usuarios u
      WHERE NOT EXISTS (
        SELECT 1
        FROM usuarios_grupos ug
        WHERE ug.usuario_id = u.id
          AND ug.grupo_id = $1
      )
      ORDER BY u.nombre_usuario ASC;
    `,
    [groupId]
  );

  return result.rows.map((row) => ({
    id: Number(row.id),
    username: row.username,
    email: row.email,
    isSuperAdmin: Boolean(row.isSuperAdmin)
  }));
}

async function removeUserFromGroup(groupId, userId) {
  const result = await pool.query(
    `
      DELETE FROM usuarios_grupos
      WHERE grupo_id = $1 AND usuario_id = $2
      RETURNING usuario_id;
    `,
    [groupId, userId]
  );

  return Boolean(result.rows[0]);
}

async function deleteGroup(groupId) {
  const result = await pool.query(
    `
      DELETE FROM grupos
      WHERE id = $1
      RETURNING id, nombre, categoria;
    `,
    [groupId]
  );

  if (!result.rows[0]) return null;
  return mapGroupRow({ ...result.rows[0], tickets: 0 });
}

module.exports = {
  ensureSchema,
  listGroups,
  listGroupsByUser,
  createGroup,
  assignUserToGroup,
  listGroupUsers,
  listAvailableUsersForGroup,
  addUserToGroupByEmail,
  removeUserFromGroup,
  updateGroup,
  deleteGroup
};