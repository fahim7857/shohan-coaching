import express from 'express';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import multer from 'multer';
import db from './src/db.js';

// Load environment variables from .env
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 5000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin1234';
const SESSION_SECRET = process.env.SESSION_SECRET || 'shohan_varsity_kushtia_secret_salt_2026';

// Paths
const uploadDirEnv = process.env.UPLOAD_DIR || './public/uploads';
const uploadsDir = path.resolve(__dirname, uploadDirEnv);
const teachersUploadsDir = path.join(uploadsDir, 'teachers');
const studentsUploadsDir = path.join(uploadsDir, 'students');
const distDir = path.join(__dirname, 'dist');

// Ensure upload subdirectories exist
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
if (!fs.existsSync(teachersUploadsDir)) {
  fs.mkdirSync(teachersUploadsDir, { recursive: true });
}
if (!fs.existsSync(studentsUploadsDir)) {
  fs.mkdirSync(studentsUploadsDir, { recursive: true });
}

// Multer storage configuration for persistent disk uploads with exact folder distinction
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const typeHint = (req.query?.type || req.body?.type || '').toString().toLowerCase();
    const isStudent = typeHint === 'student' || req.originalUrl.includes('students') || req.baseUrl.includes('students');
    cb(null, isStudent ? studentsUploadsDir : teachersUploadsDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
    cb(null, `img-${uniqueSuffix}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 }, // 2MB limit
  fileFilter: (req, file, cb) => {
    const allowedTypes = /jpeg|jpg|png|webp/;
    const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mimetype = allowedTypes.test(file.mimetype);
    if (mimetype && extname) {
      return cb(null, true);
    }
    cb(new Error('শুধুমাত্র JPG, PNG বা WEBP ফরম্যাটের ছবি আপলোড করা যাবে।'));
  }
});

// Express Middlewares
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// CORS & Dev Headers Middleware
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// Serve uploaded images statically
app.use('/uploads', express.static(uploadsDir));

// ==========================================
// AUTHENTICATION & SECURITY (JWT + Rate Limit)
// ==========================================

const loginRateLimit = new Map();

function getClientIp(req) {
  return req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
}

function createToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(`${header}.${body}`).digest('base64url');

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.exp && Date.now() > payload.exp) {
      return null; // Expired
    }
    return payload;
  } catch {
    return null;
  }
}

function requireAuth(req, res, next) {
  let token = null;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7);
  } else if (req.headers['x-admin-token']) {
    token = req.headers['x-admin-token'];
  }

  const payload = verifyToken(token);
  if (!payload || payload.role !== 'admin') {
    return res.status(401).json({
      error: 'অননুমোদিত প্রবেশ। অনুগ্রহ করে অ্যাডমিন প্যানেলে লগইন করুন।',
      code: 'UNAUTHORIZED'
    });
  }

  req.admin = payload;
  next();
}

// POST /api/auth/login
app.post('/api/auth/login', (req, res) => {
  const ip = getClientIp(req);
  const now = Date.now();
  const attempt = loginRateLimit.get(ip) || { count: 0, lockedUntil: 0 };

  if (attempt.lockedUntil && now < attempt.lockedUntil) {
    const remainingMins = Math.ceil((attempt.lockedUntil - now) / 60000);
    return res.status(429).json({
      error: `অতিরিক্ত ভুল চেষ্টার কারণে একাউন্ট সাময়িকভাবে লক করা হয়েছে। দয়া করে ${remainingMins} মিনিট পর পুনরায় চেষ্টা করুন।`,
      lockedUntil: attempt.lockedUntil
    });
  }

  const { password } = req.body;

  if (!password) {
    return res.status(400).json({ error: 'পাসওয়ার্ড প্রদান করা আবশ্যক।' });
  }

  const isMatch = password === ADMIN_PASSWORD;

  if (!isMatch) {
    attempt.count = (attempt.count || 0) + 1;
    if (attempt.count >= 5) {
      attempt.lockedUntil = now + 15 * 60 * 1000;
      loginRateLimit.set(ip, attempt);
      return res.status(429).json({
        error: '৫ বার ভুল পাসওয়ার্ড দেওয়ার কারণে একাউন্ট ১৫ মিনিটের জন্য লক করা হয়েছে।',
        lockedUntil: attempt.lockedUntil
      });
    }

    loginRateLimit.set(ip, attempt);
    const remainingAttempts = 5 - attempt.count;
    return res.status(401).json({
      error: `ভুল পাসওয়ার্ড! আর মাত্র ${remainingAttempts} বার চেষ্টা করার সুযোগ রয়েছে।`,
      remainingAttempts
    });
  }

  loginRateLimit.delete(ip);

  const expiresAt = now + 12 * 60 * 60 * 1000;
  const token = createToken({
    role: 'admin',
    exp: expiresAt,
    iat: now
  });

  return res.json({
    success: true,
    message: 'সফলভাবে লগইন সম্পন্ন হয়েছে।',
    token,
    expiresAt
  });
});

app.get('/api/auth/verify', requireAuth, (req, res) => {
  res.json({ authenticated: true, role: 'admin', exp: req.admin.exp });
});

app.post('/api/auth/logout', (req, res) => {
  res.json({ success: true, message: 'সফলভাবে লগআউট সম্পন্ন হয়েছে।' });
});

// ==========================================
// IMAGE UPLOAD API (Multipart & Base64 fallback)
// ==========================================

app.post('/api/upload', requireAuth, upload.single('image'), (req, res) => {
  try {
    if (req.file) {
      const typeHint = (req.query?.type || req.body?.type || '').toString().toLowerCase();
      const isStudent = typeHint === 'student';
      const subFolder = isStudent ? 'students' : 'teachers';
      const targetDir = isStudent ? studentsUploadsDir : teachersUploadsDir;
      const actualPath = req.file.path;
      const expectedPath = path.join(targetDir, req.file.filename);

      if (actualPath !== expectedPath) {
        fs.renameSync(actualPath, expectedPath);
      }

      const publicUrl = `/uploads/${subFolder}/${req.file.filename}`;
      return res.json({
        success: true,
        url: publicUrl,
        size: req.file.size
      });
    }

    // Fallback if JSON base64 is passed in body
    const { image, filename, type } = req.body;
    if (!image || typeof image !== 'string') {
      return res.status(400).json({ error: 'ছবির ফাইল প্রদান করা আবশ্যক।' });
    }

    const matches = image.match(/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/);
    if (!matches) {
      return res.status(400).json({
        error: 'শুধুমাত্র JPG, PNG বা WEBP ফরম্যাটের ছবি আপলোড করা যাবে।'
      });
    }

    const extRaw = matches[1].toLowerCase();
    const ext = extRaw === 'jpeg' ? 'jpg' : extRaw;
    const base64Data = matches[2];
    const buffer = Buffer.from(base64Data, 'base64');

    const MAX_SIZE = 2 * 1024 * 1024;
    if (buffer.length > MAX_SIZE) {
      return res.status(400).json({
        error: 'ছবির সাইজ অতিরিক্ত বড়। সর্বোচ্চ ২ মেগাবাইট (2 MB) গ্রহণযোগ্য।'
      });
    }

    const normalizedType = (type || req.query?.type || '').toString().toLowerCase();
    const isStudent = normalizedType === 'student';
    const targetFolder = isStudent ? studentsUploadsDir : teachersUploadsDir;
    const subFolder = isStudent ? 'students' : 'teachers';

    const uniqueName = `img-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    const destinationPath = path.join(targetFolder, uniqueName);

    fs.writeFileSync(destinationPath, buffer);

    const publicUrl = `/uploads/${subFolder}/${uniqueName}`;
    return res.json({
      success: true,
      url: publicUrl,
      size: buffer.length
    });
  } catch (err) {
    console.error('Upload error:', err);
    return res.status(500).json({ error: 'ছবি আপলোড করতে সমস্যা হয়েছে।' });
  }
});

