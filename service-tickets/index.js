require('dotenv').config();
const fastify = require('fastify')({ logger: false });
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

fastify.register(require('@fastify/cors'), { origin: '*' });

const reply = (statusCode, intOpCode, data) => ({ statusCode, intOpCode, data });

// GET TICKETS BY GROUP
fastify.get('/tickets/group/:groupId', async (req, res) => {
  const { data, error } = await supabase.from('tickets')
    .select('*, ticket_comments(*), ticket_history(*)')
    .eq('group_id', req.params.groupId)
    .order('created_at', { ascending: false });
  if (error) return res.code(500).send(reply(500, 'SxTK500', error.message));
  return res.send(reply(200, 'SxTK200', data));
});

// GET TICKET BY ID
fastify.get('/tickets/:id', async (req, res) => {
  const { data, error } = await supabase.from('tickets')
    .select('*, ticket_comments(*), ticket_history(*)')
    .eq('id', req.params.id).single();
  if (error) return res.code(404).send(reply(404, 'SxTK404', 'Ticket no encontrado'));
  return res.send(reply(200, 'SxTK200', data));
});

// CREATE TICKET
fastify.post('/tickets', async (req, res) => {
  const { group_id, title, description, status, priority, assigned_to, created_by, due_date } = req.body;
  if (!title || !group_id) return res.code(400).send(reply(400, 'SxTK400', 'Título y grupo son requeridos'));
  const { data, error } = await supabase.from('tickets').insert([{
    group_id, title, description,
    status: status || 'pendiente',
    priority: priority || '中',
    assigned_to: assigned_to || null,
    created_by, due_date: due_date || null
  }]).select().single();
  if (error) return res.code(400).send(reply(400, 'SxTK400', error.message));
  return res.code(201).send(reply(201, 'SxTK201', data));
});

// UPDATE TICKET
fastify.put('/tickets/:id', async (req, res) => {
  const { title, description, status, priority, assigned_to, due_date, user_id, user_name } = req.body;

  // Obtener ticket actual para historial
  const { data: current } = await supabase.from('tickets')
    .select('*').eq('id', req.params.id).single();
  if (!current) return res.code(404).send(reply(404, 'SxTK404', 'Ticket no encontrado'));

  const updates = { title, description, status, priority, assigned_to, due_date };
  const fields = Object.keys(updates).filter(k => updates[k] !== undefined);

  // Guardar historial de cambios
  for (const field of fields) {
    const oldVal = String(current[field] ?? '');
    const newVal = String(updates[field] ?? '');
    if (oldVal !== newVal) {
      await supabase.from('ticket_history').insert([{
        ticket_id: parseInt(req.params.id),
        user_id, user_name, field,
        old_value: oldVal,
        new_value: newVal
      }]);
    }
  }

  const { data, error } = await supabase.from('tickets')
    .update(updates).eq('id', req.params.id).select().single();
  if (error) return res.code(400).send(reply(400, 'SxTK400', error.message));
  return res.send(reply(200, 'SxTK200', data));
});

// DELETE TICKET
fastify.delete('/tickets/:id', async (req, res) => {
  const { error } = await supabase.from('tickets').delete().eq('id', req.params.id);
  if (error) return res.code(400).send(reply(400, 'SxTK400', error.message));
  return res.send(reply(200, 'SxTK200', 'Ticket eliminado'));
});

// ADD COMMENT
fastify.post('/tickets/:id/comments', async (req, res) => {
  const { user_id, user_name, text } = req.body;
  if (!text) return res.code(400).send(reply(400, 'SxTK400', 'Texto requerido'));
  const { data, error } = await supabase.from('ticket_comments').insert([{
    ticket_id: parseInt(req.params.id),
    user_id, user_name, text
  }]).select().single();
  if (error) return res.code(400).send(reply(400, 'SxTK400', error.message));
  return res.code(201).send(reply(201, 'SxTK201', data));
});

// GET TICKETS BY USER
fastify.get('/tickets/user/:userId', async (req, res) => {
  const { data, error } = await supabase.from('tickets')
    .select('*, ticket_comments(*), ticket_history(*)')
    .eq('assigned_to', req.params.userId);
  if (error) return res.code(500).send(reply(500, 'SxTK500', error.message));
  return res.send(reply(200, 'SxTK200', data));
});

fastify.listen({ port: 3002, host: '0.0.0.0' }, (err) => {
  if (err) { console.error(err); process.exit(1); }
  console.log('service-tickets corriendo en puerto 3002');
});