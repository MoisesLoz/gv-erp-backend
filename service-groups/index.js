require('dotenv').config();
const fastify = require('fastify')({ logger: false });
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

fastify.register(require('@fastify/cors'), { origin: '*' });

const reply = (statusCode, intOpCode, data) => ({ statusCode, intOpCode, data });

// GET ALL GROUPS
fastify.get('/groups', async (req, res) => {
  const { data, error } = await supabase.from('groups')
    .select('*, group_members(user_id, permissions)');
  if (error) return res.code(500).send(reply(500, 'SxGR500', error.message));
  return res.send(reply(200, 'SxGR200', data));
});

// GET GROUPS BY USER
fastify.get('/groups/user/:userId', async (req, res) => {
  const { data, error } = await supabase.from('group_members')
    .select('group_id, permissions, groups(*)')
    .eq('user_id', req.params.userId);
  if (error) return res.code(500).send(reply(500, 'SxGR500', error.message));
  const groups = (data || []).map(m => ({
    ...m.groups,
    permissions: m.permissions
  }));
  return res.send(reply(200, 'SxGR200', groups));
});

// GET GROUP BY ID
fastify.get('/groups/:id', async (req, res) => {
  const { data, error } = await supabase.from('groups')
    .select('*, group_members(user_id, permissions)')
    .eq('id', req.params.id).single();
  if (error) return res.code(404).send(reply(404, 'SxGR404', 'Grupo no encontrado'));
  return res.send(reply(200, 'SxGR200', data));
});

// CREATE GROUP
fastify.post('/groups', async (req, res) => {
  const { nombre, descripcion, created_by } = req.body;
  if (!nombre) return res.code(400).send(reply(400, 'SxGR400', 'Nombre requerido'));
  const { data, error } = await supabase.from('groups')
    .insert([{ nombre, descripcion, created_by }]).select().single();
  if (error) return res.code(400).send(reply(400, 'SxGR400', error.message));

  // Agregar creador como miembro con todos los permisos
  await supabase.from('group_members').insert([{
    group_id: data.id,
    user_id: created_by,
    permissions: ['tickets:add', 'tickets:move', 'tickets:view', 
                  'groups:manage', 'users:manage']
  }]);

  return res.code(201).send(reply(201, 'SxGR201', data));
});

// UPDATE GROUP
fastify.put('/groups/:id', async (req, res) => {
  const { nombre, descripcion } = req.body;
  const { data, error } = await supabase.from('groups')
    .update({ nombre, descripcion }).eq('id', req.params.id).select().single();
  if (error) return res.code(400).send(reply(400, 'SxGR400', error.message));
  return res.send(reply(200, 'SxGR200', data));
});

// DELETE GROUP
fastify.delete('/groups/:id', async (req, res) => {
  const { error } = await supabase.from('groups').delete().eq('id', req.params.id);
  if (error) return res.code(400).send(reply(400, 'SxGR400', error.message));
  return res.send(reply(200, 'SxGR200', 'Grupo eliminado'));
});

// ADD MEMBER TO GROUP
fastify.post('/groups/:id/members', async (req, res) => {
  const { user_id, permissions } = req.body;
  if (!user_id) return res.code(400).send(reply(400, 'SxGR400', 'user_id requerido'));
  const { data, error } = await supabase.from('group_members')
    .insert([{
      group_id: req.params.id,
      user_id,
      permissions: permissions || []
    }]).select().single();
  if (error) return res.code(400).send(reply(400, 'SxGR400', error.message));
  return res.code(201).send(reply(201, 'SxGR201', data));
});

// UPDATE MEMBER PERMISSIONS
fastify.put('/groups/:id/members/:userId', async (req, res) => {
  const { permissions } = req.body;
  const { data, error } = await supabase.from('group_members')
    .update({ permissions })
    .eq('group_id', req.params.id)
    .eq('user_id', req.params.userId)
    .select().single();
  if (error) return res.code(400).send(reply(400, 'SxGR400', error.message));
  return res.send(reply(200, 'SxGR200', data));
});

// REMOVE MEMBER FROM GROUP
fastify.delete('/groups/:id/members/:userId', async (req, res) => {
  const { error } = await supabase.from('group_members')
    .delete()
    .eq('group_id', req.params.id)
    .eq('user_id', req.params.userId);
  if (error) return res.code(400).send(reply(400, 'SxGR400', error.message));
  return res.send(reply(200, 'SxGR200', 'Miembro eliminado'));
});

// GET MEMBERS OF GROUP
fastify.get('/groups/:id/members', async (req, res) => {
  const { data, error } = await supabase.from('group_members')
    .select('user_id, permissions, users(id, email, username, nombre_completo)')
    .eq('group_id', req.params.id);
  if (error) return res.code(500).send(reply(500, 'SxGR500', error.message));
  return res.send(reply(200, 'SxGR200', data));
});

fastify.listen({ port: 3003, host: '0.0.0.0' }, (err) => {
  if (err) { console.error(err); process.exit(1); }
  console.log('service-groups corriendo en puerto 3003');
});