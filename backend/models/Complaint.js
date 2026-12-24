const mongoose = require('mongoose');

const complaintSchema = new mongoose.Schema(
  {
    ticketId: { type: String, required: true, unique: true },
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
    studentName: { type: String, required: true },
    admissionNumber: { type: String, required: true },
    studentPhone: { type: String, required: true },
    category: {
      type: String,
      enum: ['Electrical', 'Plumbing', 'Furniture', 'Internet / Wi-Fi', 'Mess / Food', 'Personal Problem', 'Other'],
      required: true
    },
    floor: {
      type: String,
      enum: ['Ground', 'First', 'Second', 'Third'],
      required: true
    },
    room: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    photoPath: { type: String, default: null },
    photoFilename: { type: String, default: null },
    photoDeletedAt: { type: Date, default: null },
    status: {
      type: String,
      enum: ['Pending', 'In Progress', 'Resolved'],
      default: 'Pending'
    },
    remarks: { type: String, default: '' },
    resolvedAt: { type: Date, default: null },
    submittedDate: { type: String, required: true },
    submittedTime: { type: String, required: true }
  },
  { timestamps: true }
);

module.exports = mongoose.model('Complaint', complaintSchema);