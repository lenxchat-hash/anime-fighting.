const express = require('express'), http = require('http');
const { Server } = require('socket.io');
const { OAuth2Client } = require('google-auth-library');

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const MAX = 15, google = new OAuth2Client(CLIENT_ID);
const app = express(), server = http.createServer(app), io = new Server(server);
app.get('/', (req, res) => res.sendFile(__dirname + '/index.html'));
app.use(express.json({ limit: '2kb' }));

// الحسابات: الباسورد بيتحفظ متشفر (hash) مش زي ما هو
const fs = require('fs'), crypto = require('crypto');
const users = new Map(fs.existsSync('users.json') ? JSON.parse(fs.readFileSync('users.json')) : []);
const sessions = new Map(), tries = new Map();
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
setInterval(() => tries.clear(), 60000);

function auth(isNew) {
  return (req, res) => {
    const fail = error => res.status(400).json({ error });
    const n = (tries.get(req.ip) || 0) + 1; tries.set(req.ip, n);
    if (n > 20) return fail('محاولات كتير، استنى دقيقة');
    const { user, pass, name } = req.body || {};
    if (typeof user !== 'string' || !/^[a-zA-Z0-9_]{3,16}$/.test(user)) return fail('اسم المستخدم 3-16 حرف إنجليزي أو رقم');
    if (typeof pass !== 'string' || pass.length < 8 || pass.length > 64) return fail('الباسورد من 8 لـ 64 حرف');
    const id = user.toLowerCase();
    let u = users.get(id);
    if (isNew) {
      if (u) return fail('اسم المستخدم متاخد');
      if (typeof name !== 'string' || !name.trim()) return fail('اكتب اسمك');
      const salt = crypto.randomBytes(16).toString('hex');
      u = { name: name.trim().slice(0, 16), salt, hash: hash(pass, salt) };
      users.set(id, u);
      fs.writeFileSync('users.json', JSON.stringify([...users]));
    } else if (!u || u.hash !== hash(pass, u.salt)) return fail('اسم المستخدم أو الباسورد غلط');
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, { uid: 'u:' + id, name: u.name });
    res.json({ token });
  };
}
app.post('/register', auth(true));
app.post('/login', auth(false));

app.get('/config', (req, res) => res.json({ clientId: CLIENT_ID }));

const players = new Map(); // socket.id -> player
const spawn = () => ({ x: Math.random() * 40 - 20, z: Math.random() * 40 - 20, r: 0, hp: 100 });
const clamp = v => Math.max(-95, Math.min(95, v));

io.use(async (socket, next) => {
  const s = sessions.get(socket.handshake.auth.token);
  if (s) { socket.data = { ...s }; return next(); }
  try {
    const t = await google.verifyIdToken({ idToken: socket.handshake.auth.google, audience: CLIENT_ID });
    const p = t.getPayload();
    socket.data = { uid: p.sub, name: p.given_name || 'لاعب' };
    next();
  } catch { next(new Error('تسجيل الدخول فشل، جرب تاني')); }
});

io.on('connection', socket => {
  for (const [id, p] of players)            // نفس الحساب مرتين: اقفل القديم
    if (p.uid === socket.data.uid) { players.delete(id); io.sockets.sockets.get(id)?.disconnect(); }
  if (players.size >= MAX) {
    socket.emit('full'); return socket.disconnect();
  }
  const me = { ...socket.data, ...spawn(), last: 0 };
  players.set(socket.id, me);

  socket.on('move', d => {
    if (!d || ![d.x, d.z, d.r].every(Number.isFinite)) return;
    const dx = d.x - me.x, dz = d.z - me.z;
    const k = Math.min(1, 2 / (Math.hypot(dx, dz) || 1)); // ضد هاك السرعة
    me.x = clamp(me.x + dx * k); me.z = clamp(me.z + dz * k); me.r = d.r;
  });
  socket.on('attack', () => {
    if (Date.now() - me.last < 500) return;
    me.last = Date.now();
    for (const p of players.values()) {
      if (p === me || Math.hypot(p.x - me.x, p.z - me.z) > 3) continue;
      p.hp -= 10;
      if (p.hp <= 0) Object.assign(p, spawn());
    }
  });
  socket.on('disconnect', () => players.delete(socket.id));
});

setInterval(() => io.emit('state', [...players].map(([id, p]) =>
  ({ id, name: p.name, x: p.x, z: p.z, r: p.r, hp: p.hp }))), 50);

server.listen(process.env.PORT || 3000, () => console.log('http://localhost:' + (process.env.PORT || 3000)));
