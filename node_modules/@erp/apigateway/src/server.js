const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const Fastify = require('fastify');
const fastifyCors = require('@fastify/cors');
const fastifyJwt = require('@fastify/jwt');
const { buildResponse } = require('@erp/shared');

const fastify = Fastify({ logger: { level: process.env.LOG_LEVEL || 'warn' } });
const port = Number(process.env.API_GATEWAY_PORT || 3000);
const userServiceUrl = process.env.USER_SERVICE_URL || 'http://127.0.0.1:3001';
const groupsServiceUrl = process.env.GROUPS_SERVICE_URL || 'http://127.0.0.1:3002';
const ticketsServiceUrl = process.env.TICKETS_SERVICE_URL || 'http://127.0.0.1:3003';
const jwtSecret = process.env.JWT_SECRET || 'super-secret-change-this';
const rateLimitMax = Number(process.env.RATE_LIMIT_MAX || 100);
const rateLimitWindowMs = 60 * 1000;
const rateLimitStore = new Map();
const permissionRefreshCache = new Map();
const permissionRefreshTtlMs = Number(process.env.PERMISSION_REFRESH_TTL_MS || 10000);

const PUBLIC_ROUTES = new Set([
  'POST /auth/login',
  'POST /auth/register'
]);

function isPublicRoute(request) {
  const routeKey = `${request.method.toUpperCase()} ${request.routerPath || request.routeOptions?.url || request.url.split('?')[0]}`;
  const plainKey = `${request.method.toUpperCase()} ${request.url.split('?')[0]}`;
  return PUBLIC_ROUTES.has(routeKey) || PUBLIC_ROUTES.has(plainKey);
}

function buildForwardHeaders(headers, user) {
  const cleanHeaders = { ...headers };
  delete cleanHeaders.host;
  delete cleanHeaders['content-length'];

  if (user?.userId) {
    cleanHeaders['x-user-id'] = String(user.userId);
  }

  return cleanHeaders;
}

function getRateLimitKey(request) {
  const auth = request.headers.authorization || '';
  return auth ? `${request.ip}:${auth}` : request.ip;
}

function cleanupOldRateWindows(now) {
  for (const [key, entry] of rateLimitStore.entries()) {
    if (now - entry.windowStart >= rateLimitWindowMs) {
      rateLimitStore.delete(key);
    }
  }
}

function getPathnameFromRequest(request) {
  return request.raw.url.split('?')[0];
}

function resolveGroupId(request) {
  const fromHeader = request.headers['x-group-id'];
  if (fromHeader) return String(fromHeader);

  if (request.params?.groupId) {
    return String(request.params.groupId);
  }

  if (request.query?.groupId) {
    return String(request.query.groupId);
  }

  if (request.body && typeof request.body === 'object' && request.body.groupId) {
    return String(request.body.groupId);
  }

  return null;
}

function hasPermission(user, permission, groupId) {
  if (!user) return false;

  const permissionsByGroup = user.permissionsByGroup || {};

  if (groupId) {
    const groupPermissions = permissionsByGroup[String(groupId)] || [];
    return groupPermissions.includes(permission);
  }

  return Object.values(permissionsByGroup).some((list) => Array.isArray(list) && list.includes(permission));
}

const PERMISSION_RULES = [
  { method: 'POST', matcher: '/tickets', permission: 'ticket:create', needsAssignedCheck: false },
  { method: 'GET', matcher: '/tickets', permission: 'ticket:view', needsAssignedCheck: false },
  { method: 'GET', matcher: '/tickets/stats', permission: 'ticket:view', needsAssignedCheck: false },
  { method: 'GET', matcher: /^\/tickets\/[^/]+$/, permission: 'ticket:view', needsAssignedCheck: false },
  { method: 'PATCH', matcher: /^\/tickets\/[^/]+\/status$/, permission: 'ticket:edit', needsAssignedCheck: true },
  { method: 'PATCH', matcher: /^\/tickets\/[^/]+$/, permission: 'ticket:edit', needsAssignedCheck: false },
  { method: 'DELETE', matcher: /^\/tickets\/[^/]+$/, permission: 'ticket:delete', needsAssignedCheck: false },
  { method: 'POST', matcher: /^\/tickets\/[^/]+\/comments$/, permission: 'comment:add', needsAssignedCheck: false },
  { method: 'GET', matcher: '/groups/my', permission: 'group:view', needsAssignedCheck: false },
  { method: 'GET', matcher: /^\/groups\/[^/]+\/users$/, permission: 'group:view', needsAssignedCheck: false },
  { method: 'GET', matcher: /^\/groups\/[^/]+\/users\/available$/, permission: 'group:add', needsAssignedCheck: false },
  { method: 'POST', matcher: '/groups', permission: 'group:create', needsAssignedCheck: false },
  { method: 'PATCH', matcher: /^\/groups\/[^/]+$/, permission: 'group:edit', needsAssignedCheck: false },
  { method: 'POST', matcher: /^\/groups\/[^/]+\/users$/, permission: 'group:add', needsAssignedCheck: false },
  { method: 'DELETE', matcher: /^\/groups\/[^/]+\/users\/[^/]+$/, permission: 'group:delete', needsAssignedCheck: false },
  { method: 'DELETE', matcher: /^\/groups\/[^/]+$/, permission: 'group:delete', needsAssignedCheck: false },
  { method: 'GET', matcher: '/users', permission: 'user:view', needsAssignedCheck: false },
  { method: 'POST', matcher: '/users', permission: 'user:create', needsAssignedCheck: false },
  { method: 'PATCH', matcher: /^\/users\/[^/]+$/, permission: 'user:edit', needsAssignedCheck: false },
  { method: 'DELETE', matcher: /^\/users\/[^/]+$/, permission: 'user:delete', needsAssignedCheck: false }
];