// ==========================================
// TEACHERS API (SQLite3 Powered)
// ==========================================

app.get('/api/teachers', (req, res) => {
  db.all('SELECT * FROM teachers ORDER BY created_at DESC', [], (err, rows) => {
    if (err) {
      console.error('Error fetching teachers:', err);
      return res.status(500).json({ error: 'শিক্ষকদের তথ্য লোড করতে সমস্যা হয়েছে।' });
    }
    res.json(rows);
  });
});

app.post('/api/teachers', requireAuth, (req, res) => {
  const { name, designation, qualification, instructor, experience, faculty, image } = req.body;

  if (!name || !designation || !qualification || !instructor || !experience || !faculty || !image) {
    return res.status(400).json({ error: 'শিক্ষকের সকল তথ্য এবং ছবি প্রদান করা আবশ্যক।' });
  }

  const allowedFaculties = ['science', 'humanities', 'commerce'];
  if (!allowedFaculties.includes(faculty)) {
    return res.status(400).json({ error: 'অনুষদ অবশ্যই বিজ্ঞান, মানবিক বা ব্যবসায় শিক্ষা হতে হবে।' });
  }

  const id = `teacher-${Date.now()}`;
  const query = `
    INSERT INTO teachers (id, name, designation, qualification, instructor, experience, faculty, image)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `;

  db.run(query, [id, name.trim(), designation.trim(), qualification.trim(), instructor.trim(), experience.trim(), faculty, image.trim()], function (err) {
    if (err) {
      console.error('Error inserting teacher:', err);
      return res.status(500).json({ error: 'শিক্ষক সংরক্ষণ করতে সমস্যা হয়েছে।' });
    }

    const newTeacher = {
      id,
      name: name.trim(),
      designation: designation.trim(),
      qualification: qualification.trim(),
      instructor: instructor.trim(),
      experience: experience.trim(),
      faculty,
      image: image.trim()
    };

    return res.status(201).json({
      success: true,
      message: 'শিক্ষক সফলভাবে যুক্ত করা হয়েছে।',
      teacher: newTeacher
    });
  });
});

