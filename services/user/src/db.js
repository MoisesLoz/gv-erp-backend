const { Pool } = require('pg');

const databaseUrl = process.env.DATABASE_URL || '';

if (!databaseUrl) {
  throw new Error('DATABASE_URL es requerido para user service');
}

const requiresSsl = /[?&]sslmode=require/i.test(databaseUrl) || /neon\.tech/i.test(databaseUrl);
const pool = new Pool({
  connectionString: databaseUrl,
  max: Number(process.env.DATABASE_POOL_MAX || 10),
  ssl: requiresSsl ? { rejectUnauthorized: false } : false
});

const DEFAULT_BASIC_PERMISSIONS = ['group:view', 'ticket:view', 'ticket:create', 'comment:add'];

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

function buildPermissionsByGroup(groupIds, permissions) {
  return groupIds.reduce((acc, groupId) => {
    acc[String(groupId)] = permissions;
    return acc;
  }, {});
}

function normalizePermissionCodes(permissions) {
  const map = {
    'ticket:create': 'tickets:add',
    'ticket:edit': 'tickets:move',
    'group:edit': 'groups:manage',
    'group:add': 'groups:manage',
    'group:create': 'groups:manage',
    'group:delete': 'groups:manage',
    'user:edit': 'users:manage',
    'user:create': 'users:manage',
    'user:delete': 'users:manage'
  };

  const normalized = new Set();
  (permissions || []).forEach((permission) => {
    normalized.add(permission);
    if (map[permission]) normalized.add(map[permission]);
  });

  return Array.from(normalized);
}

async function buildSessionByUserId(userId) {
  const query = `
    SELECT
      u.id,
      u.nombre_usuario AS username,
      u.correo AS email,
      u.es_superadmin AS "isSuperAdmin",
      COALESCE(array_agg(DISTINCT p.codigo) FILTER (WHERE p.codigo IS NOT NULL), ARRAY[]::varchar[]) AS permissions,
      COALESCE(array_agg(DISTINCT ug.grupo_id) FILTER (WHERE ug.grupo_id IS NOT NULL), ARRAY[]::bigint[]) AS group_ids
    FROM usuarios u
    LEFT JOIN usuarios_permisos up ON up.usuario_id = u.id
    LEFT JOIN permisos p ON p.id = up.permiso_id AND p.activo = TRUE
    LEFT JOIN usuarios_grupos ug ON ug.usuario_id = u.id
    WHERE u.id = $1
    GROUP BY u.id;
  `;
  const result = await pool.query(query, [userId]);
  if (!result.rows[0]) return null;

  const row = result.rows[0];
  const permissions = normalizePermissionCodes(Array.isArray(row.permissions) ? row.permissions : []);
  const groupIds = Array.isArray(row.group_ids) ? row.group_ids.map(Number) : [];
  let permissionsByGroup = {};

  if (groupIds.length > 0) {
    permissionsByGroup = buildPermissionsByGroup(groupIds, permissions);
  } else if (permissions.length > 0) {
    permissionsByGroup = { 0: permissions };
  }

  return {
    id: Number(row.id),
    username: row.username,
    email: row.email,
    isSuperAdmin: row.isSuperAdmin,
    permissionsByGroup
  };
}

async function ensurePermissionCodes(codes) {
  const normalized = Array.from(new Set((codes || []).map((code) => String(code).trim()).filter(Boolean)));
  for (const code of normalized) {
    await pool.query(
      `
        INSERT INTO permisos (codigo, nombre, descripcion, activo)
        VALUES ($1, $1, 'Permiso de aplicacion', TRUE)
        ON CONFLICT (codigo) DO UPDATE SET activo = TRUE;
      `,
      [code]
    );
  }
}

async function replaceUserPermissions(userId, permissionCodes) {
  const cleanCodes = Array.from(new Set((permissionCodes || []).map((code) => String(code).trim()).filter(Boolean)));

  console.warn('[user-service] replaceUserPermissions start', {
    userId: Number(userId),
    permissionCodes: cleanCodes,
    permissionCount: cleanCodes.length
  });

  await ensurePermissionCodes(cleanCodes);

  await pool.query('DELETE FROM usuarios_permisos WHERE usuario_id = $1;', [userId]);

  if (cleanCodes.length === 0) {
    return;
  }

  await pool.query(
    `
      INSERT INTO usuarios_permisos (usuario_id, permiso_id)
      SELECT $1, p.id
      FROM permisos p
      WHERE p.codigo = ANY($2::varchar[])
      ON CONFLICT (usuario_id, permiso_id) DO NOTHING;
    `,
    [userId, cleanCodes]
  );

  const countResult = await pool.query(
    'SELECT COUNT(*)::int AS total FROM usuarios_permisos WHERE usuario_id = $1;',
    [userId]
  );

  console.warn('[user-service] replaceUserPermissions done', {
    userId: Number(userId),
    storedPermissions: Number(countResult.rows[0]?.total || 0)
  });
}

