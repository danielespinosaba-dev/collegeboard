import { getAdminClient, verifyAccessToken, setCors } from './_supabaseAdmin.js';

const ALLOWED_TABLES = {
  teachers: ['name', 'email'],
  students: ['nombre', 'email', 'grado', 'group_id', 'puntos_totales', 'playera_activa', 'playeras_desbloqueadas']
};

export default async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { table, accessToken, profile } = req.body || {};
    const allowedFields = ALLOWED_TABLES[table];
    if (!allowedFields || !accessToken || !profile || typeof profile !== 'object') {
      return res.status(400).json({ error: 'Solicitud inválida' });
    }

    const admin = getAdminClient();
    const user = await verifyAccessToken(admin, accessToken);
    if (!user) return res.status(401).json({ error: 'Sesión inválida' });
    const email = (user.email || '').toLowerCase();
    if (!email || email !== String(profile.email || '').trim().toLowerCase()) {
      return res.status(400).json({ error: 'El correo no coincide con la sesión' });
    }

    const escapedEmail = email.replace(/[\\%_]/g, (c) => '\\' + c);
    const { data: existing, error: lookupError } = await admin
      .from(table).select('*').ilike('email', escapedEmail).maybeSingle();
    if (lookupError) {
      console.error('complete-registration lookup error:', lookupError);
      return res.status(500).json({ error: 'No se pudo completar el registro' });
    }
    if (existing) {
      if (existing.user_id === user.id) return res.status(200).json({ data: existing });
      // Fila huérfana (user_id NULL por ON DELETE SET NULL o previa a la migración):
      // solo se reclama con correo confirmado, para que nadie se apropie de los datos ajenos.
      if (!existing.user_id && user.email_confirmed_at) {
        const { data: linked, error: linkError } = await admin
          .from(table).update({ user_id: user.id }).eq('id', existing.id).is('user_id', null).select().single();
        if (!linkError && linked) return res.status(200).json({ data: linked });
        console.error('complete-registration link error:', linkError);
      }
      return res.status(409).json({ error: { code: '23505', message: 'Este correo ya tiene un perfil asociado a otra cuenta. Contacta a coordinación.' } });
    }

    // Solo se insertan los campos permitidos para esa tabla: nunca password_hash,
    // nunca user_id distinto al del usuario ya verificado arriba.
    const row = { user_id: user.id };
    for (const field of allowedFields) {
      if (profile[field] !== undefined) row[field] = profile[field];
    }
    row.email = email;

    const { data, error } = await admin.from(table).insert(row).select().single();
    if (error) {
      if (error.code === '23505') {
        return res.status(409).json({ error: { code: '23505', message: 'Este correo ya está registrado' } });
      }
      console.error('complete-registration insert error:', error);
      return res.status(500).json({ error: 'No se pudo completar el registro' });
    }

    res.status(200).json({ data });
  } catch (err) {
    console.error('complete-registration error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
}