app.put('/api/teachers/:id', requireAuth, (req, res) => {
  const { id } = req.params;
  const { name, designation, qualification, instructor, experience, faculty, image } = req.body;

  db.get('SELECT * FROM teachers WHERE id = ?', [id], (err, row) => {
    if (err || !row) {
      return res.status(404).json({ error: 'শিক্ষক খুঁজে পাওয়া যায়নি।' });
    }

    if (faculty && !['science', 'humanities', 'commerce'].includes(faculty)) {
      return res.status(400).json({ error: 'অনুষদ অবশ্যই বিজ্ঞান, মানবিক বা ব্যবসায় শিক্ষা হতে হবে।' });
    }

    const updated = {
      name: name !== undefined ? name.trim() : row.name,
      designation: designation !== undefined ? designation.trim() : row.designation,
      qualification: qualification !== undefined ? qualification.trim() : row.qualification,
      instructor: instructor !== undefined ? instructor.trim() : row.instructor,
      experience: experience !== undefined ? experience.trim() : row.experience,
      faculty: faculty !== undefined ? faculty : row.faculty,
      image: image !== undefined ? image.trim() : row.image
    };

    const query = `
      UPDATE teachers 
      SET name = ?, designation = ?, qualification = ?, instructor = ?, experience = ?, faculty = ?, image = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `;

    db.run(query, [updated.name, updated.designation, updated.qualification, updated.instructor, updated.experience, updated.faculty, updated.image, id], function (err) {
      if (err) {
        console.error('Error updating teacher:', err);
        return res.status(500).json({ error: 'শিক্ষকের তথ্য আপডেট করতে সমস্যা হয়েছে।' });
      }

      if (image && row.image && row.image !== image && row.image.startsWith('/uploads/')) {
        const oldFilePath = path.join(uploadsDir, '..', row.image);
        if (fs.existsSync(oldFilePath)) {
          try { fs.unlinkSync(oldFilePath); } catch { }
        }
      }

      return res.json({
        success: true,
        message: 'শিক্ষকের তথ্য সফলভাবে আপডেট করা হয়েছে।',
        teacher: { id, ...updated }
      });
    });
  });
});