async function findUserByCredentials(identifier, password) {
  const query = `
    SELECT u.id
    FROM usuarios u
    WHERE (u.correo = $1 OR u.nombre_usuario = $1)
      AND u.contrasena_hash = crypt($2, u.contrasena_hash);
  `;

  const result = await pool.query(query, [identifier, password]);
  if (!result.rows[0]) return null;

  return buildSessionByUserId(Number(result.rows[0].id));
}

async function registerUser({ username, email, password }) {
  console.warn('[user-service] registerUser start', {
    username,
    email,
    defaultPermissions: DEFAULT_BASIC_PERMISSIONS,
    defaultPermissionCount: DEFAULT_BASIC_PERMISSIONS.length
  });

  const query = `
    WITH new_user AS (
      INSERT INTO usuarios (nombre_usuario, correo, contrasena_hash, nombre_completo, rol, estado)
      VALUES ($1, $2, crypt($3, gen_salt('bf', 12)), $4, 'Usuario', 'Activo')
      RETURNING id, nombre_usuario AS username, correo AS email, es_superadmin AS "isSuperAdmin"
    ),
    ensured_permissions AS (
      INSERT INTO permisos (codigo, nombre, descripcion, activo)
      SELECT codigo, codigo, 'Permiso de aplicacion', TRUE
      FROM unnest($5::varchar[]) AS codigo
      ON CONFLICT (codigo) DO UPDATE SET activo = TRUE
    ),
    assigned_permissions AS (
      INSERT INTO usuarios_permisos (usuario_id, permiso_id)
      SELECT new_user.id, permisos.id
      FROM new_user
      JOIN permisos ON permisos.codigo = ANY($5::varchar[])
      ON CONFLICT (usuario_id, permiso_id) DO NOTHING
      RETURNING 1
    ),
    assigned_groups AS (
      INSERT INTO usuarios_grupos (usuario_id, grupo_id)
      SELECT new_user.id, grupos.id
      FROM new_user
      CROSS JOIN grupos
      ON CONFLICT (usuario_id, grupo_id) DO NOTHING
      RETURNING 1
    )
    SELECT
      new_user.id,
      new_user.username,
      new_user.email,
      new_user."isSuperAdmin",
      (SELECT COUNT(*)::int FROM assigned_permissions) AS assigned_permissions_count
      ,(SELECT COUNT(*)::int FROM assigned_groups) AS assigned_groups_count
    FROM new_user;
  `;

  const result = await pool.query(query, [username, email, password, username, DEFAULT_BASIC_PERMISSIONS]);
  if (!result.rows[0]) return null;

  console.warn('[user-service] registerUser inserted user', {
    userId: Number(result.rows[0].id),
    username: result.rows[0].username,
    email: result.rows[0].email
  });

  console.warn('[user-service] registerUser permissions assigned', {
    userId: Number(result.rows[0].id),
    assignedPermissionsCount: Number(result.rows[0].assigned_permissions_count || 0),
    assignedGroupsCount: Number(result.rows[0].assigned_groups_count || 0),
    expectedPermissions: DEFAULT_BASIC_PERMISSIONS
  });

  return getSessionUserById(Number(result.rows[0].id));
}

