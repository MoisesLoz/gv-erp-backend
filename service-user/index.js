require('dotenv').config();
const fastify = require('fastify')({ logger: false });
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
const JWT_SECRET = process.env.JWT_SECRET || 'secret123';

fastify.register(require('@fastify/cors'), { origin: '*' });

const reply = (statusCode, intOpCode, data) => ({ statusCode, intOpCode, data });

// REGISTER
fastify.post('/auth/register', async (req, res) => {
  const { username, email, password, nombre_completo, direccion, telefono, fecha_nacimiento } = req.body;
  if (!username || !email || !password) {
    return res.code(400).send(reply(400, 'SxUS400', 'Campos requeridos faltantes'));
  }
  const hash = await bcrypt.hash(password, 10);
  const { data, error } = await supabase.from('users').insert([{
    username, email, password_hash: hash,
    nombre_completo, direccion, telefono, fecha_nacimiento
  }]).select().single();
  if (error) return res.code(400).send(reply(400, 'SxUS400', error.message));
  return res.send(reply(200, 'SxUS200', { id: data.id, email: data.email, username: data.username }));
});

// LOGIN
fastify.post('/auth/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.code(400).send(reply(400, 'SxUS400', 'Campos requeridos'));
  const { data: user, error } = await supabase.from('users')
    .select('*').or(`email.eq.${email},username.eq.${email}`).single();
  if (error || !user) return res.code(401).send(reply(401, 'SxUS401', 'Credenciales inválidas'));
  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) return res.code(401).send(reply(401, 'SxUS401', 'Credenciales inválidas'));

  // Obtener permisos por grupo
  const { data: memberships } = await supabase.from('group_members')
    .select('group_id, permissions').eq('user_id', user.id);

  const permissionsByGroup = {};
  (memberships || []).forEach(m => {
    permissionsByGroup[m.group_id] = m.permissions;
  });

  const token = jwt.sign({
    userId: user.id,
    email: user.email,
    username: user.username,
    nombre_completo: user.nombre_completo,
    permissionsByGroup
  }, JWT_SECRET, { expiresIn: '8h' });

  return res.send(reply(200, 'SxUS200', {
    token,
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
      nombre_completo: user.nombre_completo,
      direccion: user.direccion,
      telefono: user.telefono,
      fecha_nacimiento: user.fecha_nacimiento
    },
    permissionsByGroup
  }));
});

// GET USER BY ID
fastify.get('/users/:id', async (req, res) => {
  const { data, error } = await supabase.from('users')
    .select('id, email, username, nombre_completo, direccion, telefono, fecha_nacimiento')
    .eq('id', req.params.id).single();
  if (error) return res.code(404).send(reply(404, 'SxUS404', 'Usuario no encontrado'));
  return res.send(reply(200, 'SxUS200', data));
});

// GET ALL USERS
fastify.get('/users', async (req, res) => {
  const { data, error } = await supabase.from('users')
    .select('id, email, username, nombre_completo, direccion, telefono, fecha_nacimiento');
  if (error) return res.code(500).send(reply(500, 'SxUS500', error.message));
  return res.send(reply(200, 'SxUS200', data));
});

// UPDATE USER
fastify.put('/users/:id', async (req, res) => {
  const { nombre_completo, direccion, telefono, fecha_nacimiento, username } = req.body;
  const { data, error } = await supabase.from('users')
    .update({ nombre_completo, direccion, telefono, fecha_nacimiento, username })
    .eq('id', req.params.id).select().single();
  if (error) return res.code(400).send(reply(400, 'SxUS400', error.message));
  return res.send(reply(200, 'SxUS200', data));
});

// DELETE USER
fastify.delete('/users/:id', async (req, res) => {
  const { error } = await supabase.from('users').delete().eq('id', req.params.id);
  if (error) return res.code(400).send(reply(400, 'SxUS400', error.message));
  return res.send(reply(200, 'SxUS200', 'Usuario eliminado'));
});

fastify.listen({ port: 3001, host: '0.0.0.0' }, (err) => {
  if (err) { console.error(err); process.exit(1); }
  console.log('service-user corriendo en puerto 3001');
});