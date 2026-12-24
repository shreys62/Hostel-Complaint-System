const mongoose = require('mongoose');

// Tracks active JWT sessions:
// - Student: max 1 active device at a time
// - Admin: max 5 active devices at a time
const sessionSchema = new mongoose.Schema({
  userId: { type: String, required: true, index: true },
  role: { type: String, enum: ['student', 'admin'], required: true },
  token: { type: String, required: true, unique: true },
  createdAt: { type: Date, default: Date.now, expires: '7d' }
});

module.exports = mongoose.model('Session', sessionSchema);