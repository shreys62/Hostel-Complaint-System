const mongoose = require('mongoose');

// Stores daily per-floor serial numbers, keyed by "YYYYMMDD-FLOORCODE"
const counterSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  seq: { type: Number, default: 0 }
});

module.exports = mongoose.model('Counter', counterSchema);