function isMatcherHit(path, matcher) {
  if (typeof matcher === 'string') {
    return path === matcher;
  }

  return matcher.test(path);
}

function getPermissionRule(request) {
  const method = request.method.toUpperCase();
  const path = getPathnameFromRequest(request);

  const rule = PERMISSION_RULES.find((candidate) => {
    if (candidate.method !== method) {
      return false;
    }

    return isMatcherHit(path, candidate.matcher);
  });

  return rule || null;
}

async function fetchTicketById(ticketId) {
  const response = await fetch(`${ticketsServiceUrl}/tickets/${ticketId}`);
  const rawText = await response.text();
  let parsed;

  try {
    parsed = rawText ? JSON.parse(rawText) : null;
  } catch {
    parsed = null;
  }

  return {
    status: response.status,
    body: parsed
  };
}

async function refreshUserPermissionsFromSource(request) {
  const authHeader = request.headers.authorization;
  if (!authHeader) return false;

  const cached = permissionRefreshCache.get(authHeader);
  const now = Date.now();

  if (cached?.permissionsByGroup && now - cached.updatedAt < permissionRefreshTtlMs) {
    request.user.permissionsByGroup = cached.permissionsByGroup;
    return true;
  }

  if (cached?.promise) {
    const cachedPermissions = await cached.promise.catch(() => null);
    if (cachedPermissions) {
      request.user.permissionsByGroup = cachedPermissions;
      return true;
    }
  }

  const refreshPromise = (async () => {
    const response = await fetch(`${userServiceUrl}/users/me`, {
      method: 'GET',
      headers: {
        authorization: authHeader
      }
    });

    if (!response.ok) {
      return null;
    }

    const payload = await response.json();
    const livePermissionsByGroup = payload?.data?.permissionsByGroup;

    if (!livePermissionsByGroup || typeof livePermissionsByGroup !== 'object') {
      return null;
    }

    return livePermissionsByGroup;
  })();

  permissionRefreshCache.set(authHeader, {
    updatedAt: now,
    promise: refreshPromise
  });

  try {
    const livePermissionsByGroup = await refreshPromise;

    if (!livePermissionsByGroup) {
      permissionRefreshCache.delete(authHeader);
      return false;
    }

    permissionRefreshCache.set(authHeader, {
      updatedAt: Date.now(),
      permissionsByGroup: livePermissionsByGroup
    });
    request.user.permissionsByGroup = livePermissionsByGroup;
    return true;
  } catch {
    permissionRefreshCache.delete(authHeader);
    return false;
  }
}

async function authorizeRequest(request, reply) {
  if (isPublicRoute(request)) {
    return true;
  }

  try {
    await request.jwtVerify();
  } catch {
    reply.code(401).send(
      buildResponse(401, 'SxGW401', {
        message: 'Token invalido o ausente'
      })
    );
    return false;
  }

  const permissionRule = getPermissionRule(request);
  if (!permissionRule) {
    return true;
  }

  const refreshed = await refreshUserPermissionsFromSource(request);
  if (!refreshed) {
    reply.code(503).send(
      buildResponse(503, 'SxGW503', {
        message: 'No se pudo validar permisos en tiempo real'
      })
    );
    return false;
  }

  const groupId = resolveGroupId(request);
  if (!hasPermission(request.user, permissionRule.permission, groupId)) {
    reply.code(403).send(
      buildResponse(403, 'SxGW403', {
        message: 'No tienes permisos para este endpoint',
        requiredPermission: permissionRule.permission
      })
    );
    return false;
  }

  if (permissionRule.needsAssignedCheck) {
    const path = getPathnameFromRequest(request);
    const match = path.match(/^\/tickets\/([^/]+)\/status$/);
    const ticketId = match ? match[1] : null;

    if (!ticketId) {
      reply.code(400).send(
        buildResponse(400, 'SxGW400', {
          message: 'Ticket ID invalido'
        })
      );
      return false;
    }

    const ticketResponse = await fetchTicketById(ticketId);

    if (ticketResponse.status !== 200 || !ticketResponse.body?.data) {
      reply.code(404).send(
        buildResponse(404, 'SxGW404', {
          message: 'Ticket no encontrado'
        })
      );
      return false;
    }

    const assignedToUserId = String(ticketResponse.body.data.assignedToUserId || '');
    if (assignedToUserId !== String(request.user.userId)) {
      reply.code(403).send(
        buildResponse(403, 'SxGW403', {
          message: 'El ticket no esta asignado al usuario autenticado',
          requiredPermission: 'tickets:move'
        })
      );
      return false;
    }
  }

  return true;
}

