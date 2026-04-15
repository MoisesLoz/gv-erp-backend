const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });

const Fastify = require('fastify');
const { buildResponse } = require('@erp/shared');
const {
  ensureSchema,
  listTickets,
  getTicketById,
  createTicket,
  updateTicket,
  deleteTicket,
  addTicketComment,
  getTicketStats
} = require('./db');

const fastify = Fastify({ logger: { level: process.env.LOG_LEVEL || 'warn' } });
const port = Number(process.env.TICKETS_SERVICE_PORT || 3003);

fastify.get('/health', async () => {
  return buildResponse(200, 'SxTK200', {
    service: 'tickets',
    status: 'ok',
    port
  });
});

fastify.get('/internal/info', async () => {
  return buildResponse(200, 'SxTK200', {
    message: 'Tickets service base listo'
  });
});

fastify.get('/tickets', async (request) => {
  const groupId = request.query?.groupId ? Number(request.query.groupId) : null;
  const data = await listTickets(groupId);
  return buildResponse(200, 'SxTK200', data);
});

fastify.get('/tickets/:id', async (request, reply) => {
  const ticketId = Number(request.params.id);
  const ticket = await getTicketById(ticketId);

  if (!ticket) {
    return reply.code(404).send(
      buildResponse(404, 'SxTK404', {
        message: 'Ticket no encontrado'
      })
    );
  }

  return buildResponse(200, 'SxTK200', ticket);
});

fastify.post('/tickets', async (request, reply) => {
  const body = request.body || {};
  if (!body.titulo || !body.groupId) {
    return reply.code(400).send(
      buildResponse(400, 'SxTK400', {
        message: 'Datos incompletos para crear ticket'
      })
    );
  }

  const newTicket = await createTicket({
    titulo: String(body.titulo),
    descripcion: String(body.descripcion || ''),
    estado: String(body.estado || 'Pendiente'),
    prioridad: String(body.prioridad || 'Media'),
    asignadoA: String(body.asignadoA || ''),
    creadoPor: String(body.creadoPor || ''),
    groupId: Number(body.groupId),
    fechaLimite: body.fechaLimite || null,
    assignedToUserId: Number(body.assignedToUserId || 1)
  });

  return reply.code(201).send(buildResponse(201, 'SxTK201', newTicket));
});

fastify.patch('/tickets/:id/status', async (request, reply) => {
  const ticketId = Number(request.params.id);
  const { status } = request.body || {};
  const ticket = await getTicketById(ticketId);

  if (!ticket) {
    return reply.code(404).send(
      buildResponse(404, 'SxTK404', {
        message: 'Ticket no encontrado'
      })
    );
  }

  if (!status) {
    return reply.code(400).send(
      buildResponse(400, 'SxTK400', {
        message: 'Estado es requerido'
      })
    );
  }

  const updated = await updateTicket(ticketId, { estado: String(status) });
  return buildResponse(200, 'SxTK200', updated);
});

fastify.patch('/tickets/:id', async (request, reply) => {
  const ticketId = Number(request.params.id);
  const body = request.body || {};
  const ticket = await updateTicket(ticketId, body);

  if (!ticket) {
    return reply.code(404).send(
      buildResponse(404, 'SxTK404', {
        message: 'Ticket no encontrado'
      })
    );
  }

  return buildResponse(200, 'SxTK200', ticket);
});

fastify.post('/tickets/:id/comments', async (request, reply) => {
  const ticketId = Number(request.params.id);
  const { usuario, texto } = request.body || {};

  if (!texto || !String(texto).trim()) {
    return reply.code(400).send(
      buildResponse(400, 'SxTK400', {
        message: 'El texto del comentario es requerido'
      })
    );
  }

  const updated = await addTicketComment(ticketId, {
    usuario: usuario || 'desconocido',
    texto: String(texto).trim()
  });

  if (!updated) {
    return reply.code(404).send(
      buildResponse(404, 'SxTK404', {
        message: 'Ticket no encontrado'
      })
    );
  }

  return reply.code(201).send(buildResponse(201, 'SxTK201', updated));
});

fastify.delete('/tickets/:id', async (request, reply) => {
  const ticketId = Number(request.params.id);
  const removed = await deleteTicket(ticketId);

  if (!removed) {
    return reply.code(404).send(
      buildResponse(404, 'SxTK404', {
        message: 'Ticket no encontrado'
      })
    );
  }

  return buildResponse(200, 'SxTK200', { removed: true });
});

fastify.get('/tickets/stats', async (request) => {
  const groupId = request.query?.groupId ? Number(request.query.groupId) : null;
  return buildResponse(200, 'SxTK200', await getTicketStats(groupId));
});

ensureSchema()
  .then(() => fastify.listen({ port, host: '0.0.0.0' }))
  .catch((error) => {
    fastify.log.error(error);
    process.exit(1);
  });