async function createUserByAdmin(payload) {
  const permissions = Array.isArray(payload.permissions) && payload.permissions.length > 0
    ? payload.permissions
    : DEFAULT_BASIC_PERMISSIONS;

  const query = `
    INSERT INTO usuarios (
      nombre_usuario,
      correo,
      contrasena_hash,
      nombre_completo,
      fecha_nacimiento,
      telefono,
      direccion,
      estado
    )
    VALUES (
      $1,
      $2,
      crypt($3, gen_salt('bf', 12)),
      $4,
      $5::date,
      $6,
      $7,
      COALESCE($8, 'Activo')
    )
    RETURNING id;
  `;

  const result = await pool.query(query, [
    payload.username,
    payload.email,
    payload.password,
    payload.fullName || payload.username,
    payload.birthDate || null,
    payload.phone || null,
    payload.address || null,
    payload.status || 'Activo'
  ]);

  const createdId = result.rows[0]?.id;
  if (!createdId) return null;

  await replaceUserPermissions(Number(createdId), permissions);

  const users = await listUsers();
  return users.find((user) => Number(user.id) === Number(createdId)) || null;
}

async function listUsers() {
  const query = `
    SELECT
      usuarios.id,
      nombre_usuario AS username,
      correo AS email,
      nombre_completo AS "fullName",
      fecha_nacimiento AS "birthDate",
      telefono,
      direccion AS address,
      estado AS status,
      es_superadmin AS "isSuperAdmin",
      COALESCE(array_agg(DISTINCT p.codigo) FILTER (WHERE p.codigo IS NOT NULL), ARRAY[]::varchar[]) AS permissions
    FROM usuarios
    LEFT JOIN usuarios_permisos up ON up.usuario_id = usuarios.id
    LEFT JOIN permisos p ON p.id = up.permiso_id AND p.activo = TRUE
    GROUP BY usuarios.id
    ORDER BY usuarios.id ASC;
  `;
  const result = await pool.query(query);
  return result.rows.map((row) => ({
    ...row,
    permissions: Array.isArray(row.permissions) ? row.permissions : []
  }));
}

async function getManagedUserById(id) {
  const result = await pool.query(
    `
      SELECT
        usuarios.id,
        usuarios.nombre_usuario AS username,
        usuarios.correo AS email,
        usuarios.nombre_completo AS "fullName",
        usuarios.fecha_nacimiento AS "birthDate",
        usuarios.telefono,
        usuarios.direccion AS address,
        usuarios.estado AS status,
        usuarios.es_superadmin AS "isSuperAdmin",
        COALESCE(array_agg(DISTINCT p.codigo) FILTER (WHERE p.codigo IS NOT NULL), ARRAY[]::varchar[]) AS permissions
      FROM usuarios
      LEFT JOIN usuarios_permisos up ON up.usuario_id = usuarios.id
      LEFT JOIN permisos p ON p.id = up.permiso_id AND p.activo = TRUE
      WHERE usuarios.id = $1
      GROUP BY usuarios.id;
    `,
    [id]
  );

  if (!result.rows[0]) return null;
  return {
    ...result.rows[0],
    permissions: Array.isArray(result.rows[0].permissions) ? result.rows[0].permissions : []
  };
}

async function getUserById(id) {
  return buildSessionByUserId(Number(id));
}

async function updateUser(id, payload) {
  const query = `
    UPDATE usuarios
    SET
      nombre_usuario = COALESCE($2, nombre_usuario),
      correo = COALESCE($3, correo),
      nombre_completo = COALESCE($4, nombre_completo),
      fecha_nacimiento = COALESCE($5::date, fecha_nacimiento),
      telefono = COALESCE($6, telefono),
      direccion = COALESCE($7, direccion),
      estado = COALESCE($8, estado)
    WHERE id = $1
    RETURNING id, nombre_usuario AS username, correo AS email, es_superadmin AS "isSuperAdmin";
  `;
  const result = await pool.query(query, [
    id,
    payload.username || null,
    payload.email || null,
    payload.fullName || null,
    payload.birthDate || null,
    payload.phone || null,
    payload.address || null,
    payload.status || null
  ]);

  if (!result.rows[0]) return null;

  if (Array.isArray(payload.permissions)) {
    await replaceUserPermissions(Number(id), payload.permissions);
  }

  return getManagedUserById(Number(id));
}

async function deleteUserById(id) {
  const result = await pool.query(
    `
      DELETE FROM usuarios
      WHERE id = $1
      RETURNING id, nombre_usuario AS username;
    `,
    [id]
  );

  return result.rows[0] || null;
}

async function getSessionUserById(id) {
  return buildSessionByUserId(Number(id));
}

module.exports = {
  ensureSchema,
  findUserByCredentials,
  registerUser,
  createUserByAdmin,
  listUsers,
  getUserById,
  getManagedUserById,
  updateUser,
  deleteUserById,
  getSessionUserById
};