app.delete('/api/teachers/:id', requireAuth, (req, res) => {
  const { id } = req.params;

  db.get('SELECT * FROM teachers WHERE id = ?', [id], (err, row) => {
    if (err || !row) {
      return res.status(404).json({ error: 'শিক্ষক খুঁজে পাওয়া যায়নি।' });
    }

    db.run('DELETE FROM teachers WHERE id = ?', [id], function (err) {
      if (err) {
        console.error('Error deleting teacher:', err);
        return res.status(500).json({ error: 'শিক্ষক মুছে ফেলতে সমস্যা হয়েছে।' });
      }

      if (row.image && row.image.startsWith('/uploads/')) {
        const filePath = path.join(uploadsDir, '..', row.image);
        if (fs.existsSync(filePath)) {
          try { fs.unlinkSync(filePath); } catch { }
        }
      }

      return res.json({
        success: true,
        message: 'শিক্ষকের তথ্য সফলভাবে মুছে ফেলা হয়েছে।'
      });
    });
  });
});

// ==========================================
// ACHIEVEMENT STUDENTS API (SQLite3 Powered)
// ==========================================

app.get('/api/students', (req, res) => {
  db.all('SELECT * FROM students ORDER BY created_at DESC', [], (err, rows) => {
    if (err) {
      console.error('Error fetching students:', err);
      return res.status(500).json({ error: 'শিক্ষার্থীদের তথ্য লোড করতে সমস্যা হয়েছে।' });
    }
    res.json(rows);
  });
});

app.post('/api/students', requireAuth, (req, res) => {
  const { name, university, department, faculty, image } = req.body;

  if (!name || !university || !department || !faculty || !image) {
    return res.status(400).json({ error: 'শিক্ষার্থীর সকল তথ্য এবং ছবি প্রদান করা আবশ্যক।' });
  }

  const allowedFaculties = ['science', 'humanities', 'commerce'];
  if (!allowedFaculties.includes(faculty)) {
    return res.status(400).json({ error: 'অনুষদ অবশ্যই বিজ্ঞান, মানবিক বা ব্যবসায় শিক্ষা হতে হবে।' });
  }

  const id = `student-${Date.now()}`;
  const query = `
    INSERT INTO students (id, name, university, department, faculty, image)
    VALUES (?, ?, ?, ?, ?, ?)
  `;

  db.run(query, [id, name.trim(), university.trim(), department.trim(), faculty, image.trim()], function (err) {
    if (err) {
      console.error('Error inserting student:', err);
      return res.status(500).json({ error: 'শিক্ষার্থী সংরক্ষণ করতে সমস্যা হয়েছে।' });
    }

    const newStudent = {
      id,
      name: name.trim(),
      university: university.trim(),
      department: department.trim(),
      faculty,
      image: image.trim()
    };

    return res.status(201).json({
      success: true,
      message: 'সাফল্য অর্জনকারী শিক্ষার্থী সফলভাবে যুক্ত করা হয়েছে।',
      student: newStudent
    });
  });
});