async function forwardRequest(request, reply, serviceBaseUrl) {
  const targetUrl = `${serviceBaseUrl}${request.raw.url}`;
  const method = request.method.toUpperCase();
  const headers = buildForwardHeaders(request.headers, request.user);

  const canHaveBody = !['GET', 'HEAD'].includes(method);
  let body;

  if (canHaveBody && request.body !== undefined) {
    if (typeof request.body === 'string') {
      body = request.body;
    } else {
      body = JSON.stringify(request.body);
    }
  }

  try {
    const upstreamResponse = await fetch(targetUrl, {
      method,
      headers,
      body
    });

    const rawText = await upstreamResponse.text();
    let parsedBody;

    try {
      parsedBody = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsedBody = buildResponse(upstreamResponse.status, 'SxGW502', {
        upstreamRaw: rawText
      });
    }

    return reply.code(upstreamResponse.status).send(parsedBody);
  } catch (error) {
    request.log.error(error, 'Error reenviando request al microservicio');
    return reply.code(502).send(
      buildResponse(502, 'SxGW502', {
        message: 'Bad gateway',
        targetUrl
      })
    );
  }
}

function registerPrefixProxy(prefix, serviceBaseUrl) {
  const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

  fastify.route({
    method: methods,
    url: prefix,
    handler: async (request, reply) => {
      const allowed = await authorizeRequest(request, reply);
      if (!allowed) return;
      return forwardRequest(request, reply, serviceBaseUrl);
    }
  });

  fastify.route({
    method: methods,
    url: `${prefix}/*`,
    handler: async (request, reply) => {
      const allowed = await authorizeRequest(request, reply);
      if (!allowed) return;
      return forwardRequest(request, reply, serviceBaseUrl);
    }
  });
}

fastify.register(fastifyJwt, {
  secret: jwtSecret
});

fastify.register(fastifyCors, {
  origin: [
    'http://localhost:4200',
    'http://127.0.0.1:4200'
  ],
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Group-Id']
});

fastify.addHook('onRequest', async (request, reply) => {
  const now = Date.now();
  cleanupOldRateWindows(now);

  const key = getRateLimitKey(request);
  const current = rateLimitStore.get(key);

  if (!current || now - current.windowStart >= rateLimitWindowMs) {
    rateLimitStore.set(key, {
      count: 1,
      windowStart: now
    });
    return;
  }

  current.count += 1;

  if (current.count > rateLimitMax) {
    return reply.code(429).send(
      buildResponse(429, 'SxGW429', {
        message: 'Too many requests'
      })
    );
  }
});

fastify.get('/health', async () => {
  return buildResponse(200, 'SxGW200', {
    service: 'apigateway',
    status: 'ok',
    port
  });
});

fastify.get('/topology', async () => {
  return buildResponse(200, 'SxGW200', {
    gateway: `http://127.0.0.1:${port}`,
    userService: userServiceUrl,
    groupsService: groupsServiceUrl,
    ticketsService: ticketsServiceUrl
  });
});

registerPrefixProxy('/auth', userServiceUrl);
registerPrefixProxy('/users', userServiceUrl);
registerPrefixProxy('/groups', groupsServiceUrl);
registerPrefixProxy('/tickets', ticketsServiceUrl);

fastify.setNotFoundHandler(async (request, reply) => {
  return reply.code(404).send(
    buildResponse(404, 'SxGW404', {
      message: 'Ruta no encontrada en API Gateway'
    })
  );
});

fastify.setErrorHandler(async (error, request, reply) => {
  request.log.error(error, 'Error no controlado en API Gateway');
  return reply.code(500).send(
    buildResponse(500, 'SxGW500', {
      message: 'Error interno en API Gateway'
    })
  );
});

fastify.get('/security/public-routes', async () => {
  return buildResponse(200, 'SxGW200', {
    publicRoutes: Array.from(PUBLIC_ROUTES)
  });
});

fastify.listen({ port, host: '0.0.0.0' }).catch((error) => {
  fastify.log.error(error);
  process.exit(1);
});
