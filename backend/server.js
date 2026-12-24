require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const cron = require('node-cron');

const Student = require('./models/Student');
const Complaint = require('./models/Complaint');
const Counter = require('./models/Counter');
const Session = require('./models/Session');

const app = express();
const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'abesit_hostel_super_secret_change_me';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@hostel';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Ac@6307';
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';

// Ensure uploads directory exists
const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Middleware
app.use(
  cors({
    origin: ALLOWED_ORIGIN === '*' ? true : [ALLOWED_ORIGIN, 'http://localhost:5500', 'http://127.0.0.1:5500'],
    credentials: true
  })
);
app.use(express.json());
app.use('/uploads', express.static(UPLOADS_DIR));

// Multer configuration for photo uploads only (Max 15 MB)
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `photo-${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype && file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files (JPG, PNG, WEBP, GIF) are allowed.'));
    }
  }
});

// In-memory OTP stores (replace with Redis + SMS gateway like MSG91/Fast2SMS in production)
const otpStore = new Map();
const registerOtpStore = new Map();

// Helper: Current IST Date/Time
function getISTDateParts() {
  const now = new Date();
  const ist = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const yyyy = ist.getFullYear();
  const mm = String(ist.getMonth() + 1).padStart(2, '0');
  const dd = String(ist.getDate()).padStart(2, '0');
  const compactDate = `${yyyy}${mm}${dd}`;
  const submittedDate = `${yyyy}-${mm}-${dd}`;
  const submittedTime = ist.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
  return { compactDate, submittedDate, submittedTime };
}

function getFloorCode(floor) {
  const map = { Ground: 'G', First: 'F', Second: 'S', Third: 'T' };
  return map[floor] || 'G';
}

async function generateTicketId(floor) {
  const { compactDate } = getISTDateParts();
  const floorCode = getFloorCode(floor);
  const key = `${compactDate}-${floorCode}`;
  const counter = await Counter.findOneAndUpdate(
    { key },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  const serial = String(counter.seq).padStart(3, '0');
  return `${compactDate}-${floorCode}${serial}`;
}

async function authenticate(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Authentication required.' });

    const payload = jwt.verify(token, JWT_SECRET);
    const activeSession = await Session.findOne({ token });
    if (!activeSession) {
      return res.status(401).json({ error: 'Session expired or logged in from another device.' });
    }

    req.user = payload;
    req.token = token;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired session.' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required.' });
  }
  next();
}

// Health Check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// ========================
// STUDENT AUTH & ACCOUNT
// ========================

app.post('/api/auth/student/register/request-otp', async (req, res) => {
  try {
    const { name, admissionNumber, phone } = req.body;
    if (!name || !admissionNumber || !phone) {
      return res.status(400).json({ error: 'Name, Admission Number, and Phone Number are required.' });
    }
    const cleanPhone = String(phone).replace(/\D/g, '').slice(-10);
    if (cleanPhone.length !== 10) {
      return res.status(400).json({ error: 'Please enter a valid 10-digit phone number.' });
    }
    const cleanAdm = String(admissionNumber).trim().toUpperCase();

    const existing = await Student.findOne({
      $or: [{ phone: cleanPhone }, { admissionNumber: cleanAdm }]
    });
    if (existing) {
      return res.status(409).json({ error: 'An account with this Phone Number or Admission Number already exists.' });
    }

    const otp = String(Math.floor(100000 + Math.random() * 900000));
    registerOtpStore.set(cleanPhone, { otp, expiresAt: Date.now() + 5 * 60 * 1000 });
    console.log(`[REGISTER OTP] Phone: +91${cleanPhone} | Code: ${otp}`);

    const maskedPhone = `XXXXXX${cleanPhone.slice(-4)}`;
    res.json({
      message: `OTP sent to +91 ${maskedPhone}.`,
      maskedPhone,
      devOtp: otp
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/student/register', async (req, res) => {
  try {
    const { name, admissionNumber, phone, otp } = req.body;
    if (!name || !admissionNumber || !phone || !otp) {
      return res.status(400).json({ error: 'Name, Admission Number, Phone Number, and OTP are required.' });
    }
    const cleanPhone = String(phone).replace(/\D/g, '').slice(-10);
    const cleanAdm = String(admissionNumber).trim().toUpperCase();

    const record = registerOtpStore.get(cleanPhone);
    if (!record || record.expiresAt < Date.now()) {
      return res.status(400).json({ error: 'OTP expired or not requested. Please click Send OTP again.' });
    }
    if (record.otp !== String(otp).trim()) {
      return res.status(400).json({ error: 'Invalid OTP. Please check and try again.' });
    }

    const existing = await Student.findOne({
      $or: [{ phone: cleanPhone }, { admissionNumber: cleanAdm }]
    });
    if (existing) {
      return res.status(409).json({ error: 'An account with this Phone Number or Admission Number already exists.' });
    }

    registerOtpStore.delete(cleanPhone);
    const student = await Student.create({
      name: String(name).trim(),
      admissionNumber: cleanAdm,
      phone: cleanPhone
    });

    res.status(201).json({ message: 'Account created successfully! Please login.', student });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/student/request-otp', async (req, res) => {
  try {
    const { identifier } = req.body;
    if (!identifier || !String(identifier).trim()) {
      return res.status(400).json({ error: 'Enter your registered Phone Number or Admission Number.' });
    }
    const val = String(identifier).trim();
    const digits = val.replace(/\D/g, '');
    const query = digits.length === 10 && digits === val
      ? { phone: digits }
      : { admissionNumber: val.toUpperCase() };

    const student = await Student.findOne(query);
    if (!student) {
      return res.status(404).json({ error: 'No account found. Please create an account first.' });
    }

    const otp = String(Math.floor(100000 + Math.random() * 900000));
    otpStore.set(student.phone, { otp, expiresAt: Date.now() + 5 * 60 * 1000 });
    console.log(`[OTP] Phone: +91${student.phone} | Code: ${otp}`);

    const maskedPhone = `XXXXXX${student.phone.slice(-4)}`;
    res.json({
      message: `OTP sent to registered mobile number +91 ${maskedPhone}.`,
      maskedPhone,
      devOtp: otp
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/student/verify-otp', async (req, res) => {
  try {
    const { identifier, otp } = req.body;
    if (!identifier || !otp) {
      return res.status(400).json({ error: 'Identifier and OTP are required.' });
    }
    const val = String(identifier).trim();
    const digits = val.replace(/\D/g, '');
    const query = digits.length === 10 && digits === val
      ? { phone: digits }
      : { admissionNumber: val.toUpperCase() };

    const student = await Student.findOne(query);
    if (!student) return res.status(404).json({ error: 'Account not found.' });

    const record = otpStore.get(student.phone);
    if (!record || record.expiresAt < Date.now()) {
      return res.status(400).json({ error: 'OTP expired. Please request a new OTP.' });
    }
    if (record.otp !== String(otp).trim()) {
      return res.status(400).json({ error: 'Invalid OTP.' });
    }

    otpStore.delete(student.phone);
    await Session.deleteMany({ userId: String(student._id), role: 'student' });

    const token = jwt.sign(
      { userId: String(student._id), role: 'student', phone: student.phone },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    await Session.create({ userId: String(student._id), role: 'student', token });

    res.json({
      token,
      student: {
        id: student._id,
        name: student.name,
        admissionNumber: student.admissionNumber,
        phone: student.phone
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/student/profile', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'student') return res.status(403).json({ error: 'Forbidden.' });
    const { name, admissionNumber } = req.body;
    if (!name || !admissionNumber) {
      return res.status(400).json({ error: 'Name and Admission Number are required.' });
    }
    const cleanAdm = String(admissionNumber).trim().toUpperCase();

    const conflict = await Student.findOne({
      admissionNumber: cleanAdm,
      _id: { $ne: req.user.userId }
    });
    if (conflict) {
      return res.status(409).json({ error: 'Another student is already using this Admission Number.' });
    }

    const updated = await Student.findByIdAndUpdate(
      req.user.userId,
      { name: String(name).trim(), admissionNumber: cleanAdm },
      { new: true }
    );
    await Complaint.updateMany(
      { studentId: req.user.userId },
      { studentName: updated.name, admissionNumber: updated.admissionNumber }
    );

    res.json({
      student: {
        id: updated._id,
        name: updated.name,
        admissionNumber: updated.admissionNumber,
        phone: updated.phone
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ========================
// ADMIN AUTH (Max 5 devices)
// ========================
app.post('/api/auth/admin/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (email !== ADMIN_EMAIL || password !== ADMIN_PASSWORD) {
      return res.status(401).json({ error: 'Invalid Admin ID or Password.' });
    }

    const activeCount = await Session.countDocuments({ userId: 'ADMIN', role: 'admin' });
    if (activeCount >= 5) {
      return res.status(403).json({
        error: 'Maximum 5 admin devices are already logged in. Please logout from another device first.'
      });
    }

    const token = jwt.sign({ userId: 'ADMIN', role: 'admin', email }, JWT_SECRET, { expiresIn: '7d' });
    await Session.create({ userId: 'ADMIN', role: 'admin', token });

    res.json({ token, admin: { email }, activeDevices: activeCount + 1 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/logout', authenticate, async (req, res) => {
  await Session.deleteOne({ token: req.token });
  res.json({ message: 'Logged out successfully.' });
});

// ========================
// COMPLAINTS API
// ========================
app.post('/api/complaints', authenticate, upload.single('photo'), async (req, res) => {
  try {
    if (req.user.role !== 'student') {
      return res.status(403).json({ error: 'Only students can submit complaints.' });
    }

    const pendingCount = await Complaint.countDocuments({
      studentId: req.user.userId,
      status: 'Pending'
    });
    if (pendingCount >= 3) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(400).json({
        error: 'You already have 3 pending complaints. You can file a new one only after at least one moves to In Progress or Resolved.'
      });
    }

    const student = await Student.findById(req.user.userId);
    if (!student) return res.status(404).json({ error: 'Student account not found.' });

    const { category, floor, room, title, description } = req.body;
    if (!category || !floor || !room || !title || !description) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'All fields are required.' });
    }

    const ticketId = await generateTicketId(floor);
    const { submittedDate, submittedTime } = getISTDateParts();

    const complaint = await Complaint.create({
      ticketId,
      studentId: student._id,
      studentName: student.name,
      admissionNumber: student.admissionNumber,
      studentPhone: student.phone,
      category,
      floor,
      room,
      title,
      description,
      photoPath: req.file ? `/uploads/${req.file.filename}` : null,
      photoFilename: req.file ? req.file.filename : null,
      status: 'Pending',
      submittedDate,
      submittedTime
    });

    res.status(201).json(complaint);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/complaints', authenticate, async (req, res) => {
  try {
    const filter = req.user.role === 'student' ? { studentId: req.user.userId } : {};
    const { status, category, search, fromDate, toDate } = req.query;

    if (status && status !== 'All') filter.status = status;
    if (category && category !== 'All') filter.category = category;
    if (fromDate || toDate) {
      filter.submittedDate = {};
      if (fromDate) filter.submittedDate.$gte = fromDate;
      if (toDate) filter.submittedDate.$lte = toDate;
    }
    if (search && search.trim()) {
      const rx = new RegExp(search.trim(), 'i');
      filter.$or = [
        { ticketId: rx },
        { studentName: rx },
        { admissionNumber: rx },
        { room: rx },
        { title: rx },
        { studentPhone: rx }
      ];
    }

    const complaints = await Complaint.find(filter).sort({ createdAt: -1 });
    res.json(complaints);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/complaints/:id', authenticate, requireAdmin, async (req, res) => {
  try {
    const { status, remarks } = req.body;
    const complaint = await Complaint.findById(req.params.id);
    if (!complaint) return res.status(404).json({ error: 'Complaint not found.' });

    if (status) {
      complaint.status = status;
      if (status === 'Resolved' && !complaint.resolvedAt) {
        complaint.resolvedAt = new Date();
      } else if (status !== 'Resolved') {
        complaint.resolvedAt = null;
      }
    }
    if (remarks !== undefined) complaint.remarks = remarks;

    await complaint.save();
    res.json(complaint);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/admin/students', authenticate, requireAdmin, async (req, res) => {
  try {
    const students = await Student.find().sort({ createdAt: -1 });
    res.json(students);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/admin/students/:id', authenticate, requireAdmin, async (req, res) => {
  try {
    const student = await Student.findByIdAndDelete(req.params.id);
    if (!student) return res.status(404).json({ error: 'Student not found.' });
    await Session.deleteMany({ userId: String(student._id) });
    res.json({ message: 'Student account deleted successfully.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ========================
// CRON: Delete photos 7 days after Resolved (daily at 00:05 IST)
// ========================
cron.schedule(
  '5 0 * * *',
  async () => {
    try {
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const expired = await Complaint.find({
        status: 'Resolved',
        resolvedAt: { $lte: sevenDaysAgo },
        photoFilename: { $ne: null }
      });

      for (const c of expired) {
        const fullPath = path.join(UPLOADS_DIR, c.photoFilename);
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
        c.photoPath = null;
        c.photoFilename = null;
        c.photoDeletedAt = new Date();
        await c.save();
      }
    } catch (err) {
      console.error('[CLEANUP ERROR]', err);
    }
  },
  { timezone: 'Asia/Kolkata' }
);

mongoose
  .connect(process.env.MONGO_URI)
  .then(() => {
    console.log('MongoDB connected successfully.');
    app.listen(PORT, () => console.log(`ABESIT Hostel API running on port ${PORT}`));
  })
  .catch((err) => {
    console.error('MongoDB connection error:', err);
    process.exit(1);
  });