app.put('/api/students/:id', requireAuth, (req, res) => {
  const { id } = req.params;
  const { name, university, department, faculty, image } = req.body;

  db.get('SELECT * FROM students WHERE id = ?', [id], (err, row) => {
    if (err || !row) {
      return res.status(404).json({ error: 'শিক্ষার্থী খুঁজে পাওয়া যায়নি।' });
    }

    if (faculty && !['science', 'humanities', 'commerce'].includes(faculty)) {
      return res.status(400).json({ error: 'অনুষদ অবশ্যই বিজ্ঞান, মানবিক বা ব্যবসায় শিক্ষা হতে হবে।' });
    }

    const updated = {
      name: name !== undefined ? name.trim() : row.name,
      university: university !== undefined ? university.trim() : row.university,
      department: department !== undefined ? department.trim() : row.department,
      faculty: faculty !== undefined ? faculty : row.faculty,
      image: image !== undefined ? image.trim() : row.image
    };

    const query = `
      UPDATE students 
      SET name = ?, university = ?, department = ?, faculty = ?, image = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `;

    db.run(query, [updated.name, updated.university, updated.department, updated.faculty, updated.image, id], function (err) {
      if (err) {
        console.error('Error updating student:', err);
        return res.status(500).json({ error: 'শিক্ষার্থীর তথ্য আপডেট করতে সমস্যা হয়েছে।' });
      }

      if (image && row.image && row.image !== image && row.image.startsWith('/uploads/')) {
        const oldFilePath = path.join(uploadsDir, '..', row.image);
        if (fs.existsSync(oldFilePath)) {
          try { fs.unlinkSync(oldFilePath); } catch { }
        }
      }

      return res.json({
        success: true,
        message: 'শিক্ষার্থীর তথ্য সফলভাবে আপডেট করা হয়েছে।',
        student: { id, ...updated }
      });
    });
  });
});

app.delete('/api/students/:id', requireAuth, (req, res) => {
  const { id } = req.params;

  db.get('SELECT * FROM students WHERE id = ?', [id], (err, row) => {
    if (err || !row) {
      return res.status(404).json({ error: 'শিক্ষার্থী খুঁজে পাওয়া যায়নি।' });
    }

    db.run('DELETE FROM students WHERE id = ?', [id], function (err) {
      if (err) {
        console.error('Error deleting student:', err);
        return res.status(500).json({ error: 'শিক্ষার্থী মুছে ফেলতে সমস্যা হয়েছে।' });
      }

      if (row.image && row.image.startsWith('/uploads/')) {
        const filePath = path.join(uploadsDir, '..', row.image);
        if (fs.existsSync(filePath)) {
          try { fs.unlinkSync(filePath); } catch { }
        }
      }

      return res.json({
        success: true,
        message: 'শিক্ষার্থীর তথ্য সফলভাবে মুছে ফেলা হয়েছে।'
      });
    });
  });
});

// ==========================================
// STATIC FRONTEND SERVING (Production Build)
// ==========================================

if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) {
      return next();
    }
    const htmlPath = path.join(distDir, req.path.endsWith('.html') ? req.path : `${req.path}.html`);
    if (fs.existsSync(htmlPath)) {
      return res.sendFile(htmlPath);
    }
    return res.sendFile(path.join(distDir, 'index.html'));
  });
}

// Global error handler
app.use((err, req, res, next) => {
  console.error('Unhandled Server Error:', err);
  res.status(500).json({ error: err.message || 'সার্ভারে অভ্যন্তরীণ ত্রুটি দেখা দিয়েছে।' });
});

// Start Express Server
app.listen(PORT, '0.0.0.0', () => {
  console.log(`====================================================`);
  console.log(` Shohan's Varsity Admission Coaching Kushtia Server `);
  console.log(`====================================================`);
  console.log(`🚀 Server running on: http://localhost:${PORT}`);
  console.log(`📁 Uploads directory: ${uploadsDir}`);
  console.log(`🗄️ Database: SQLite3 (${process.env.DB_PATH || './data/database.sqlite'})`);
  console.log(`🔒 Admin Auth: Rate limiting active (max 5 failed attempts)`);
  console.log(`====================================================`);
});
