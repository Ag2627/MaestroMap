// models/Itinerary.js
import mongoose from 'mongoose';
const { Schema } = mongoose;

const itinerarySchema = new Schema({
  user: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  destinationName: {
    type: String,
    required: true,
  },
  itineraryData: {
    type: Schema.Types.Mixed,
    required() { return this.schemaVersion !== 2; },
  },
  schemaVersion: Number,
  snapshot: Schema.Types.Mixed,
  snapshotProvenance: String,
  saveDigest: { type: String, select: false },
  originName: String,
  startDate: String,
  endDate: String,
  updatedAt: Date,
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

const Itinerary = mongoose.model('Itinerary', itinerarySchema);

export default Itinerary;