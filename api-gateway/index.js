require('dotenv').config();
const fastify = require('fastify')({ logger: false });
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
const JWT_SECRET = process.env.JWT_SECRET || 'secret123';

fastify.register(require('@fastify/cors'), { origin: '*' });

// RATE LIMITING
fastify.register(require('@fastify/rate-limit'), {
  max: 100,
  timeWindow: '1 minute',
  errorResponseBuilder: () => ({
    statusCode: 429,
    intOpCode: 'SxGW429',
    data: 'Too many requests'
  })
});

const reply = (statusCode, intOpCode, data) => ({ statusCode, intOpCode, data });

// PERMISOS REQUERIDOS POR ENDPOINT
const PERMISSIONS_MAP = {
  'POST /tickets': 'tickets:add',
  'PUT /tickets': 'tickets:move',
  'DELETE /tickets': 'tickets:add',
  'POST /groups': 'groups:manage',
  'PUT /groups': 'groups:manage',
  'DELETE /groups': 'groups:manage',
  'POST /groups/members': 'groups:manage',
  'GET /users': 'users:manage',
  'DELETE /users': 'users:manage',
};

// HELPER: proxy request
async function proxyRequest(req, res, targetUrl) {
  const start = Date.now();
  try {
    const fetchModule = await import('node-fetch');
    const fetch = fetchModule.default;

    const options = {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
    };
    if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
      options.body = JSON.stringify(req.body);
    }

    const response = await fetch(targetUrl, options);
    const data = await response.json();
    const responseTime = Date.now() - start;

    // Guardar log
    const userId = req.user?.userId || 'anonymous';
    const ip = req.ip;
    await supabase.from('request_logs').insert([{
      endpoint: req.url,
      method: req.method,
      user_id: userId,
      ip,
      status_code: response.status,
      response_time_ms: responseTime
    }]);

    // Actualizar métricas
    const endpoint = req.routerPath || req.url;
    const { data: existing } = await supabase.from('metrics')
      .select('*').eq('endpoint', endpoint).eq('method', req.method).single();
    if (existing) {
      const newCount = existing.request_count + 1;
      const newAvg = ((existing.avg_response_time_ms * existing.request_count) + responseTime) / newCount;
      await supabase.from('metrics').update({
        request_count: newCount,
        avg_response_time_ms: newAvg,
        updated_at: new Date()
      }).eq('id', existing.id);
    } else {
      await supabase.from('metrics').insert([{
        endpoint,
        method: req.method,
        request_count: 1,
        avg_response_time_ms: responseTime
      }]);
    }

    return res.code(response.status).send(data);
  } catch (err) {
    return res.code(500).send(reply(500, 'SxGW500', err.message));
  }
}

// MIDDLEWARE: verificar token
async function verifyToken(req, res) {
  const auth = req.headers['authorization'];
  if (!auth || !auth.startsWith('Bearer ')) {
    return res.code(401).send(reply(401, 'SxGW401', 'Token requerido'));
  }
  try {
    const decoded = jwt.verify(auth.split(' ')[1], JWT_SECRET);
    req.user = decoded;
  } catch {
    return res.code(401).send(reply(401, 'SxGW401', 'Token inválido'));
  }
}

// MIDDLEWARE: verificar permiso
async function verifyPermission(req, res, permission, groupId) {
  if (!permission) return;
  const userPerms = req.user?.permissionsByGroup?.[groupId] || [];
  if (!userPerms.includes(permission) && !userPerms.includes('users:manage')) {
    return res.code(403).send(reply(403, 'SxGW403', 'No tienes permiso para esta acción'));
  }
}

// ==================== HEALTH ====================
fastify.get('/health', async (req, res) => {
  return res.send(reply(200, 'SxGW200', {
    status: 'ok',
    timestamp: new Date(),
    services: {
      'service-user': 'http://localhost:3001',
      'service-tickets': 'http://localhost:3002',
      'service-groups': 'http://localhost:3003'
    }
  }));
});

// ==================== AUTH (sin token) ====================
fastify.post('/auth/register', async (req, res) => {
  return proxyRequest(req, res, 'http://localhost:3001/auth/register');
});

fastify.post('/auth/login', async (req, res) => {
  return proxyRequest(req, res, 'http://localhost:3001/auth/login');
});

// ==================== USERS ====================
fastify.get('/users', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, 'http://localhost:3001/users');
});

fastify.get('/users/:id', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3001/users/${req.params.id}`);
});

fastify.put('/users/:id', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3001/users/${req.params.id}`);
});

fastify.delete('/users/:id', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3001/users/${req.params.id}`);
});

// ==================== TICKETS ====================
fastify.get('/tickets/group/:groupId', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3002/tickets/group/${req.params.groupId}`);
});

fastify.get('/tickets/user/:userId', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3002/tickets/user/${req.params.userId}`);
});

fastify.get('/tickets/:id', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3002/tickets/${req.params.id}`);
});

fastify.post('/tickets', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  const groupId = req.body?.group_id;
  await verifyPermission(req, res, 'tickets:add', groupId);
  if (res.sent) return;
  return proxyRequest(req, res, 'http://localhost:3002/tickets');
});

fastify.put('/tickets/:id', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  const groupId = req.body?.group_id;
  await verifyPermission(req, res, 'tickets:move', groupId);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3002/tickets/${req.params.id}`);
});

fastify.delete('/tickets/:id', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3002/tickets/${req.params.id}`);
});

fastify.post('/tickets/:id/comments', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3002/tickets/${req.params.id}/comments`);
});

// ==================== GROUPS ====================
fastify.get('/groups', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, 'http://localhost:3003/groups');
});

fastify.get('/groups/user/:userId', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3003/groups/user/${req.params.userId}`);
});

fastify.get('/groups/:id', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3003/groups/${req.params.id}`);
});

fastify.post('/groups', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, 'http://localhost:3003/groups');
});

fastify.put('/groups/:id', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3003/groups/${req.params.id}`);
});

fastify.delete('/groups/:id', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3003/groups/${req.params.id}`);
});

fastify.get('/groups/:id/members', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3003/groups/${req.params.id}/members`);
});

fastify.post('/groups/:id/members', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3003/groups/${req.params.id}/members`);
});

fastify.put('/groups/:id/members/:userId', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3003/groups/${req.params.id}/members/${req.params.userId}`);
});

fastify.delete('/groups/:id/members/:userId', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  return proxyRequest(req, res, `http://localhost:3003/groups/${req.params.id}/members/${req.params.userId}`);
});

// LOGS
fastify.get('/logs', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  const { data, error } = await supabase.from('request_logs')
    .select('*').order('created_at', { ascending: false }).limit(100);
  if (error) return res.code(500).send(reply(500, 'SxGW500', error.message));
  return res.send(reply(200, 'SxGW200', data));
});

// METRICS
fastify.get('/metrics', async (req, res) => {
  await verifyToken(req, res);
  if (res.sent) return;
  const { data, error } = await supabase.from('metrics').select('*');
  if (error) return res.code(500).send(reply(500, 'SxGW500', error.message));
  return res.send(reply(200, 'SxGW200', data));
});

fastify.listen({ port: 3000, host: '0.0.0.0' }, (err) => {
  if (err) { console.error(err); process.exit(1); }
  console.log('api-gateway corriendo en puerto 3000');
});