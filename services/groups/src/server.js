const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });

const Fastify = require('fastify');
const { buildResponse } = require('@erp/shared');
const {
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
} = require('./db');

const fastify = Fastify({ logger: { level: process.env.LOG_LEVEL || 'warn' } });
const port = Number(process.env.GROUPS_SERVICE_PORT || 3002);

fastify.get('/health', async () => {
  return buildResponse(200, 'SxGR200', {
    service: 'groups',
    status: 'ok',
    port
  });
});

fastify.get('/internal/info', async () => {
  return buildResponse(200, 'SxGR200', {
    message: 'Groups service base listo'
  });
});

fastify.get('/groups', async () => {
  return buildResponse(200, 'SxGR200', await listGroups());
});

fastify.get('/groups/my', async (request, reply) => {
  const userId = Number(request.headers['x-user-id']);
  if (!userId) {
    return reply.code(400).send(
      buildResponse(400, 'SxGR400', {
        message: 'x-user-id es requerido'
      })
    );
  }

  return buildResponse(200, 'SxGR200', await listGroupsByUser(userId));
});

fastify.post('/groups', async (request, reply) => {
  const body = request.body || {};
  if (!body.nombre || !body.categoria) {
    return reply.code(400).send(
      buildResponse(400, 'SxGR400', {
        message: 'Datos incompletos para crear grupo'
      })
    );
  }

  const newGroup = await createGroup({
    nombre: String(body.nombre),
    categoria: String(body.categoria)
  });

  const userId = Number(request.headers['x-user-id']);
  if (userId) {
    await assignUserToGroup(userId, newGroup.id);
  }

  return reply.code(201).send(buildResponse(201, 'SxGR201', newGroup));
});

fastify.patch('/groups/:id', async (request, reply) => {
  const target = await updateGroup(Number(request.params.id), request.body || {});
  if (!target) {
    return reply.code(404).send(
      buildResponse(404, 'SxGR404', {
        message: 'Grupo no encontrado'
      })
    );
  }

  return buildResponse(200, 'SxGR200', target);
});

fastify.get('/groups/:id/users', async (request) => {
  const groupId = Number(request.params.id);
  return buildResponse(200, 'SxGR200', await listGroupUsers(groupId));
});

fastify.get('/groups/:id/users/available', async (request) => {
  const groupId = Number(request.params.id);
  return buildResponse(200, 'SxGR200', await listAvailableUsersForGroup(groupId));
});

fastify.post('/groups/:id/users', async (request, reply) => {
  const groupId = Number(request.params.id);
  const email = String(request.body?.email || '').trim();

  if (!email) {
    return reply.code(400).send(
      buildResponse(400, 'SxGR400', {
        message: 'email es requerido'
      })
    );
  }

  const added = await addUserToGroupByEmail(groupId, email);
  if (!added) {
    return reply.code(404).send(
      buildResponse(404, 'SxGR404', {
        message: 'Usuario no encontrado'
      })
    );
  }

  return reply.code(201).send(buildResponse(201, 'SxGR201', added));
});

fastify.delete('/groups/:id/users/:userId', async (request, reply) => {
  const groupId = Number(request.params.id);
  const userId = Number(request.params.userId);
  const removed = await removeUserFromGroup(groupId, userId);

  if (!removed) {
    return reply.code(404).send(
      buildResponse(404, 'SxGR404', {
        message: 'Relacion usuario-grupo no encontrada'
      })
    );
  }

  return buildResponse(200, 'SxGR200', { removed: true });
});

fastify.delete('/groups/:id', async (request, reply) => {
  const removed = await deleteGroup(Number(request.params.id));
  if (!removed) {
    return reply.code(404).send(
      buildResponse(404, 'SxGR404', {
        message: 'Grupo no encontrado'
      })
    );
  }

  return buildResponse(200, 'SxGR200', removed);
});

ensureSchema()
  .then(() => fastify.listen({ port, host: '0.0.0.0' }))
  .catch((error) => {
    fastify.log.error(error);
    process.exit(1);
  });
