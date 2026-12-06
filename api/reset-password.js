// api/reset-password.js
// ينفّذ على سيرفر Vercel فقط (مش في المتصفح)، وبيستخدم مفتاح Firebase Admin
// المحفوظ في Environment Variables عشان يغيّر الباسورد الحقيقي في Firebase Auth.

const crypto = require('crypto');
const admin = require('firebase-admin');

// ---------- تهيئة Firebase Admin مرة واحدة بس ----------
if (!admin.apps.length) {
  const serviceAccount = JSON.parse(
    Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64, 'base64').toString('utf8')
  );
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    databaseURL: 'https://tecnoshark-990a3-default-rtdb.firebaseio.com',
  });
}

const db = admin.database();

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

// ---------- حماية بسيطة من إغراق الطلبات (per-IP, in-memory) ----------
const attempts = new Map(); // ip -> [timestamps]
const WINDOW_MS = 10 * 60 * 1000; // 10 دقايق
const MAX_ATTEMPTS = 8;

function isRateLimited(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter(t => now - t < WINDOW_MS);
  list.push(now);
  attempts.set(ip, list);
  return list.length > MAX_ATTEMPTS;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method not allowed' });
    return;
  }

  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (isRateLimited(ip)) {
    res.status(429).json({ success: false, error: 'محاولات كتير، حاول بعد شوية' });
    return;
  }

  try {
    const { username, phone, newPassword } = req.body || {};

    if (!username || !phone || !newPassword) {
      res.status(400).json({ success: false, error: 'البيانات غير مكتملة' });
      return;
    }
    if (newPassword.length < 6) {
      res.status(400).json({ success: false, error: 'كلمة المرور 6 أحرف على الأقل' });
      return;
    }

    const cleanUsername = String(username).trim().toLowerCase().replace(/@tecno\.com$/, '');
    const cleanPhone = String(phone).trim();

    // ✅ 1) اقرأ الفهرس العام بصلاحية الأدمن (السيرفر بس هو اللي يقدر)
    const snap = await db.ref(`username_lookup/${cleanUsername}`).once('value');
    const entry = snap.val();

    if (!entry || !entry.uid) {
      res.status(404).json({ success: false, error: 'لا يوجد حساب بهذا الاسم' });
      return;
    }

    // ✅ 2) تحقق من رقم الهاتف عن طريق مقارنة البصمة (الرقم نفسه مش متخزن)
    const expectedHash = entry.phoneHash || '';
    const actualHash = sha256(cleanPhone);
    if (!expectedHash || actualHash !== expectedHash) {
      res.status(401).json({ success: false, error: 'رقم الهاتف غير صحيح' });
      return;
    }

    // ✅ 3) غيّر الباسورد الحقيقي في Firebase Authentication
    await admin.auth().updateUser(entry.uid, { password: newPassword });

    res.status(200).json({ success: true });
  } catch (err) {
    console.error('reset-password error:', err);
    res.status(500).json({ success: false, error: 'حدث خطأ في السيرفر' });
  }
};
