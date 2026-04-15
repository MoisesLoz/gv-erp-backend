const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });

const Fastify = require('fastify');
const fastifyJwt = require('@fastify/jwt');
const { buildResponse } = require('@erp/shared');
const {
  ensureSchema,
  findUserByCredentials,
  registerUser,
  createUserByAdmin,
  listUsers,
  getUserById,
  updateUser,
  deleteUserById,
  getSessionUserById
} = require('./db');

const fastify = Fastify({ logger: { level: process.env.LOG_LEVEL || 'warn' } });
const port = Number(process.env.USER_SERVICE_PORT || 3001);
const jwtSecret = process.env.JWT_SECRET || 'super-secret-change-this';

fastify.register(fastifyJwt, {
  secret: jwtSecret
});

fastify.decorate('authenticate', async (request, reply) => {
  try {
    await request.jwtVerify();
  } catch {
    return reply.code(401).send(
      buildResponse(401, 'SxUS401', {
        message: 'Token invalido o ausente'
      })
    );
  }
});

fastify.get('/health', async () => {
  return buildResponse(200, 'SxUS200', {
    service: 'user',
    status: 'ok',
    port
  });
});

fastify.get('/internal/info', async () => {
  return buildResponse(200, 'SxUS200', {
    message: 'User service base listo'
  });
});

fastify.post('/auth/login', async (request, reply) => {
  const { email, username, password } = request.body || {};
  const identifier = email || username;

  if (!identifier || !password) {
    return reply.code(400).send(
      buildResponse(400, 'SxUS400', {
        message: 'Credenciales incompletas'
      })
    );
  }

  const user = await findUserByCredentials(identifier, password);

  if (!user) {
    return reply.code(401).send(
      buildResponse(401, 'SxUS401', {
        message: 'Credenciales invalidas'
      })
    );
  }

  const token = await reply.jwtSign({
    userId: user.id,
    username: user.username,
    email: user.email,
    isSuperAdmin: user.isSuperAdmin,
    permissionsByGroup: user.permissionsByGroup
  });

  return buildResponse(200, 'SxUS200', {
    token,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      isSuperAdmin: user.isSuperAdmin
    },
    permissionsByGroup: user.permissionsByGroup
  });
});

fastify.post('/auth/register', async (request, reply) => {
  const { email, username, password } = request.body || {};

  fastify.log.warn({
    body: {
      email,
      username,
      passwordLength: password ? String(password).length : 0
    }
  }, '[user-service] /auth/register received');

  if (!email || !username || !password) {
    return reply.code(400).send(
      buildResponse(400, 'SxUS400', {
        message: 'Datos de registro incompletos'
      })
    );
  }

  fastify.log.warn({
    username,
    email
  }, '[user-service] /auth/register calling registerUser');

  let created;
  try {
    fastify.log.warn({
      username,
      email,
      passwordLength: password ? String(password).length : 0
    }, '[user-service] /auth/register before registerUser');

    created = await registerUser({ username, email, password });
  } catch (error) {
    if (error?.code === '23505') {
      return reply.code(409).send(
        buildResponse(409, 'SxUS409', {
          message: 'Usuario o email ya existe'
        })
      );
    }

    throw error;
  }

  fastify.log.warn({
    createdId: created?.id,
    username: created?.username,
    email: created?.email,
    permissionsByGroup: created?.permissionsByGroup
  }, '[user-service] /auth/register created user');

  return reply.code(201).send(
    buildResponse(201, 'SxUS201', {
      id: created.id,
      email: created.email,
      username: created.username
    })
  );
});

fastify.get('/users/me', { preHandler: fastify.authenticate }, async (request) => {
  const user = await getSessionUserById(request.user.userId);
  return buildResponse(200, 'SxUS200', user || request.user);
});

fastify.get('/users', { preHandler: fastify.authenticate }, async () => {
  return buildResponse(200, 'SxUS200', await listUsers());
});

fastify.post('/users', { preHandler: fastify.authenticate }, async (request, reply) => {
  const body = request.body || {};
  if (!body.username || !body.email || !body.password) {
    return reply.code(400).send(
      buildResponse(400, 'SxUS400', {
        message: 'username, email y password son requeridos'
      })
    );
  }

  try {
    const created = await createUserByAdmin(body);
    return reply.code(201).send(buildResponse(201, 'SxUS201', created));
  } catch (error) {
    if (error?.code === '23505') {
      return reply.code(409).send(
        buildResponse(409, 'SxUS409', {
          message: 'Usuario o email ya existe'
        })
      );
    }

    throw error;
  }
});

fastify.patch('/users/:id', { preHandler: fastify.authenticate }, async (request, reply) => {
  const body = request.body || {};
  const target = await updateUser(Number(request.params.id), body);

  if (!target) {
    return reply.code(404).send(
      buildResponse(404, 'SxUS404', {
        message: 'Usuario no encontrado'
      })
    );
  }

  return buildResponse(200, 'SxUS200', target);
});

fastify.delete('/users/:id', { preHandler: fastify.authenticate }, async (request, reply) => {
  const id = Number(request.params.id);
  if (id === Number(request.user.userId)) {
    return reply.code(400).send(
      buildResponse(400, 'SxUS400', {
        message: 'No puedes eliminar tu propio usuario autenticado'
      })
    );
  }

  const deleted = await deleteUserById(id);
  if (!deleted) {
    return reply.code(404).send(
      buildResponse(404, 'SxUS404', {
        message: 'Usuario no encontrado'
      })
    );
  }

  return buildResponse(200, 'SxUS200', deleted);
});

setImmediate(() => {
  ensureSchema()
    .then(() => fastify.listen({ port, host: '0.0.0.0' }))
    .catch((error) => {
      fastify.log.error(error);
      process.exit(1);
    });
});
