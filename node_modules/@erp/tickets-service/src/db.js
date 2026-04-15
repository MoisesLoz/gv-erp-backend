const { Pool } = require('pg');

const databaseUrl = process.env.DATABASE_URL || '';

if (!databaseUrl) {
  throw new Error('DATABASE_URL es requerido para tickets service');
}

const requiresSsl = /[?&]sslmode=require/i.test(databaseUrl) || /neon\.tech/i.test(databaseUrl);

const pool = new Pool({
  connectionString: databaseUrl,
  max: Number(process.env.DATABASE_POOL_MAX || 10),
  ssl: requiresSsl ? { rejectUnauthorized: false } : false
});

async function ensureSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tickets (
      id BIGSERIAL PRIMARY KEY,
      titulo VARCHAR(200) NOT NULL,
      descripcion TEXT NOT NULL DEFAULT '',
      estado VARCHAR(30) NOT NULL DEFAULT 'Pendiente',
      prioridad VARCHAR(20) NOT NULL DEFAULT 'Media',
      asignado_a VARCHAR(100),
      creado_por VARCHAR(100),
      group_id BIGINT NOT NULL REFERENCES grupos(id) ON DELETE CASCADE,
      assigned_to_user_id BIGINT REFERENCES usuarios(id) ON DELETE SET NULL,
      fecha_creacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      fecha_limite TIMESTAMPTZ,
      comentarios JSONB NOT NULL DEFAULT '[]'::jsonb,
      historial JSONB NOT NULL DEFAULT '[]'::jsonb,
      actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

function mapTicketRow(row) {
  return {
    id: Number(row.id),
    titulo: row.titulo,
    descripcion: row.descripcion,
    estado: row.estado,
    prioridad: row.prioridad,
    asignadoA: row.asignadoA || '',
    creadoPor: row.creadoPor || '',
    groupId: Number(row.groupId),
    fechaCreacion: row.fechaCreacion,
    fechaLimite: row.fechaLimite,
    comentarios: Array.isArray(row.comentarios) ? row.comentarios : [],
    historial: Array.isArray(row.historial) ? row.historial : [],
    assignedToUserId: row.assignedToUserId ? Number(row.assignedToUserId) : null
  };
}

async function listTickets(groupId) {
  const params = [];
  let whereClause = '';

  if (groupId) {
    params.push(groupId);
    whereClause = 'WHERE t.group_id = $1';
  }

  const result = await pool.query(
    `
      SELECT
        t.id,
        t.titulo,
        t.descripcion,
        t.estado,
        t.prioridad,
        t.asignado_a AS "asignadoA",
        t.creado_por AS "creadoPor",
        t.group_id AS "groupId",
        t.fecha_creacion AS "fechaCreacion",
        t.fecha_limite AS "fechaLimite",
        t.comentarios,
        t.historial,
        t.assigned_to_user_id AS "assignedToUserId"
      FROM tickets t
      ${whereClause}
      ORDER BY t.id ASC;
    `,
    params
  );

  return result.rows.map(mapTicketRow);
}

async function getTicketById(ticketId) {
  const result = await pool.query(
    `
      SELECT
        t.id,
        t.titulo,
        t.descripcion,
        t.estado,
        t.prioridad,
        t.asignado_a AS "asignadoA",
        t.creado_por AS "creadoPor",
        t.group_id AS "groupId",
        t.fecha_creacion AS "fechaCreacion",
        t.fecha_limite AS "fechaLimite",
        t.comentarios,
        t.historial,
        t.assigned_to_user_id AS "assignedToUserId"
      FROM tickets t
      WHERE t.id = $1;
    `,
    [ticketId]
  );

  return result.rows[0] ? mapTicketRow(result.rows[0]) : null;
}

async function createTicket(payload) {
  const result = await pool.query(
    `
      INSERT INTO tickets (
        titulo,
        descripcion,
        estado,
        prioridad,
        asignado_a,
        creado_por,
        group_id,
        assigned_to_user_id,
        fecha_limite,
        comentarios,
        historial
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, '[]'::jsonb, '[]'::jsonb)
      RETURNING
        id,
        titulo,
        descripcion,
        estado,
        prioridad,
        asignado_a AS "asignadoA",
        creado_por AS "creadoPor",
        group_id AS "groupId",
        fecha_creacion AS "fechaCreacion",
        fecha_limite AS "fechaLimite",
        comentarios,
        historial,
        assigned_to_user_id AS "assignedToUserId";
    `,
    [
      payload.titulo,
      payload.descripcion || '',
      payload.estado || 'Pendiente',
      payload.prioridad || 'Media',
      payload.asignadoA || null,
      payload.creadoPor || null,
      payload.groupId,
      payload.assignedToUserId || null,
      payload.fechaLimite || null
    ]
  );

  return mapTicketRow(result.rows[0]);
}

async function updateTicket(ticketId, payload) {
  const current = await getTicketById(ticketId);
  if (!current) return null;

  const result = await pool.query(
    `
      UPDATE tickets
      SET
        titulo = COALESCE($2, titulo),
        descripcion = COALESCE($3, descripcion),
        estado = COALESCE($4, estado),
        prioridad = COALESCE($5, prioridad),
        asignado_a = COALESCE($6, asignado_a),
        creado_por = COALESCE($7, creado_por),
        group_id = COALESCE($8, group_id),
        assigned_to_user_id = COALESCE($9, assigned_to_user_id),
        fecha_limite = CASE WHEN $10::text = '__KEEP__' THEN fecha_limite ELSE $10::timestamptz END,
        comentarios = COALESCE($11::jsonb, comentarios),
        historial = COALESCE($12::jsonb, historial),
        actualizado_en = NOW()
      WHERE id = $1
      RETURNING
        id,
        titulo,
        descripcion,
        estado,
        prioridad,
        asignado_a AS "asignadoA",
        creado_por AS "creadoPor",
        group_id AS "groupId",
        fecha_creacion AS "fechaCreacion",
        fecha_limite AS "fechaLimite",
        comentarios,
        historial,
        assigned_to_user_id AS "assignedToUserId";
    `,
    [
      ticketId,
      payload.titulo ?? null,
      payload.descripcion ?? null,
      payload.estado ?? null,
      payload.prioridad ?? null,
      payload.asignadoA ?? null,
      payload.creadoPor ?? null,
      payload.groupId ?? null,
      payload.assignedToUserId ?? null,
      Object.hasOwn(payload, 'fechaLimite') ? payload.fechaLimite : '__KEEP__',
      payload.comentarios ? JSON.stringify(payload.comentarios) : null,
      payload.historial ? JSON.stringify(payload.historial) : null
    ]
  );

  return mapTicketRow(result.rows[0]);
}

async function deleteTicket(ticketId) {
  const result = await pool.query(
    `
      DELETE FROM tickets
      WHERE id = $1
      RETURNING id;
    `,
    [ticketId]
  );

  return Boolean(result.rows[0]);
}

async function addTicketComment(ticketId, payload) {
  const current = await getTicketById(ticketId);
  if (!current) return null;

  const comentarios = Array.isArray(current.comentarios) ? [...current.comentarios] : [];
  const nextId = comentarios.length ? Math.max(...comentarios.map((c) => Number(c.id) || 0)) + 1 : 1;

  comentarios.push({
    id: nextId,
    usuario: String(payload.usuario || 'desconocido'),
    texto: String(payload.texto || ''),
    fecha: new Date().toISOString()
  });

  return updateTicket(ticketId, { comentarios });
}

async function getTicketStats(groupId) {
  const params = [];
  let whereClause = '';

  if (groupId) {
    params.push(groupId);
    whereClause = 'WHERE group_id = $1';
  }

  const result = await pool.query(
    `
      SELECT
        COUNT(*)::INT AS total,
        COUNT(*) FILTER (WHERE estado = 'Pendiente')::INT AS pendiente,
        COUNT(*) FILTER (WHERE estado = 'En Progreso')::INT AS "enProgreso",
        COUNT(*) FILTER (WHERE estado = 'Hecho')::INT AS hecho,
        COUNT(*) FILTER (WHERE estado = 'Bloqueado')::INT AS bloqueado
      FROM tickets
      ${whereClause};
    `,
    params
  );

  return result.rows[0];
}

module.exports = {
  ensureSchema,
  listTickets,
  getTicketById,
  createTicket,
  updateTicket,
  deleteTicket,
  addTicketComment,
  getTicketStats
};